import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendFileSync, mkdirSync } from "node:fs";
import { writeFile as writeFileAsync, mkdir as mkdirAsync } from "node:fs/promises";
import { app } from "electron";
import { createSecurityContext } from "./security.mjs";
import { EmbeddedBrowserHost } from "./host.mjs";
import { listenLoopbackMcp } from "./mcp-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const evidenceDir = path.join(root, "evidence");
const bootLog = path.join(evidenceDir, "boot.log");
app.setPath("userData", path.join(root, ".local", "userData"));

function boot(msg) {
  try {
    mkdirSync(evidenceDir, { recursive: true });
    appendFileSync(bootLog, `${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* ignore */
  }
  console.log(msg);
}

const enabled = process.env.RPA_EMBEDDED_BROWSER_MCP === "1";
const port = Number(process.env.RPA_EMBEDDED_BROWSER_MCP_PORT || 17981);
const ttlMs = Number(process.env.RPA_EMBEDDED_BROWSER_MCP_TTL_MS || 30 * 60 * 1000);
const token =
  process.env.RPA_EMBEDDED_BROWSER_MCP_TOKEN ||
  (enabled ? randomBytes(32).toString("base64url") : "");
const allowlist = String(process.env.RPA_EMBEDDED_BROWSER_MCP_ALLOWLIST || "http://127.0.0.1")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

boot(`boot enabled=${enabled} port=${port}`);

async function main() {
  await mkdirAsync(evidenceDir, { recursive: true });
  if (!enabled) {
    boot("BRIDGE_OFF");
    await writeFileAsync(
      path.join(evidenceDir, "runtime.json"),
      JSON.stringify({ ok: false, error: { code: "BRIDGE_OFF" } }, null, 2),
    );
    app.exit(2);
    return;
  }

  const security = createSecurityContext({
    enabled: true,
    token,
    allowlist,
    ttlMs,
    auditPath: path.join(evidenceDir, "audit.ndjson"),
  });

  const host = new EmbeddedBrowserHost({
    security,
    fixturePath: path.join(root, "fixture", "index.html"),
  });
  host.onProgress = (step) => boot(`host.${step}`);
  boot("host.start begin");
  await host.start();
  boot("host.start done");

  const listener = await listenLoopbackMcp({ host, security, port });
  boot(`mcp listening ${listener.url}`);
  const runtime = {
    ok: true,
    bridge: "embedded-browser-mcp-poc",
    mcpUrl: listener.url,
    healthUrl: listener.healthUrl,
    qaCallUrl: listener.qaCallUrl,
    sessionId: security.sessionId,
    expiresAt: new Date(security.expiresAt).toISOString(),
    tokenFingerprint: security.tokenFingerprint,
    // Token printed once for local QA operators; never commit this file.
    token,
    allowlist,
    note: "Loopback only. Default OFF. Not wired into Creator/Client production runtime.",
  };
  await writeFileAsync(path.join(evidenceDir, "runtime.json"), JSON.stringify(runtime, null, 2));
  boot("runtime.json written");
  console.log(JSON.stringify({ ...runtime, token: "[see evidence/runtime.json]" }));

  let closing = false;
  const shutdown = async (reason) => {
    if (closing) return;
    closing = true;
    boot(`shutdown reason=${reason}`);
    try {
      await listener.close();
    } catch {
      /* ignore */
    }
    try {
      await host.stop();
    } catch {
      /* ignore */
    }
    app.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  // Keep process alive on Windows even if the shell window is hidden/closed by harness.
  app.on("window-all-closed", (e) => {
    boot("window-all-closed ignored (POC keeps MCP alive until signal)");
  });
}

main().catch(async (error) => {
  boot(`FATAL ${error?.stack || error}`);
  try {
    await writeFileAsync(
      path.join(evidenceDir, "runtime.json"),
      JSON.stringify({ ok: false, error: String(error?.stack || error) }, null, 2),
    );
  } catch {
    /* ignore */
  }
  console.error(error);
  app.exit(1);
});
