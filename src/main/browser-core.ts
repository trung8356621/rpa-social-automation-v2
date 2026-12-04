import { bindWriteIdentity, identityProbe, WRITE_IDENTITY_ERROR, type WriteIdentity } from "../shared/write-identity.js";
import {
  WebContentsView,
  type WebContents,
  clipboard,
  ClipboardItem,
  Menu,
  type BrowserWindow,
} from "electron";
import { buildBrowserContextMenuSpec, isCopyableLinkUrl } from "../shared/browser-context-menu.js";
import { createHash } from "node:crypto";
import { pasteWithClipboard } from "./clipboard-guard.js";
import { chooseUploadFiles } from "./file-chooser.js";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Capture, Rect } from "../shared/contracts.js";
import {
  EXECUTION_VIEWPORT,
  SIDE_WIDTH,
  TOP_HEIGHT,
  validateZoom,
  imageToInput,
  assertCanonicalScreenshot,
} from "../shared/geometry.js";
import {
  BODY_FOCUS,
  shouldAcceptFocusSettle,
  type ActiveElementMeta,
} from "../shared/click-type-settle.js";
import { CdpDebuggerSession } from "./cdp-debugger-session.js";
import { captureScreenshotBufferViaCdp } from "./cdp-screenshot.js";

export class InputNotReady extends Error {
  constructor(readonly focus: ReturnType<BrowserCore["inputFocus"]>) {
    super(
      `TYPE_ONLY: focus đang ở sidebar/cửa sổ khác hoặc chưa có tương tác browser (browser=${focus.browser}, editor=${focus.editor}, route=${focus.route}; caret=unknown). Click thủ công ô nhập rồi dùng phím tắt, hoặc test cặp CLICK → TYPE. Native focus không chứng minh caret sẵn sàng.`,
    );
  }
}
/** Click landed but associated control did not take focus before typing. */
export class InputFocusNotSettled extends Error {
  constructor(
    readonly detail: {
      settled: false;
      changed: boolean;
      tag?: string;
      elapsedMs: number;
    },
  ) {
    super(
      "CLICK_AND_TYPE: chưa xác nhận focus đúng ô nhập trước khi gõ. Không gửi nội dung.",
    );
  }
}

export class BrowserCore {
  private currentView: WebContentsView;
  get view() { return this.currentView; }
  private readonly viewListeners = new Set<(contents: WebContents) => void>();
  /** Parked WebContentsViews by partition — session switch without destroy/reload. */
  private readonly parkedViews = new Map<string, WebContentsView>();
  private partition: string;
  getPartition() {
    return this.partition;
  }
  readonly bounds: Rect = {
    x: SIDE_WIDTH,
    y: TOP_HEIGHT,
    ...EXECUTION_VIEWPORT,
  };
  private editors: WebContents[] = [];
  trackEditor(contents: WebContents) {
    this.editors.push(contents);
    contents.on("before-mouse-event", () => {
      this.inputRoute = "editor";
    });
    contents.on("before-input-event", () => {
      this.inputRoute = "editor";
    });
    contents.on("focus", () => {
      this.inputRoute = "editor";
    });
  }
  private captures = new Map<string, Buffer>();
  /** Serialize CDP screenshots — overlapping capture/detach races hang first extends. */
  private captureGate: Promise<void> = Promise.resolve();
  private preparedVisibleSurfaceKey = "";
  /**
   * Shared CDP tenancy for screenshot / recording / file-chooser (C2B.3).
   * detachWhenIdle:false until typeOnly migrates and Electron GUI verifies idle detach.
   * Single instance per BrowserCore; rebound on partition switch; discoverable via debugger WeakMap.
   */
  private readonly cdpSession = new CdpDebuggerSession({ detachWhenIdle: false });
  zoom = 1;
  visible = true;
  /**
   * True only while Creator/Collector crop-or-freeze overlay owns the screenshot UI.
   * Distinct from `visible=false` used for sidebar occlusion / host detach / preview layout.
   */
  private cropOverlayActive = false;
  /**
   * When true, OS mouse/wheel/keyboard to BrowserCore are preventDefault'd.
   * Does not affect programmatic sendInputEvent (Auto Scan wheel).
   */
  private userInputLocked = false;
  /**
   * Auto Scan hold: overlays.layout must keep the native view visible even if
   * collector host briefly goes inactive (root cause of false WHEEL_BLOCKED_NOT_VISIBLE).
   */
  private scanHoldVisible = false;
  private canHostNativeView = () => true;
  private inputRoute: "browser" | "editor" | "unknown" = "unknown";

  setUserInputLocked(locked: boolean) {
    this.userInputLocked = Boolean(locked);
  }

  get isUserInputLocked() {
    return this.userInputLocked;
  }

  setScanHoldVisible(hold: boolean) {
    this.scanHoldVisible = Boolean(hold);
    if (this.scanHoldVisible) {
      this.visible = true;
      this.setNativeVisibility(true);
    }
  }

  get isScanHoldVisible() {
    return this.scanHoldVisible;
  }
  /**
   * Optional guard around PNG capture (e.g. pause Test Lab screencast) so match
   * frames stay color-consistent with authoring templates.
   */
  private captureGuard: (() => Promise<() => Promise<void>>) | null = null;
  setCaptureGuard(guard: (() => Promise<() => Promise<void>>) | null) {
    this.captureGuard = guard;
  }
  constructor(
    readonly window: BrowserWindow,
    readonly evidenceDir: string,
    partition: string,
  ) {
    this.partition = partition;
    this.currentView = this.createView(partition);
    window.contentView.addChildView(this.view);
    this.view.setBounds(this.bounds);
    this.cdpSession.bindWebContents(this.view.webContents);
    window.webContents.on("before-mouse-event", () => { this.inputRoute = "editor"; });
    window.webContents.on("before-input-event", () => { this.inputRoute = "editor"; });
    window.webContents.on("focus", () => { this.inputRoute = "editor"; });
    window.on("blur", () => { this.inputRoute = "unknown"; });
  }
  private createView(partition: string) {
    const view = new WebContentsView({
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    view.setVisible(false);
    const wc = view.webContents;
    wc.on("before-mouse-event", (event) => {
      this.inputRoute = "browser";
      // Block user click/drag/wheel while Auto Scan owns the view.
      // sendInputEvent used by scroll() does not go through this hook.
      if (this.userInputLocked) event.preventDefault();
    });
    wc.on("before-input-event", (event, input) => {
      this.inputRoute = "browser";
      if (this.userInputLocked) {
        event.preventDefault();
        return;
      }
      if (
        (input.control || input.meta) &&
        ["+", "=", "-", "0"].includes(input.key)
      )
        event.preventDefault();
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) void this.navigate(url).catch(() => {});
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, url) => {
      if (!/^https?:\/\//.test(url)) event.preventDefault();
    });
    wc.on("did-finish-load", () => wc.setZoomFactor(this.zoom));
    wc.on("did-start-navigation", (_event, _url, _isInPlace, isMainFrame) => {
      if (isMainFrame) this.preparedVisibleSurfaceKey = "";
    });
    void wc.setVisualZoomLevelLimits(1, 1);
    wc.session.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false),
    );
    // WebContentsView has no default context menu. Provide the standard
    // browser actions on this same webContents (no new browser/session).
    wc.on("context-menu", (_event, params) => this.showContextMenu(wc, params));
    return view;
  }
  private showContextMenu(wc: WebContents, params: Electron.ContextMenuParams) {
    if (wc.isDestroyed()) return;
    const spec = buildBrowserContextMenuSpec(params, {
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
    });
    // Electron 44 clipboard.writeText is async — must await or the copy can be dropped.
    const run = async (id: string) => {
      if (wc.isDestroyed()) return;
      switch (id) {
        case "copy-link":
          // Exact linkURL from Chromium params; never saved to Collector.
          if (isCopyableLinkUrl(params.linkURL)) await clipboard.writeText(params.linkURL);
          return;
        case "copy": return wc.copy();
        case "cut": return wc.cut();
        case "paste": return wc.paste();
        case "select-all": return wc.selectAll();
        case "back": return wc.navigationHistory.goBack();
        case "forward": return wc.navigationHistory.goForward();
        case "reload": return wc.reload();
      }
    };
    const menu = Menu.buildFromTemplate(
      spec.map((item) =>
        item.type === "separator"
          ? { type: "separator" as const }
          : { label: item.label, enabled: item.enabled, click: () => { void run(item.id); } },
      ),
    );
    menu.popup({ window: this.window });
  }
  onViewCreated(listener: (contents: WebContents) => void) {
    this.viewListeners.add(listener);
    listener(this.view.webContents);
    return () => { this.viewListeners.delete(listener); };
  }
  async switchPartition(partition: string) {
    if (partition === this.partition) return;
    await this.flush(); // Abort replacement if the current persistent data cannot be flushed.
    const previous = this.view;
    const previousPartition = this.partition;
    let next = this.parkedViews.get(partition) ?? null;
    const reused = Boolean(next);
    if (next) this.parkedViews.delete(partition);
    else next = this.createView(partition);
    try { for (const listener of this.viewListeners) listener(next.webContents); }
    catch (error) {
      if (!reused) next.webContents.close();
      else this.parkedViews.set(partition, next);
      throw error;
    }
    const index = this.window.contentView.children.indexOf(previous);
    next.setBounds(this.bounds);
    previous.setVisible(false);
    this.window.contentView.removeChildView(previous);
    try { this.window.contentView.addChildView(next, Math.max(0, index)); }
    catch (error) {
      this.window.contentView.addChildView(previous, Math.max(0, index));
      this.setNativeVisibility(this.visible);
      if (!reused) next.webContents.close();
      else this.parkedViews.set(partition, next);
      throw error;
    }
    // Park previous view (keep DOM/session) instead of destroying — enables tab switch without reload.
    this.parkedViews.set(previousPartition, previous);
    // Invalidate OLD debugger ownership before currentView points at the new WebContents.
    // Prevents a window where browser.view is B but cdpSession is still bound to A.
    this.cdpSession.onViewWillReplace("session-switch");
    this.currentView = next;
    this.partition = partition;
    this.inputRoute = "unknown";
    this.captures.clear();
    this.preparedVisibleSurfaceKey = "";
    this.setNativeVisibility(this.visible);
    this.cdpSession.bindWebContents(this.view.webContents);
  }

  /** Close a parked session view (e.g. Browser Session deleted). Active view is never disposed here. */
  disposeParkedPartition(partition: string) {
    if (partition === this.partition) return;
    const parked = this.parkedViews.get(partition);
    if (!parked) return;
    this.parkedViews.delete(partition);
    try {
      if (!parked.webContents.isDestroyed()) {
        parked.webContents.close({ waitForBeforeUnload: false });
      }
    } catch {
      /* ignore */
    }
  }
  async navigate(url: string) {
    this.inputRoute = "unknown";
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol))
      throw new Error("Chỉ mở URL HTTP/HTTPS.");
    await this.view.webContents.loadURL(parsed.href);
    this.view.webContents.setZoomFactor(this.zoom);
  }
  setZoom(zoom: number) {
    this.zoom = validateZoom(zoom);
    this.view.webContents.setZoomFactor(this.zoom);
  }
  get isCropOverlayActive() {
    return this.cropOverlayActive;
  }

  setCropOverlayActive(active: boolean) {
    this.cropOverlayActive = Boolean(active);
  }

  setNativeViewHost(canHost: () => boolean) {
    this.canHostNativeView = canHost;
  }

  setNativeVisibility(visible: boolean) {
    this.view.setVisible(visible && this.canHostNativeView());
  }

  setVisible(visible: boolean) {
    // Auto Scan owns BrowserCore visibility until its input lock is released.
    // A delayed collector-host cleanup must not hide the native view mid-run.
    if (!visible && this.scanHoldVisible) return;
    this.visible = visible;
    // Restoring the live browser always ends crop/freeze overlay ownership.
    if (visible) this.cropOverlayActive = false;
    this.setNativeVisibility(visible);
    if (visible && !this.view.webContents.isDestroyed()) this.view.webContents.invalidate();
  }

  /**
   * A page may finish loading while WebContentsView is hidden during renderer restore.
   * Showing it changes native visibility but does not always schedule a compositor frame
   * (notably after an Electron restart through Windows RDP). Prime one bounded frame
   * without navigating or replacing the persistent BrowserCore session.
   */
  async prepareVisibleSurface(): Promise<{ ok: boolean; attempts: number; error?: string }> {
    const wc = this.view.webContents;
    if (wc.isDestroyed()) return { ok: false, attempts: 0, error: "WEB_CONTENTS_DESTROYED" };
    const surfaceKey = `${wc.id}:${wc.getURL()}`;
    if (surfaceKey === this.preparedVisibleSurfaceKey) {
      wc.invalidate();
      return { ok: true, attempts: 0 };
    }
    this.setNativeVisibility(true);
    wc.invalidate();
    let lastError = "EMPTY_SURFACE_FRAME";
    const captureOnce = async (stayHidden: boolean) => {
      const frame = await Promise.race([
        wc.capturePage(undefined, stayHidden ? { stayHidden: true } : undefined),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error(stayHidden ? "CAPTURE_STAYHIDDEN_TIMEOUT" : "CAPTURE_PAGE_TIMEOUT")), 2500);
        }),
      ]);
      return frame;
    };
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        // Occluded windows may never fire rAF — bound the wait.
        await Promise.race([
          wc.executeJavaScript(
            "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
            true,
          ),
          new Promise<void>((resolve) => setTimeout(resolve, 500)),
        ]);
        let frame = await captureOnce(false).catch(async (error) => {
          lastError = error instanceof Error ? error.message : String(error);
          return captureOnce(true);
        });
        if (!frame.isEmpty()) {
          this.preparedVisibleSurfaceKey = surfaceKey;
          wc.invalidate();
          return { ok: true, attempts: attempt };
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
      wc.invalidate();
    }
    // Occluded/RDP windows can stall capturePage forever; do not block Test Lab forever.
    // Viewport JS + native bounds remain the hard gate in runTestCase preflight.
    return { ok: false, attempts: 2, error: lastError };
  }

  /**
   * Prime CDP + compositor after the view is hidden for Capture Mode.
   * With stayHidden capture, hidden surface stalls are avoided.
   */
  async prepareSurfaceCapture(): Promise<{ ok: boolean; attempts: number; error?: string }> {
    try {
      const img = await this.view.webContents.capturePage(undefined, { stayHidden: true });
      if (img.isEmpty()) throw new Error("Empty surface frame");
      return { ok: true, attempts: 1 };
    } catch (e) {
      return { ok: false, attempts: 1, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async capture(options?: {
    requireCanonical?: boolean;
    /** Skip evidence disk write + dataUrl (Collector extend path). */
    light?: boolean;
  }): Promise<Capture> {
    let release!: () => void;
    const prev = this.captureGate;
    this.captureGate = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      return await this.captureExclusive(options);
    } finally {
      release();
    }
  }

  private async captureExclusive(options?: {
    requireCanonical?: boolean;
    light?: boolean;
  }): Promise<Capture> {
    const requireCanonical = options?.requireCanonical !== false;
    const light = options?.light === true;
    const wc = this.view.webContents;
    const zoom = wc.getZoomFactor();
    if (Math.abs(zoom - this.zoom) > 0.001)
      throw new Error("Zoom đã thay đổi. Nạp lại môi trường trước khi test.");
    const wasHidden = !this.visible;
    if (wasHidden) {
      // Temporarily wake WebContentsView visibility so Chromium compositor generates
      // the display surface frame for the scrolled content without stalling.
      this.setNativeVisibility(true);
    }
    let raw: Buffer;
    const resumeCaptureGuard = this.captureGuard ? await this.captureGuard() : null;
    try {
      raw = await captureScreenshotBufferViaCdp({
        cdp: this.cdpSession,
        capturePagePng: async () => {
          const image = await wc.capturePage(undefined, { stayHidden: true });
          return image.toPNG();
        },
      });
    } finally {
      if (resumeCaptureGuard) {
        try { await resumeCaptureGuard(); } catch { /* ignore */ }
      }
      if (wasHidden && wc === this.view.webContents) {
        this.setNativeVisibility(this.visible);
      }
    }
    if (!raw.length) throw new Error("Browser trả về ảnh rỗng.");
    const metadata = await sharp(raw).metadata();
    if (requireCanonical) assertCanonicalScreenshot(metadata.width, metadata.height);
    const buffer = raw;
    const id = randomUUID();
    if (!light) {
      await mkdir(this.evidenceDir, { recursive: true });
      await writeFile(path.join(this.evidenceDir, `${id}.png`), buffer);
    }
    this.captures.set(id, buffer);
    if (this.captures.size > 70)
      this.captures.delete(this.captures.keys().next().value!);
    const width = requireCanonical
      ? this.bounds.width
      : (metadata.width ?? this.bounds.width);
    const height = requireCanonical
      ? this.bounds.height
      : (metadata.height ?? this.bounds.height);
    // contracts.Capture.backend remains "cdp-surface" (unchanged public shape).
    return {
      id,
      width,
      height,
      zoom,
      url: wc.getURL(),
      timestamp: new Date().toISOString(),
      backend: "cdp-surface",
      dataUrl: light ? "" : `data:image/png;base64,${buffer.toString("base64")}`,
    };
  }
  captureBuffer(id: string) {
    const b = this.captures.get(id);
    if (!b) throw new Error("Ảnh đã hết hạn; chụp lại.");
    return b;
  }
  async verifyWriteIdentity(identity: WriteIdentity, action: string, x: number, y: number, focused = false) {
    const wc = this.view.webContents;
    const zoom = wc.getZoomFactor();
    const point = imageToInput(x, y, this.bounds.width, this.bounds.height, this.bounds);
    const phase = focused ? "focused-input" : action === "CLICK_TARGET" ? "submit" : "input-hit";
    const bound = bindWriteIdentity(identity, action, {});
    const ok = await wc.executeJavaScriptInIsolatedWorld(1003, [{
      code: identityProbe(bound, { x: point.x / zoom, y: point.y / zoom }, phase),
    }]).catch(() => false);
    if (ok !== true || wc !== this.view.webContents) throw new Error(WRITE_IDENTITY_ERROR);
  }
  click(x: number, y: number) {
    if (!this.visible || !this.window.isVisible() || this.window.isMinimized())
      throw new Error("POC chỉ gửi input khi browser đang hiển thị.");
    if (this.bounds.width < 4 || this.bounds.height < 4)
      throw new Error(`POC: viewport ${this.bounds.width}×${this.bounds.height} — không click vào surface 0×0.`);
    const p = imageToInput(
      x,
      y,
      this.bounds.width,
      this.bounds.height,
      this.bounds,
    );
    this.view.webContents.focus();
    this.inputRoute = "browser";
    this.view.webContents.sendInputEvent({ type: "mouseMove", ...p });
    this.view.webContents.sendInputEvent({
      type: "mouseDown",
      ...p,
      button: "left",
      clickCount: 1,
    });
    this.view.webContents.sendInputEvent({
      type: "mouseUp",
      ...p,
      button: "left",
      clickCount: 1,
    });
  }
  /** Read the active element or the editable at a visual click point, including its associated label. */
  async activeElementMeta(point?: { x: number; y: number }): Promise<ActiveElementMeta> {
    const wc = this.view.webContents;
    if (wc.isDestroyed()) return { ...BODY_FOCUS };
    const cssPoint = point ? {
      x: Math.floor(point.x) / wc.getZoomFactor(),
      y: Math.floor(point.y) / wc.getZoomFactor(),
    } : null;
    try {
      const meta = await wc.executeJavaScript(
        `(() => {
          const point = ${JSON.stringify(cssPoint)};
          const hit = point ? document.elementFromPoint(point.x, point.y) : null;
          const el = point
            ? hit?.closest('input,textarea,[contenteditable]:not([contenteditable="false"])')
              || hit?.closest('label')?.control
            : document.activeElement;
          if (!el || el === document.body || el === document.documentElement)
            return { editable: false, key: "body", tag: "body" };
          const tag = (el.tagName || "").toLowerCase();
          const type = (el.getAttribute("type") || "text").toLowerCase();
          const editable = tag === "textarea" || el.isContentEditable === true
            || (tag === "input" && !/^(button|submit|checkbox|radio|file|reset|image|hidden)$/i.test(type));
          const key = tag + "#" + (el.id || "") + "[" + (el.getAttribute("name") || "") + "]";
          const path = [];
          for (let node = el; node.parentElement; node = node.parentElement) {
            path.push(Array.prototype.indexOf.call(node.parentElement.children, node));
          }
          return { editable: !!editable, key, tag, domIdentity: [performance.timeOrigin, key, ...path].join("/") };
        })()`,
        true,
      );
      if (!meta || typeof meta.key !== "string") return { ...BODY_FOCUS };
      return {
        editable: Boolean(meta.editable),
        key: meta.key,
        tag: typeof meta.tag === "string" ? meta.tag : "unknown",
        domIdentity: typeof meta.domIdentity === "string" ? meta.domIdentity : undefined,
      };
    } catch {
      return { ...BODY_FOCUS };
    }
  }
  /**
   * After click(), wait until focus is an editable control ready for typeOnly.
   * Does not call focus()/click() or pick another input via selectors.
   */
  async settleFocusAfterClickForType(
    before: ActiveElementMeta,
    timeoutMs = 400,
    expected?: ActiveElementMeta,
  ): Promise<{ settled: boolean; changed: boolean; tag?: string; elapsedMs: number }> {
    const wc = this.view.webContents;
    if (!wc.isDestroyed()) {
      try {
        await wc.executeJavaScript(
          "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
          true,
        );
      } catch {
        /* ignore */
      }
    }
    const t0 = Date.now();
    let after = before;
    while (Date.now() - t0 < timeoutMs) {
      after = await this.activeElementMeta();
      const elapsedMs = Date.now() - t0;
      if (shouldAcceptFocusSettle(before, after, elapsedMs, 80, expected)) {
        return {
          settled: true,
          changed: after.key !== before.key || (!before.editable && after.editable),
          tag: after.tag,
          elapsedMs,
        };
      }
      await new Promise((r) => setTimeout(r, 16));
    }
    const elapsedMs = Date.now() - t0;
    return {
      settled: false,
      changed: after.key !== before.key,
      tag: after.tag,
      elapsedMs,
    };
  }
  inputFocus() {
    return {
      browser: this.view.webContents.isFocused(),
      editor:
        this.window.webContents.isFocused() ||
        this.editors.some((wc) => wc.isFocused()),
      route: this.inputRoute,
      caret: "unknown" as const,
    };
  }
  async uploadFiles(files: string[], click: () => void, timeoutMs = 8000) {
    return chooseUploadFiles(this.cdpSession, files, click, timeoutMs);
  }

  /** Shared adapter instance — Recording resolves the same object via debugger registry. */
  getCdpSession(): CdpDebuggerSession {
    return this.cdpSession;
  }
  private requireInputRoute() {
    const focus = this.inputFocus();
    if (
      !this.visible ||
      !this.window.isVisible() ||
      this.window.isMinimized() ||
      focus.editor ||
      (!focus.browser &&
        (focus.route !== "browser" || !this.window.isFocused()))
    )
      throw new InputNotReady(focus);
    return focus;
  }
  async typeOnly(text: string, method: "keyboard" | "clipboard" = "keyboard") {
    // Deliberately do not call focus(), click(), or any DOM/CDP focus helper.
    const focus = this.requireInputRoute();
    if (!text || text.length > 20000)
      throw new Error("Nội dung cần từ 1 đến 20.000 ký tự.");
    if (!["keyboard", "clipboard"].includes(method))
      throw new Error("Phương thức nhập không hợp lệ.");
    if (method === "clipboard") {
      const read = async () => {
        const items = await clipboard.read();
        return Promise.all(
          items.map(
            async (item) =>
              new ClipboardItem(
                Object.fromEntries(
                  await Promise.all(
                    item.types.map(async (type) => [
                      type,
                      await item.getType(type),
                    ]),
                  ),
                ),
              ),
          ),
        );
      };
      const fingerprint = async (items: ClipboardItem[]) => {
        const hash = createHash("sha256");
        for (const item of items)
          for (const type of [...item.types].sort()) {
            hash.update(type);
            const value = await item.getType(type);
            hash.update(
              value instanceof Blob
                ? Buffer.from(await value.arrayBuffer())
                : JSON.stringify(value),
            );
          }
        return hash.digest("hex");
      };
      const result = await pasteWithClipboard(
        {
          read,
          write: async (items) => {
            if (items.length) await clipboard.write(items);
            else clipboard.clear();
          },
          writeText: (value) => clipboard.writeText(value),
          fingerprint,
        },
        text,
        () => this.view.webContents.paste(),
        () => {
          this.requireInputRoute();
        },
      );
      return { method, focus, ...result };
    }
    // Dispatch native keyboard text to the current focus, not insertText's last editable.
    // Shift+Enter sends a native line break without submitting by plain Enter.
    const wc = this.view.webContents;
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i++) {
      this.requireInputRoute();
      if (i) {
        this.view.webContents.sendInputEvent({
          type: "keyDown",
          keyCode: "Enter",
          modifiers: ["shift"],
        });
        this.view.webContents.sendInputEvent({
          type: "char",
          keyCode: "\r",
          modifiers: ["shift"],
        });
        this.view.webContents.sendInputEvent({
          type: "keyUp",
          keyCode: "Enter",
          modifiers: ["shift"],
        });
      }
      for (const character of lines[i]) {
        this.requireInputRoute();
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "char",
          text: character,
          unmodifiedText: character,
        });
      }
    }
    return { method, focus };
  }
  /**
   * Wheel at BrowserCore viewport center (or explicit DIP point inside the view).
   * Coordinates are relative to the WebContentsView, not the Windows desktop.
   * mouseMove first so Chromium routes the wheel to the element under the cursor
   * (required for Facebook nested scroll containers / post-detail modals).
   * Sign convention (verified by self-test): negative deltaY increases page scrollY (content moves up).
   */
  scroll(deltaY: number, point?: { x: number; y: number }, opts?: { requireFocus?: boolean }) {
    if (!Number.isFinite(deltaY) || Math.abs(deltaY) > 3000)
      throw new Error("Scroll cần trong khoảng -3000 đến 3000 DIP.");
    const requireFocus = opts?.requireFocus !== false;
    if (!this.visible || !this.window.isVisible())
      throw new Error("SCROLL: browser cần đang hiển thị.");
    if (requireFocus && !this.view.webContents.isFocused())
      throw new Error("SCROLL: browser cần đang hiển thị và có focus.");
    const bounds = this.view.getBounds();
    if (bounds.width < 4 || bounds.height < 4)
      throw new Error(`SCROLL: viewport native ${bounds.width}×${bounds.height} — không gửi wheel vào surface 0×0.`);
    const x = point && Number.isFinite(point.x) ? Math.round(point.x) : Math.round(bounds.width / 2);
    const y = point && Number.isFinite(point.y) ? Math.round(point.y) : Math.round(bounds.height / 2);
    const p = { x, y };
    this.inputRoute = "browser";
    // Park pointer on the wheel target before wheel — same pattern as click().
    this.view.webContents.sendInputEvent({ type: "mouseMove", ...p });
    this.view.webContents.sendInputEvent({
      type: "mouseWheel",
      ...p,
      deltaY,
      deltaX: 0,
    });
  }
  async flush() {
    await this.view.webContents.session.cookies.flushStore();
    await this.view.webContents.session.flushStorageData();
  }
  close() {
    this.cdpSession.onViewWillReplace("destroy");
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close();
  }
}
