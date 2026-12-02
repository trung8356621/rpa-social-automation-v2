import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { BrowserWindow, WebContentsView, app } from "electron";

/** Map screenshot pixel → DIP input inside WebContentsView bounds. */
export function imageToInput(x, y, imageWidth, imageHeight, bounds) {
  if (
    ![x, y, imageWidth, imageHeight].every(Number.isFinite) ||
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    x < 0 ||
    y < 0 ||
    x >= imageWidth ||
    y >= imageHeight
  ) {
    throw new Error("Point outside screenshot.");
  }
  return {
    x: Math.floor((x * bounds.width) / imageWidth),
    y: Math.floor((y * bounds.height) / imageHeight),
  };
}

/**
 * QA-only embedded browser host.
 * Mirrors Creator BrowserCore / Client OrcBrowserHost I/O surface without product wiring.
 */
export class EmbeddedBrowserHost {
  constructor(options) {
    this.security = options.security;
    this.fixturePath = options.fixturePath;
    this.bounds = { x: 24, y: 72, width: 1024, height: 560 };
    this.partition = "persist:rpa-embedded-mcp-poc";
    this.window = null;
    this.view = null;
    this.fixtureServer = null;
    this.fixtureUrl = null;
    this.shellLabel = "ELECTRON-SHELL-ONLY";
    this.createdAt = new Date().toISOString();
  }

  async start() {
    this.security.assertEnabled();
    await app.whenReady();
    this.onProgress?.("whenReady");

    this.fixtureUrl = await this.startFixtureServer();
    this.security.assertUrlAllowed(this.fixtureUrl);
    this.onProgress?.(`fixtureServer ${this.fixtureUrl}`);

    this.window = new BrowserWindow({
      width: 1100,
      height: 720,
      show: true,
      title: this.shellLabel,
      backgroundColor: "#1b2430",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.onProgress?.("BrowserWindow");

    // Distinct shell paint (must NOT appear in embedded capture).
    await this.window.loadURL(
      `data:text/html,${encodeURIComponent(
        `<!doctype html><html><body style="margin:0;background:#1b2430;color:#9fb3c8;font:14px Segoe UI">
        <div style="padding:18px 24px">${this.shellLabel}</div>
        <div style="padding:0 24px;opacity:.7">Embedded WebContentsView below · MCP must capture that surface only</div>
        </body></html>`,
      )}`,
    );
    this.onProgress?.("shellLoaded");

    this.view = new WebContentsView({
      webPreferences: {
        partition: this.partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    this.onProgress?.("WebContentsView");
    this.window.contentView.addChildView(this.view);
    this.view.setBounds(this.bounds);

    this.onProgress?.(`loadFixture ${this.fixtureUrl}`);
    await new Promise((resolve, reject) => {
      const wc = this.view.webContents;
      const timer = setTimeout(() => reject(new Error("fixture load timeout")), 10000);
      const onFail = (_e, code, desc, url) => {
        cleanup();
        reject(new Error(`fixture load failed: ${code} ${desc} ${url}`));
      };
      const onDone = () => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        clearTimeout(timer);
        wc.removeListener("did-finish-load", onDone);
        wc.removeListener("did-fail-load", onFail);
      };
      wc.once("did-finish-load", onDone);
      wc.once("did-fail-load", onFail);
      // Fire-and-forget; completion is event-driven (avoids rare loadURL promise stalls).
      Promise.resolve(wc.loadURL(this.fixtureUrl)).catch((error) => {
        cleanup();
        reject(error);
      });
    });
    this.onProgress?.("fixtureLoaded");
    this.window.show();
    this.window.focus();
    this.view.setVisible(true);
    this.view.webContents.focus();
    // Warm the compositor so the first MCP screenshot does not race an empty surface.
    for (let i = 0; i < 3; i++) {
      try {
        await captureWebContentsPng(this.view.webContents);
        this.onProgress?.(`surfaceWarmok attempt=${i + 1}`);
        break;
      } catch (error) {
        this.onProgress?.(`surfaceWarmFail attempt=${i + 1} ${String(error?.message || error)}`);
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    await this.security.audit("host.start", {
      fixture: path.basename(this.fixturePath),
      fixtureUrl: this.fixtureUrl,
      partition: this.partition,
      bounds: this.bounds,
    });
  }

  async startFixtureServer() {
    const html = await readFile(this.fixturePath);
    const server = createServer((req, res) => {
      if (req.url === "/" || req.url === "/index.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      res.writeHead(404).end("not found");
    });
    await new Promise((resolve, reject) => {
      server.listen(0, "127.0.0.1", (err) => (err ? reject(err) : resolve()));
    });
    this.fixtureServer = server;
    const address = server.address();
    return `http://127.0.0.1:${address.port}/`;
  }

  listBrowsers() {
    const wc = this.requireView();
    return [
      {
        id: "embedded-0",
        kind: "WebContentsView",
        url: safeUrl(wc.getURL()),
        title: wc.getTitle(),
        bounds: { ...this.bounds },
        partition: this.partition,
        shellTitle: this.window?.getTitle() || null,
      },
    ];
  }

  getState(browserId = "embedded-0") {
    this.assertBrowser(browserId);
    const wc = this.requireView();
    return {
      id: browserId,
      url: safeUrl(wc.getURL()),
      title: wc.getTitle(),
      bounds: { ...this.bounds },
      zoom: wc.getZoomFactor(),
      isDestroyed: wc.isDestroyed(),
      isFocused: wc.isFocused(),
      shellFocused: this.window?.webContents.isFocused() === true,
      partition: this.partition,
      sessionExpiresAt: new Date(this.security.expiresAt).toISOString(),
    };
  }

  async screenshot(browserId = "embedded-0", options = {}) {
    this.assertBrowser(browserId);
    const wc = this.requireView();
    this.security.assertUrlAllowed(wc.getURL());
    const includeShellCompare = options.includeShellCompare === true;
    this.window?.focus();
    this.view.setVisible(true);
    wc.focus();

    const embeddedPng = await withTimeout(captureWebContentsPng(wc), 8000, "embedded capturePage");
    const result = {
      id: randomUUID(),
      browserId,
      target: "embedded",
      width: this.bounds.width,
      height: this.bounds.height,
      url: safeUrl(wc.getURL()),
      mimeType: "image/png",
      pngBase64: embeddedPng.toString("base64"),
      bytes: embeddedPng.length,
      backend: "webContents.capturePage",
      timestamp: new Date().toISOString(),
    };
    // Ensure metadata width/height match returned PNG semantics for click mapping.
    // capturePage returns DIP-sized bitmaps for this harness viewport.

    if (includeShellCompare && this.window && !this.window.isDestroyed()) {
      const shellImage = await withTimeout(this.window.capturePage(), 8000, "shell capturePage");
      const shellPng = shellImage.toPNG();
      result.shellCompare = {
        target: "shell",
        bytes: shellPng.length,
        pngBase64: shellPng.toString("base64"),
        note: "Shell composite includes chrome; embedded capture must differ.",
      };
    }

    await this.security.audit("browser_screenshot", {
      browserId,
      bytes: result.bytes,
      url: result.url,
      includeShellCompare,
    });
    return result;
  }

  async click(browserId, x, y, imageWidth, imageHeight) {
    this.assertBrowser(browserId);
    const wc = this.requireView();
    this.security.assertUrlAllowed(wc.getURL());
    const p = imageToInput(x, y, imageWidth, imageHeight, this.bounds);
    wc.focus();
    wc.sendInputEvent({ type: "mouseMove", ...p });
    wc.sendInputEvent({ type: "mouseDown", ...p, button: "left", clickCount: 1 });
    wc.sendInputEvent({ type: "mouseUp", ...p, button: "left", clickCount: 1 });
    await this.security.audit("browser_click", { browserId, x, y, mapped: p });
    return { ok: true, mapped: p };
  }

  async type(browserId, text) {
    this.assertBrowser(browserId);
    if (!text || text.length > 2000) throw new Error("Text must be 1..2000 chars for POC.");
    const wc = this.requireView();
    this.security.assertUrlAllowed(wc.getURL());
    wc.focus();
    for (const ch of text) {
      wc.sendInputEvent({ type: "char", keyCode: ch });
    }
    await this.security.audit("browser_type", { browserId, chars: text.length });
    return { ok: true, chars: text.length };
  }

  async scroll(browserId, deltaY, point) {
    this.assertBrowser(browserId);
    if (!Number.isFinite(deltaY) || Math.abs(deltaY) > 3000) {
      throw new Error("deltaY must be within ±3000.");
    }
    const wc = this.requireView();
    this.security.assertUrlAllowed(wc.getURL());
    const x = point?.x ?? Math.round(this.bounds.width / 2);
    const y = point?.y ?? Math.round(this.bounds.height / 2);
    wc.focus();
    wc.sendInputEvent({ type: "mouseMove", x, y });
    wc.sendInputEvent({ type: "mouseWheel", x, y, deltaY, deltaX: 0 });
    await this.security.audit("browser_scroll", { browserId, deltaY, x, y });
    return { ok: true, deltaY, point: { x, y } };
  }

  async pressKey(browserId, key, modifiers = []) {
    this.assertBrowser(browserId);
    const allowed = new Set([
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
    if (!allowed.has(key)) throw new Error(`Key not allowlisted: ${key}`);
    const wc = this.requireView();
    this.security.assertUrlAllowed(wc.getURL());
    const mods = Array.isArray(modifiers) ? modifiers.filter((m) => ["shift", "control", "alt"].includes(m)) : [];
    wc.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: mods });
    if (key.length === 1) {
      wc.sendInputEvent({ type: "char", keyCode: key, modifiers: mods });
    }
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers: mods });
    await this.security.audit("browser_press_key", { browserId, key, modifiers: mods });
    return { ok: true, key, modifiers: mods };
  }

  async wait(browserId, ms = 250) {
    this.assertBrowser(browserId);
    const waitMs = Math.min(Math.max(Number(ms) || 0, 0), 5000);
    await new Promise((r) => setTimeout(r, waitMs));
    await this.security.audit("browser_wait", { browserId, ms: waitMs });
    return { ok: true, waitedMs: waitMs, state: this.getState(browserId) };
  }

  /** Restricted fixture probe — not arbitrary JS execution. */
  async fixtureProbe(browserId = "embedded-0") {
    this.assertBrowser(browserId);
    const wc = this.requireView();
    this.security.assertUrlAllowed(wc.getURL());
    const probe = await wc.executeJavaScript(
      `(() => {
        const marker = document.getElementById('marker');
        const name = document.getElementById('name');
        const status = document.getElementById('status');
        const rect = name ? name.getBoundingClientRect() : null;
        return {
          markerText: marker ? marker.textContent : null,
          nameValue: name ? name.value : null,
          scrollY: Math.round(window.scrollY),
          statusText: status ? status.textContent : null,
          focused: document.activeElement ? document.activeElement.id : null,
          nameRect: rect
            ? {
                x: Math.round(rect.left + rect.width / 2),
                y: Math.round(rect.top + rect.height / 2),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              }
            : null,
        };
      })()`,
      true,
    );
    return probe;
  }

  async stop() {
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.window?.contentView.removeChildView(this.view);
      this.view.webContents.close();
    }
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    if (this.fixtureServer) {
      await new Promise((resolve) => this.fixtureServer.close(() => resolve()));
      this.fixtureServer = null;
    }
    this.view = null;
    this.window = null;
    await this.security.audit("host.stop", {});
  }

  requireView() {
    if (!this.view || this.view.webContents.isDestroyed()) {
      throw new Error("Embedded browser is not available.");
    }
    return this.view.webContents;
  }

  assertBrowser(browserId) {
    this.security.assertFreshSession();
    if (browserId !== "embedded-0") throw new Error(`Unknown browserId: ${browserId}`);
  }

  async waitForLoad() {
    const wc = this.requireView();
    if (wc.isLoading()) {
      await new Promise((resolve) => wc.once("did-finish-load", resolve));
    }
  }
}

async function captureWebContentsPng(wc) {
  // Embedded WebContents only — never BrowserWindow.capturePage for the primary image.
  if (typeof wc.invalidate === "function") wc.invalidate();
  await Promise.race([
    wc.executeJavaScript(
      "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
      true,
    ),
    new Promise((r) => setTimeout(r, 500)),
  ]).catch(() => undefined);

  const tryCapturePage = async (stayHidden) => {
    const image = await wc.capturePage(undefined, stayHidden ? { stayHidden: true } : undefined);
    if (image.isEmpty()) throw new Error("EMPTY_SURFACE_FRAME");
    const buf = image.toPNG();
    if (!buf.length) throw new Error("screenshot empty from capturePage");
    return buf;
  };

  try {
    return await tryCapturePage(false);
  } catch {
    try {
      return await tryCapturePage(true);
    } catch (pageError) {
      try {
        if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
        await wc.debugger.sendCommand("Page.enable").catch(() => undefined);
        const frame = await wc.debugger.sendCommand("Page.captureScreenshot", { format: "png" });
        const buf = Buffer.from(frame.data, "base64");
        if (!buf.length) throw new Error("CDP screenshot empty");
        return buf;
      } catch (cdpError) {
        throw new Error(
          `screenshot failed page=${String(pageError?.message || pageError)} cdp=${String(cdpError?.message || cdpError)}`,
        );
      }
    }
  }
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms)),
  ]);
}

function safeUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol === "file:") return u.href;
    return `${u.origin}${u.pathname}`;
  } catch {
    return "";
  }
}
