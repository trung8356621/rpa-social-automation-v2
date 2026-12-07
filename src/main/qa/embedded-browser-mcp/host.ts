import { randomUUID } from "node:crypto";
import path from "node:path";
import sharp from "sharp";
import type { BrowserCore } from "../../browser-core.js";
import type { QaBridgeSecurity } from "./security.js";
import {
  OBSERVE_SCRIPT,
  boundsToRoi,
  compactSnapshot,
  diffSnapshots,
  findElements,
  saveEvidencePng,
  type CompactSnapshot,
  type ObserveQuery,
  type RawObservation,
} from "./observe.js";

const BROWSER_ID = "creator-embedded";

const ALLOWED_KEYS = new Set([
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
]);

export type CreatorQaTabInfo = {
  tabId: string;
  browserId: string;
  name: string;
  partition: string;
  active: boolean;
  lastUrl?: string | null;
};

/** Injected from main — reuses BrowserSessions + switchBrowserSession. */
export type CreatorQaTabApi = {
  listTabs: () => CreatorQaTabInfo[];
  selectTab: (tabId: string) => Promise<CreatorQaTabInfo>;
  ensureFixtureTab?: (name: string, url: string) => Promise<CreatorQaTabInfo>;
};

export class CreatorEmbeddedBrowserMcpHost {
  private generation = 1;
  private webContentsId = 0;
  private lastSnapshot?: CompactSnapshot;
  private snapshots = new Map<string, CompactSnapshot>();
  private lastImage?: { revision: string; sha256: string; path: string; bytes: number };

  constructor(
    private readonly browser: BrowserCore,
    private readonly security: QaBridgeSecurity,
    private readonly getPartition: () => string,
    private readonly getSessionLabel: () => string,
    private readonly tabApi: CreatorQaTabApi,
    private readonly evidenceDir = path.join(process.cwd(), ".local", "qa-observe"),
  ) {
    this.bindCurrentView();
  }

  /** Bind only after BrowserCore and Creator have committed the active view and session. */
  onViewActivated() {
    this.generation += 1;
    this.bindCurrentView();
    void this.security.audit("view.replaced", {
      generation: this.generation,
      webContentsId: this.webContentsId,
    }).catch(console.error);
  }

  private bindCurrentView() {
    const wc = this.browser.view.webContents;
    this.webContentsId = wc.isDestroyed() ? 0 : wc.id;
  }

  listBrowsers() {
    this.security.assertFreshSession();
    const wc = this.requireLive();
    return {
      browsers: [
        {
          id: BROWSER_ID,
          kind: "WebContentsView",
          app: "creator",
          generation: this.generation,
          webContentsId: this.webContentsId,
          url: safeUrl(wc.getURL()),
          title: wc.getTitle(),
          bounds: { ...this.browser.bounds },
          nativeBounds: this.browser.view.getBounds(),
          zoom: wc.getZoomFactor(),
          partition: this.getPartition(),
          sessionLabel: this.getSessionLabel(),
        },
      ],
    };
  }

  getState(browserId = BROWSER_ID, generation?: number) {
    this.assertBrowser(browserId, generation);
    const wc = this.requireLive();
    return {
      id: BROWSER_ID,
      app: "creator",
      generation: this.generation,
      webContentsId: this.webContentsId,
      url: safeUrl(wc.getURL()),
      title: wc.getTitle(),
      bounds: { ...this.browser.bounds },
      nativeBounds: this.browser.view.getBounds(),
      zoom: wc.getZoomFactor(),
      visible: this.browser.visible,
      nativeVisible: this.browser.view.getVisible(),
      isDestroyed: wc.isDestroyed(),
      isFocused: wc.isFocused(),
      shellFocused: this.browser.window.webContents.isFocused(),
      partition: this.getPartition(),
      sessionLabel: this.getSessionLabel(),
      sessionExpiresAt: new Date(this.security.expiresAt).toISOString(),
      inputFocus: this.browser.inputFocus(),
    };
  }

  async observe(browserId = BROWSER_ID, generation?: number) {
    this.assertBrowser(browserId, generation);
    const wc = this.requireLive();
    const raw = await this.readPage(wc);
    const snapshot = compactSnapshot(raw, wc.getZoomFactor());
    this.lastSnapshot = snapshot;
    this.snapshots.set(snapshot.snapshotRevision, snapshot);
    if (this.snapshots.size > 8) this.snapshots.delete(this.snapshots.keys().next().value!);
    await this.security.audit("browser_observe", {
      browserId,
      snapshotRevision: snapshot.snapshotRevision,
      elementCount: snapshot.elementCount,
      url: snapshot.url,
      generation: this.generation,
    });
    return {
      ...snapshot,
      generation: this.generation,
      webContentsId: this.webContentsId,
      bounds: { ...this.browser.bounds },
      visible: this.browser.visible,
      focused: wc.isFocused(),
      inputFocus: this.browser.inputFocus(),
    };
  }

  async find(browserId: string, query: ObserveQuery, snapshotRevision?: string, generation?: number) {
    const snapshot = await this.requireSnapshot(browserId, snapshotRevision, generation);
    return findElements(snapshot, query);
  }

  async observeDiff(browserId: string, sinceRevision?: string, generation?: number) {
    const current = compactSnapshot(await this.readPage(this.requireObserved(browserId, generation)), this.requireLive().getZoomFactor());
    const previous = sinceRevision ? this.snapshots.get(sinceRevision) : this.lastSnapshot;
    if (sinceRevision && !previous) throw Object.assign(new Error("STALE_SNAPSHOT"), { code: "STALE_SNAPSHOT" });
    this.lastSnapshot = current;
    this.snapshots.set(current.snapshotRevision, current);
    return diffSnapshots(previous, current);
  }

  async waitState(
    browserId: string,
    condition: { timeoutMs?: number; urlIncludes?: string; role?: string; name?: string; present?: boolean },
    generation?: number,
  ) {
    this.assertBrowser(browserId, generation);
    const timeoutMs = Math.min(Math.max(Number(condition.timeoutMs) || 3000, 250), 8000);
    const started = Date.now();
    let last = await this.observe(browserId, this.generation);
    while (Date.now() - started < timeoutMs) {
      if (this.stateMatches(last, condition)) {
        await this.security.audit("browser_wait_state", { browserId, matched: true, waitedMs: Date.now() - started });
        return { matched: true, waitedMs: Date.now() - started, snapshot: last };
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
      last = await this.observe(browserId, this.generation);
    }
    await this.security.audit("browser_wait_state", { browserId, matched: false, waitedMs: Date.now() - started });
    return { matched: false, waitedMs: Date.now() - started, snapshot: last };
  }

  elementRoi(snapshotRevision: string, elementId: string, capture: { width: number; height: number }) {
    const snapshot = this.snapshots.get(snapshotRevision) || (this.lastSnapshot?.snapshotRevision === snapshotRevision ? this.lastSnapshot : undefined);
    if (!snapshot) throw Object.assign(new Error("STALE_SNAPSHOT"), { code: "STALE_SNAPSHOT" });
    const element = snapshot.elements.find((item) => item.id === elementId);
    if (!element) throw Object.assign(new Error("UNKNOWN_ELEMENT"), { code: "UNKNOWN_ELEMENT" });
    return { element, roi: boundsToRoi(element.bounds, snapshot.viewport, capture) };
  }

  async evidenceImage(
    browserId: string,
    options: { includeImage?: boolean; forceImage?: boolean; roi?: { x: number; y: number; width: number; height: number }; maxWidth?: number } = {},
    generation?: number,
  ) {
    const shot = await this.screenshot(browserId, generation, false, true);
    const source = Buffer.from(String(shot.pngBase64), "base64");
    let image = sharp(source);
    if (options.roi) {
      image = image.extract({ left: options.roi.x, top: options.roi.y, width: options.roi.width, height: options.roi.height });
    }
    const maxWidth = Math.min(Math.max(Number(options.maxWidth) || 640, 64), 1280);
    const meta = await image.metadata();
    if ((meta.width || 0) > maxWidth) image = image.resize({ width: maxWidth });
    const png = await image.png().toBuffer();
    const saved = await saveEvidencePng(this.evidenceDir, png, "browser");
    const unchanged = this.lastImage?.sha256 === saved.sha256;
    this.lastImage = { revision: this.lastSnapshot?.snapshotRevision || "", ...saved };
    const include = options.includeImage === true && (options.forceImage === true || !unchanged);
    await this.security.audit("browser_evidence_image", { browserId, bytes: saved.bytes, included: include, reused: unchanged });
    return {
      id: shot.id,
      width: shot.width,
      height: shot.height,
      zoom: shot.zoom,
      url: shot.url,
      bytes: saved.bytes,
      sha256: saved.sha256,
      evidencePath: saved.path,
      reused: unchanged,
      imageOmitted: !include,
      ...(include ? { pngBase64: png.toString("base64"), mimeType: "image/png" } : {}),
    };
  }

  async screenshot(browserId = BROWSER_ID, generation?: number, includeShellCompare = false, includeImage = false) {
    this.assertBrowser(browserId, generation);
    const wc = this.requireLive();
    this.security.assertUrlAllowed(wc.getURL());
    if (this.browser.view.getVisible()) {
      this.browser.window.show();
      this.browser.window.focus();
      wc.focus();
      await this.browser.prepareVisibleSurface().catch(() => undefined);
    }

    let buffer: Buffer | null = null;
    let meta: {
      id: string;
      width: number;
      height: number;
      zoom: number;
      url: string;
      backend: string;
      timestamp: string;
    } | null = null;

    try {
      const capture = await this.browser.capture({ requireCanonical: false, light: true });
      buffer = this.browser.captureBuffer(capture.id);
      meta = {
        id: capture.id,
        width: capture.width,
        height: capture.height,
        zoom: capture.zoom,
        url: safeUrl(capture.url),
        backend: capture.backend,
        timestamp: capture.timestamp,
      };
    } catch {
      /* fall through */
    }

    if (!buffer || buffer.length < 100) {
      if (typeof wc.invalidate === "function") wc.invalidate();
      await Promise.race([
        wc.executeJavaScript(
          "new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(r)))",
          true,
        ),
        new Promise((r) => setTimeout(r, 500)),
      ]).catch(() => undefined);
      let image = await wc.capturePage(undefined, { stayHidden: true });
      if (image.isEmpty() && this.browser.view.getVisible()) image = await wc.capturePage();
      buffer = image.toPNG();
      meta = {
        id: randomUUID(),
        width: this.browser.bounds.width,
        height: this.browser.bounds.height,
        zoom: wc.getZoomFactor(),
        url: safeUrl(wc.getURL()),
        backend: "webContents.capturePage",
        timestamp: new Date().toISOString(),
      };
    }

    if (!buffer || buffer.length < 100 || !meta) {
      throw Object.assign(new Error("Embedded screenshot empty after capture fallbacks."), {
        code: "SCREENSHOT_EMPTY",
      });
    }

    const saved = await saveEvidencePng(this.evidenceDir, buffer, "browser");
    const result: Record<string, unknown> = {
      id: meta.id,
      browserId: BROWSER_ID,
      generation: this.generation,
      webContentsId: this.webContentsId,
      target: "embedded",
      width: meta.width,
      height: meta.height,
      zoom: meta.zoom,
      url: meta.url,
      mimeType: "image/png",
      bytes: buffer.length,
      sha256: saved.sha256,
      evidencePath: saved.path,
      ...(includeImage ? { pngBase64: buffer.toString("base64") } : { imageOmitted: true }),
      backend: meta.backend,
      timestamp: meta.timestamp,
      bounds: { ...this.browser.bounds },
    };
    if (includeShellCompare && !this.browser.window.isDestroyed()) {
      const shell = await this.browser.window.capturePage();
      const shellPng = shell.toPNG();
      result.shellCompare = {
        target: "shell",
        bytes: shellPng.length,
        ...(includeImage ? { pngBase64: shellPng.toString("base64") } : { imageOmitted: true }),
      };
    }
    await this.security.audit("browser_screenshot", {
      browserId,
      bytes: Number(result.bytes || 0),
      url: safeUrl(wc.getURL()),
      generation: this.generation,
    });
    return result;
  }

  async click(
    browserId: string,
    x: number,
    y: number,
    imageWidth: number,
    imageHeight: number,
    generation?: number,
  ) {
    this.assertBrowser(browserId, generation);
    const wc = this.requireLive();
    this.security.assertUrlAllowed(wc.getURL());
    // Screenshot pixels → viewport DIP, then BrowserCore.click (image space ≡ bounds DIP).
    const mapped = {
      x: Math.floor((x * this.browser.bounds.width) / imageWidth),
      y: Math.floor((y * this.browser.bounds.height) / imageHeight),
    };
    this.browser.click(mapped.x, mapped.y);
    await this.security.audit("browser_click", { browserId, x, y, mapped, generation: this.generation });
    return { ok: true, mapped, generation: this.generation };
  }

  async type(browserId: string, text: string, generation?: number) {
    this.assertBrowser(browserId, generation);
    if (!text || text.length > 2000) {
      throw Object.assign(new Error("Text must be 1..2000 chars for QA bridge."), {
        code: "BAD_ARGS",
      });
    }
    const wc = this.requireLive();
    this.security.assertUrlAllowed(wc.getURL());
    let method: "keyboard" | "sendInputEvent" = "keyboard";
    try {
      // Prefer BrowserCore typeOnly when focus route is ready.
      await this.browser.typeOnly(text, "keyboard");
    } catch {
      // QA fallback: char events to the embedded WebContents only (no OS clipboard).
      method = "sendInputEvent";
      wc.focus();
      for (const ch of text) {
        wc.sendInputEvent({ type: "char", keyCode: ch });
      }
    }
    await this.security.audit("browser_type", {
      browserId,
      chars: text.length,
      method,
      generation: this.generation,
    });
    return { ok: true, chars: text.length, method, generation: this.generation };
  }

  async scroll(
    browserId: string,
    deltaY: number,
    point: { x?: number; y?: number } | undefined,
    generation?: number,
  ) {
    this.assertBrowser(browserId, generation);
    const wc = this.requireLive();
    this.security.assertUrlAllowed(wc.getURL());
    this.browser.scroll(deltaY, point?.x != null && point?.y != null ? { x: point.x, y: point.y } : undefined, {
      requireFocus: false,
    });
    await this.security.audit("browser_scroll", {
      browserId,
      deltaY,
      generation: this.generation,
    });
    return { ok: true, deltaY, generation: this.generation };
  }

  async pressKey(browserId: string, key: string, modifiers: string[] = [], generation?: number) {
    this.assertBrowser(browserId, generation);
    if (!ALLOWED_KEYS.has(key)) {
      throw Object.assign(new Error(`Key not allowlisted: ${key}`), { code: "KEY_DENIED" });
    }
    const wc = this.requireLive();
    this.security.assertUrlAllowed(wc.getURL());
    const mods = modifiers.filter((m) => ["shift", "control", "alt"].includes(m));
    wc.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: mods as Array<"shift" | "control" | "alt"> });
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers: mods as Array<"shift" | "control" | "alt"> });
    await this.security.audit("browser_press_key", { browserId, key, modifiers: mods, generation: this.generation });
    return { ok: true, key, modifiers: mods, generation: this.generation };
  }

  async wait(browserId: string, ms = 250, generation?: number) {
    this.assertBrowser(browserId, generation);
    const waitMs = Math.min(Math.max(Number(ms) || 0, 0), 5000);
    await new Promise((r) => setTimeout(r, waitMs));
    await this.security.audit("browser_wait", { browserId, ms: waitMs, generation: this.generation });
    return { ok: true, waitedMs: waitMs, state: this.getState(browserId, this.generation) };
  }

  listTabs() {
    this.security.assertFreshSession();
    this.bindCurrentView();
    const tabs = this.tabApi.listTabs();
    return {
      browserId: BROWSER_ID,
      activeTabId: this.getSessionLabel(),
      activeBrowserId: BROWSER_ID,
      generation: this.generation,
      webContentsId: this.webContentsId,
      partition: this.getPartition(),
      tabs,
    };
  }

  async selectTab(tabId: string, generation?: number) {
    this.security.assertFreshSession();
    if (generation != null && Number(generation) !== this.generation) {
      throw Object.assign(
        new Error(`Stale browser generation ${generation}; current=${this.generation}`),
        { code: "STALE_BROWSER" },
      );
    }
    const beforeId = this.getSessionLabel();
    const beforeWc = this.webContentsId;
    let selected: CreatorQaTabInfo;
    try {
      selected = await this.tabApi.selectTab(String(tabId || ""));
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code) throw error;
      throw Object.assign(new Error(String((error as Error)?.message || error)), {
        code: /không tìm thấy|not found/i.test(String((error as Error)?.message || error))
          ? "UNKNOWN_TAB"
          : "TAB_SWITCH_FAILED",
      });
    }
    this.bindCurrentView();
    await this.security.audit("browser_select_tab", {
      tabId: selected.tabId,
      fromTabId: beforeId,
      generation: this.generation,
      webContentsId: this.webContentsId,
      previousWebContentsId: beforeWc,
    });
    return {
      ok: true,
      browserId: BROWSER_ID,
      tabId: selected.tabId,
      name: selected.name,
      partition: selected.partition,
      active: true,
      generation: this.generation,
      webContentsId: this.webContentsId,
      url: safeUrl(this.requireLive().getURL()),
      switched: selected.tabId !== beforeId,
    };
  }

  async ensureFixtureTab(name: string, url: string) {
    this.security.assertFreshSession();
    if (process.env.RPA_EMBEDDED_BROWSER_MCP_ALLOW_TAB_SETUP !== "1") {
      throw Object.assign(new Error("Fixture tab setup is disabled."), { code: "TOOL_DENIED" });
    }
    if (!this.tabApi.ensureFixtureTab) {
      throw Object.assign(new Error("Fixture tab setup is not wired."), { code: "TOOL_DENIED" });
    }
    this.security.assertUrlAllowed(url);
    const tab = await this.tabApi.ensureFixtureTab(name, url);
    this.bindCurrentView();
    await this.security.audit("qa_ensure_fixture_tab", {
      tabId: tab.tabId,
      name: tab.name,
      generation: this.generation,
    });
    return {
      ok: true,
      browserId: BROWSER_ID,
      tabId: tab.tabId,
      name: tab.name,
      partition: tab.partition,
      generation: this.generation,
      webContentsId: this.webContentsId,
      url: safeUrl(this.requireLive().getURL()),
    };
  }

  /** Restricted fixture probe — allowlisted pages only; not a general eval tool. */
  async fixtureProbe(browserId = BROWSER_ID, generation?: number) {
    this.assertBrowser(browserId, generation);
    const wc = this.requireLive();
    this.security.assertUrlAllowed(wc.getURL());
    const probe = await wc.executeJavaScript(
      `(() => {
        const draft = document.getElementById('draft');
        const composer = document.getElementById('composer');
        const marker = document.getElementById('marker');
        const name = document.getElementById('name');
        const rectOf = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return {
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
            width: Math.round(r.width),
            height: Math.round(r.height),
          };
        };
        return {
          markerText: marker ? marker.textContent : null,
          nameValue: name && 'value' in name ? name.value : null,
          draftValue: draft && 'value' in draft ? draft.value : (draft ? draft.innerText : null),
          scrollY: Math.round(window.scrollY),
          focused: document.activeElement ? document.activeElement.id : null,
          draftRect: rectOf(draft),
          nameRect: rectOf(name),
          composerRect: rectOf(composer),
          title: document.title || null,
        };
      })()`,
      true,
    );
    return {
      ...probe,
      generation: this.generation,
      webContentsId: this.webContentsId,
      tabId: this.getSessionLabel(),
      browserId: BROWSER_ID,
      partition: this.getPartition(),
    };
  }

  private requireObserved(browserId: string, generation?: number) {
    this.assertBrowser(browserId, generation);
    return this.requireLive();
  }

  private async requireSnapshot(browserId: string, snapshotRevision: string | undefined, generation?: number) {
    this.assertBrowser(browserId, generation);
    if (!snapshotRevision) return (await this.observe(browserId, this.generation)) as CompactSnapshot;
    const cached = this.snapshots.get(snapshotRevision);
    if (!cached) throw Object.assign(new Error("STALE_SNAPSHOT"), { code: "STALE_SNAPSHOT" });
    return cached;
  }

  private stateMatches(
    snapshot: CompactSnapshot,
    condition: { urlIncludes?: string; role?: string; name?: string; present?: boolean },
  ) {
    if (condition.urlIncludes && !snapshot.url.includes(condition.urlIncludes)) return false;
    if (!condition.name && !condition.role) return true;
    const found = findElements(snapshot, { role: condition.role, name: condition.name, visible: true }).matchCount > 0;
    return condition.present === false ? !found : found;
  }

  private async readPage(wc: ReturnType<CreatorEmbeddedBrowserMcpHost["requireLive"]>): Promise<RawObservation> {
    try {
      return await wc.executeJavaScriptInIsolatedWorld(1004, [{ code: OBSERVE_SCRIPT }]) as RawObservation;
    } catch {
      return await wc.executeJavaScript(OBSERVE_SCRIPT, true) as RawObservation;
    }
  }

  private assertBrowser(browserId: string, generation?: number) {
    this.security.assertFreshSession();
    if (browserId !== BROWSER_ID) {
      throw Object.assign(new Error(`Unknown browserId: ${browserId}`), {
        code: "UNKNOWN_BROWSER",
      });
    }
    if (generation != null && Number(generation) !== this.generation) {
      throw Object.assign(
        new Error(`Stale browser generation ${generation}; current=${this.generation}`),
        { code: "STALE_BROWSER" },
      );
    }
    const wc = this.browser.view.webContents;
    if (wc.isDestroyed() || wc.id !== this.webContentsId) {
      throw Object.assign(new Error("Browser WebContents replaced or destroyed."), {
        code: "STALE_BROWSER",
      });
    }
  }

  private requireLive() {
    const wc = this.browser.view.webContents;
    if (wc.isDestroyed()) {
      throw Object.assign(new Error("Embedded browser is not available."), {
        code: "BROWSER_GONE",
      });
    }
    return wc;
  }
}

function safeUrl(raw: string) {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return "";
  }
}

export function newCaptureId() {
  return randomUUID();
}
