import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const POC_ROOT = path.resolve(__dirname, "..");
export const EVIDENCE_DIR = path.join(POC_ROOT, "evidence");
export const CLI_EVIDENCE_DIR = path.join(EVIDENCE_DIR, "cli");

/**
 * Load loopback bridge runtime without exposing the Bearer token to callers' stdout.
 * Token is kept in-memory only for Authorization headers.
 */
export async function loadRuntime(
  runtimePath = process.env.RPA_EMBEDDED_BROWSER_MCP_RUNTIME || path.join(EVIDENCE_DIR, "runtime.json"),
) {
  let raw;
  try {
    raw = await readFile(runtimePath, "utf8");
  } catch {
    const err = new Error(
      "Bridge runtime not found. Set RPA_EMBEDDED_BROWSER_MCP_RUNTIME or start the QA bridge first.",
    );
    err.code = "RUNTIME_MISSING";
    throw err;
  }
  let runtime;
  try {
    runtime = JSON.parse(raw);
  } catch {
    const err = new Error("Bridge runtime.json is invalid JSON.");
    err.code = "RUNTIME_INVALID";
    throw err;
  }
  if (!runtime?.ok || !runtime.qaCallUrl || !runtime.token) {
    const err = new Error("Bridge runtime is not ready (missing qaCallUrl).");
    err.code = "RUNTIME_NOT_READY";
    throw err;
  }
  return {
    app: runtime.app || null,
    instanceId: runtime.instanceId || null,
    mcpUrl: runtime.mcpUrl,
    healthUrl: runtime.healthUrl,
    qaCallUrl: runtime.qaCallUrl,
    sessionId: runtime.sessionId,
    expiresAt: runtime.expiresAt,
    tokenFingerprint: runtime.tokenFingerprint,
    token: runtime.token,
    runtimePath,
  };
}

export function publicRuntimeView(runtime) {
  return {
    app: runtime.app || null,
    instanceId: runtime.instanceId || null,
    mcpUrl: runtime.mcpUrl,
    healthUrl: runtime.healthUrl,
    qaCallUrl: runtime.qaCallUrl,
    sessionId: runtime.sessionId,
    expiresAt: runtime.expiresAt,
    tokenFingerprint: runtime.tokenFingerprint,
  };
}

export async function qaCall(runtime, tool, args = {}) {
  const res = await fetch(runtime.qaCallUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${runtime.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ tool, arguments: args }),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => ({ ok: false, error: { code: "BAD_JSON", message: "Non-JSON response" } }));
  if (!res.ok || body.ok === false) {
    const code = body?.error?.code || `HTTP_${res.status}`;
    const message = body?.error?.message || `Tool ${tool} failed`;
    const err = new Error(message);
    err.code = code;
    err.details = redact(body);
    throw err;
  }
  return body.data;
}

export async function healthCheck(runtime) {
  const res = await fetch(runtime.healthUrl, {
    headers: { Authorization: `Bearer ${runtime.token}` },
    signal: AbortSignal.timeout(5000),
  });
  const body = await res.json();
  if (!res.ok || body.ok !== true) {
    const err = new Error(body?.error?.message || "Health check failed");
    err.code = body?.error?.code || `HTTP_${res.status}`;
    throw err;
  }
  return {
    ok: true,
    bridge: body.bridge,
    sessionId: body.sessionId,
    expiresAt: body.expiresAt,
    tokenFingerprint: body.tokenFingerprint,
  };
}

export async function writeScreenshotPng(shot, outPath) {
  if (!shot?.pngBase64) {
    const err = new Error("Screenshot payload missing pngBase64");
    err.code = "SCREENSHOT_EMPTY";
    throw err;
  }
  await mkdir(path.dirname(outPath), { recursive: true });
  const buf = Buffer.from(shot.pngBase64, "base64");
  await writeFile(outPath, buf);
  return {
    path: outPath,
    bytes: buf.length,
    width: shot.width,
    height: shot.height,
    target: shot.target,
    url: shot.url,
    backend: shot.backend,
    id: shot.id,
    timestamp: shot.timestamp,
  };
}

export function toolFromCommand(command) {
  const map = {
    list: "browser_list",
    get_state: "browser_get_state",
    screenshot: "browser_screenshot",
    click: "browser_click",
    type: "browser_type",
    scroll: "browser_scroll",
    press_key: "browser_press_key",
    wait: "browser_wait",
    fixture_probe: "fixture_probe",
    list_tabs: "browser_list_tabs",
    select_tab: "browser_select_tab",
  };
  return map[command] || null;
}

function redact(value) {
  if (!value || typeof value !== "object") return value;
  const clone = Array.isArray(value) ? [...value] : { ...value };
  for (const key of Object.keys(clone)) {
    if (/token|authorization|bearer|cookie|password|secret|pngBase64/i.test(key)) {
      clone[key] = "[redacted]";
    } else if (clone[key] && typeof clone[key] === "object") {
      clone[key] = redact(clone[key]);
    }
  }
  return clone;
}
