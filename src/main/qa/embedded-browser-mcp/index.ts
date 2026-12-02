import { mkdir, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import type { BrowserCore } from "../../browser-core.js";
import { createQaBridgeSecurity, newBridgeToken } from "./security.js";
import {
  CreatorEmbeddedBrowserMcpHost,
  type CreatorQaTabApi,
} from "./host.js";
import { listenCreatorQaBridge, type QaBridgeListener } from "./server.js";

export type CreatorQaBridgeHandle = {
  host: CreatorEmbeddedBrowserMcpHost;
  listener: QaBridgeListener;
  runtimePath: string;
  discoveryPath: string;
  stop: () => Promise<void>;
};

/** Shared discovery root for unified CLI (Creator + Client). */
export function qaBridgeDiscoveryDir() {
  return (
    process.env.RPA_EMBEDDED_BROWSER_MCP_DISCOVERY_DIR ||
    path.join(homedir(), "AppData", "Local", "RpaQaBrowserMcp", "bridges")
  );
}

export async function startCreatorEmbeddedBrowserMcp(options: {
  browser: BrowserCore;
  getPartition: () => string;
  getSessionLabel: () => string;
  tabApi: CreatorQaTabApi;
  runtimeDir: string;
}): Promise<CreatorQaBridgeHandle | null> {
  if (process.env.RPA_EMBEDDED_BROWSER_MCP !== "1") {
    return null;
  }

  const port = Number(process.env.RPA_EMBEDDED_BROWSER_MCP_PORT || 18081);
  const ttlMs = Number(process.env.RPA_EMBEDDED_BROWSER_MCP_TTL_MS || 30 * 60 * 1000);
  const token = process.env.RPA_EMBEDDED_BROWSER_MCP_TOKEN || newBridgeToken();
  const allowlist = String(
    process.env.RPA_EMBEDDED_BROWSER_MCP_ALLOWLIST || "http://127.0.0.1,http://localhost",
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  await mkdir(options.runtimeDir, { recursive: true });
  const auditPath = path.join(options.runtimeDir, "audit.ndjson");
  const runtimePath = path.join(options.runtimeDir, "runtime.json");
  const security = createQaBridgeSecurity({
    enabled: true,
    token,
    allowlist,
    auditPath,
    ttlMs,
  });

  const host = new CreatorEmbeddedBrowserMcpHost(
    options.browser,
    security,
    options.getPartition,
    options.getSessionLabel,
    options.tabApi,
  );
  const listener = await listenCreatorQaBridge({ host, security, port });

  const runtime = {
    ok: true,
    bridge: "creator-embedded-browser-mcp",
    app: "creator",
    instanceId: "creator-default",
    pid: process.pid,
    mcpUrl: listener.url,
    healthUrl: listener.healthUrl,
    qaCallUrl: listener.qaCallUrl,
    port: listener.port,
    sessionId: security.sessionId,
    expiresAt: new Date(security.expiresAt).toISOString(),
    tokenFingerprint: security.tokenFingerprint,
    token,
    allowlist,
    note: "QA-only Creator bridge. Loopback. Default OFF. Token never for evidence dumps.",
  };
  await writeFile(runtimePath, JSON.stringify(runtime, null, 2), "utf8");

  const discoveryDir = qaBridgeDiscoveryDir();
  await mkdir(discoveryDir, { recursive: true });
  const discoveryPath = path.join(discoveryDir, `creator-${process.pid}.json`);
  // Discovery file: no raw token
  await writeFile(
    discoveryPath,
    JSON.stringify(
      {
        ok: true,
        app: "creator",
        instanceId: "creator-default",
        pid: process.pid,
        port: listener.port,
        healthUrl: listener.healthUrl,
        qaCallUrl: listener.qaCallUrl,
        runtimePath,
        sessionId: security.sessionId,
        expiresAt: runtime.expiresAt,
        tokenFingerprint: security.tokenFingerprint,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf8",
  );

  await security.audit("bridge.start", {
    port: listener.port,
    runtimePath,
    discoveryPath,
  });

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try {
      await listener.close();
    } catch {
      /* ignore */
    }
    try {
      await unlink(runtimePath);
    } catch {
      /* ignore */
    }
    try {
      await unlink(discoveryPath);
    } catch {
      /* ignore */
    }
    await security.audit("bridge.stop", {});
  };

  return { host, listener, runtimePath, discoveryPath, stop };
}
