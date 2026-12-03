import { createServer, type Server } from "node:http";
import type { CreatorEmbeddedBrowserMcpHost } from "./host.js";
import type { QaBridgeSecurity } from "./security.js";

export type QaBridgeListener = {
  url: string;
  healthUrl: string;
  qaCallUrl: string;
  port: number;
  close: () => Promise<void>;
};

export async function listenCreatorQaBridge(options: {
  host: CreatorEmbeddedBrowserMcpHost;
  security: QaBridgeSecurity;
  port: number;
}): Promise<QaBridgeListener> {
  const { host, security, port } = options;
  security.assertEnabled();

  const httpServer: Server = createServer(async (req, res) => {
    try {
      security.assertAuth(req.headers.authorization);
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            bridge: "creator-embedded-browser-mcp",
            app: "creator",
            sessionId: security.sessionId,
            expiresAt: new Date(security.expiresAt).toISOString(),
            tokenFingerprint: security.tokenFingerprint,
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/qa/call") {
        const body = await readJsonBody(req);
        security.assertFreshSession();
        const result = await dispatchQaCall(host, body || {});
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, data: result }));
        return;
      }
      res.writeHead(404).end("not found");
    } catch (error) {
      const code = (error as { code?: string })?.code || "INTERNAL";
      const status =
        code === "UNAUTHORIZED" || code === "AUTH_MISCONFIGURED"
          ? 401
          : code === "BRIDGE_OFF" ||
              code === "SESSION_EXPIRED" ||
              code === "URL_DENIED" ||
              code === "STALE_BROWSER" ||
              code === "KEY_DENIED" ||
              code === "INPUT_LOCKED" ||
              code === "UNKNOWN_TAB" ||
              code === "TOOL_DENIED"
            ? 403
            : 500;
      if (!res.headersSent) {
        res.writeHead(status, { "content-type": "application/json" });
      }
      res.end(
        JSON.stringify({
          ok: false,
          error: {
            code,
            message: String((error as Error)?.message || error),
          },
        }),
      );
      await security.audit("mcp.error", {
        code,
        message: String((error as Error)?.message || error),
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, "127.0.0.1", () => {
      httpServer.removeListener("error", reject);
      resolve();
    });
  });
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    healthUrl: `http://127.0.0.1:${port}/health`,
    qaCallUrl: `http://127.0.0.1:${port}/qa/call`,
    port,
    close: async () => {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections();
      });
    },
  };
}

async function readJsonBody(req: import("node:http").IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (!chunks.length) return undefined;
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return undefined;
  return JSON.parse(raw) as { tool?: string; arguments?: Record<string, unknown> };
}

async function dispatchQaCall(
  host: CreatorEmbeddedBrowserMcpHost,
  body: { tool?: string; arguments?: Record<string, unknown> },
) {
  const tool = String(body.tool || "");
  const args = body.arguments || {};
  const browserId = String(args.browserId || "creator-embedded");
  const generation = args.generation != null ? Number(args.generation) : undefined;
  switch (tool) {
    case "browser_list":
      return host.listBrowsers();
    case "browser_get_state":
      return host.getState(browserId, generation);
    case "browser_screenshot":
      return await host.screenshot(browserId, generation, args.includeShellCompare === true);
    case "browser_click":
      return await host.click(
        browserId,
        Number(args.x),
        Number(args.y),
        Number(args.imageWidth),
        Number(args.imageHeight),
        generation,
      );
    case "browser_type":
      return await host.type(browserId, String(args.text || ""), generation);
    case "browser_scroll":
      return await host.scroll(
        browserId,
        Number(args.deltaY),
        { x: args.x != null ? Number(args.x) : undefined, y: args.y != null ? Number(args.y) : undefined },
        generation,
      );
    case "browser_press_key":
      return await host.pressKey(
        browserId,
        String(args.key || ""),
        Array.isArray(args.modifiers) ? (args.modifiers as string[]) : [],
        generation,
      );
    case "browser_wait":
      return await host.wait(browserId, args.ms != null ? Number(args.ms) : 250, generation);
    case "fixture_probe":
      return await host.fixtureProbe(browserId, generation);
    case "browser_list_tabs":
    case "list_tabs":
      return host.listTabs();
    case "browser_select_tab":
    case "select_tab":
    case "browser_switch_tab":
      return await host.selectTab(String(args.tabId || args.id || ""), generation);
    case "qa_ensure_fixture_tab":
      return await host.ensureFixtureTab(String(args.name || ""), String(args.url || ""));
    default:
      throw Object.assign(new Error(`Unknown tool: ${tool}`), { code: "UNKNOWN_TOOL" });
  }
}
