import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

const DEFAULT_TTL_MS = 30 * 60 * 1000;

export function createSecurityContext(options = {}) {
  const enabled = options.enabled === true;
  const token = String(options.token || "");
  const allowlist = (options.allowlist || []).map(normalizeOrigin);
  const auditPath = options.auditPath;
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_TTL_MS;
  const startedAt = Date.now();
  const sessionId = randomBytes(8).toString("hex");

  function assertEnabled() {
    if (!enabled) {
      const err = new Error("Embedded Browser MCP bridge is OFF (set RPA_EMBEDDED_BROWSER_MCP=1).");
      err.code = "BRIDGE_OFF";
      throw err;
    }
  }

  function assertFreshSession() {
    if (Date.now() - startedAt > ttlMs) {
      const err = new Error("Bridge session expired.");
      err.code = "SESSION_EXPIRED";
      throw err;
    }
  }

  function assertAuth(headerValue) {
    assertEnabled();
    assertFreshSession();
    if (!token || token.length < 32) {
      const err = new Error("Bridge token missing or too short.");
      err.code = "AUTH_MISCONFIGURED";
      throw err;
    }
    const expected = `Bearer ${token}`;
    const provided = String(headerValue || "");
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      const err = new Error("Unauthorized.");
      err.code = "UNAUTHORIZED";
      throw err;
    }
  }

  function assertUrlAllowed(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      const err = new Error("URL is not allowlisted.");
      err.code = "URL_DENIED";
      throw err;
    }
    if (parsed.protocol === "file:") {
      const filePath = decodeURIComponent(parsed.pathname.replace(/^\/([A-Za-z]:)/, "$1"));
      if (!filePath.replaceAll("\\", "/").includes("/fixture/")) {
        const err = new Error("file:// URL outside fixture allowlist.");
        err.code = "URL_DENIED";
        throw err;
      }
      return;
    }
    const host = parsed.hostname.toLowerCase();
    const loopback = host === "127.0.0.1" || host === "localhost";
    const origin = normalizeOrigin(parsed.origin);
    const originHostOnly = normalizeOrigin(`${parsed.protocol}//${parsed.hostname}`);
    const allowed =
      allowlist.includes(origin) ||
      allowlist.includes(originHostOnly) ||
      (loopback && allowlist.some((entry) => entry.includes("127.0.0.1") || entry.includes("localhost")));
    if (!allowed) {
      const err = new Error(`Origin not allowlisted: ${origin}`);
      err.code = "URL_DENIED";
      throw err;
    }
  }

  async function audit(event, detail = {}) {
    if (!auditPath) return;
    await mkdir(path.dirname(auditPath), { recursive: true });
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      sessionId,
      event,
      detail: redact(detail),
    });
    await appendFile(auditPath, line + "\n", "utf8");
  }

  return {
    enabled,
    sessionId,
    expiresAt: startedAt + ttlMs,
    assertEnabled,
    assertFreshSession,
    assertAuth,
    assertUrlAllowed,
    audit,
    tokenFingerprint: token ? sha12(token) : null,
  };
}

function normalizeOrigin(value) {
  return String(value || "").replace(/\/$/, "").toLowerCase();
}

function sha12(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function redact(detail) {
  const clone = { ...detail };
  for (const key of Object.keys(clone)) {
    if (/token|cookie|password|secret|authorization/i.test(key)) {
      clone[key] = "[redacted]";
    }
  }
  return clone;
}
