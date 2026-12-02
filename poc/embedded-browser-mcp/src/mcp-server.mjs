import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/**
 * Loopback Streamable HTTP MCP for the embedded browser host.
 * No remote debugging port. No cookie/credential tools. No arbitrary eval tool.
 */
export function createBridgeMcpServer(host) {
  const server = new McpServer({
    name: "rpa-embedded-browser-mcp-poc",
    version: "0.1.0",
  });

  const browserId = z.string().default("embedded-0");

  server.registerTool(
    "browser_list",
    {
      description: "List QA-allowlisted embedded browsers (WebContentsView), not Electron shell.",
      inputSchema: {},
    },
    async () => jsonResult({ browsers: host.listBrowsers() }),
  );

  server.registerTool(
    "browser_get_state",
    {
      description: "Read URL/title/bounds/focus for one embedded browser.",
      inputSchema: { browserId },
    },
    async (args) => jsonResult(host.getState(args.browserId || "embedded-0")),
  );

  server.registerTool(
    "browser_screenshot",
    {
      description:
        "Capture PNG of the embedded WebContentsView only. Optional shellCompare proves shell chrome is excluded from primary image.",
      inputSchema: {
        browserId,
        includeShellCompare: z.boolean().optional(),
      },
    },
    async (args) => {
      const shot = await host.screenshot(args.browserId || "embedded-0", {
        includeShellCompare: args.includeShellCompare === true,
      });
      return {
        content: [
          {
            type: "image",
            data: shot.pngBase64,
            mimeType: "image/png",
          },
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              data: {
                id: shot.id,
                browserId: shot.browserId,
                target: shot.target,
                width: shot.width,
                height: shot.height,
                url: shot.url,
                bytes: shot.bytes,
                backend: shot.backend,
                timestamp: shot.timestamp,
                shellCompareBytes: shot.shellCompare?.bytes ?? null,
              },
            }),
          },
        ],
      };
    },
  );

  server.registerTool(
    "browser_click",
    {
      description: "Click inside embedded viewport using screenshot coordinates.",
      inputSchema: {
        browserId,
        x: z.number(),
        y: z.number(),
        imageWidth: z.number().positive(),
        imageHeight: z.number().positive(),
      },
    },
    async (args) =>
      jsonResult(
        await host.click(
          args.browserId || "embedded-0",
          args.x,
          args.y,
          args.imageWidth,
          args.imageHeight,
        ),
      ),
  );

  server.registerTool(
    "browser_type",
    {
      description: "Type into the currently focused control in the embedded browser.",
      inputSchema: {
        browserId,
        text: z.string().min(1).max(2000),
      },
    },
    async (args) => jsonResult(await host.type(args.browserId || "embedded-0", args.text)),
  );

  server.registerTool(
    "browser_scroll",
    {
      description: "Mouse-wheel scroll inside the embedded WebContentsView.",
      inputSchema: {
        browserId,
        deltaY: z.number(),
        x: z.number().optional(),
        y: z.number().optional(),
      },
    },
    async (args) =>
      jsonResult(
        await host.scroll(args.browserId || "embedded-0", args.deltaY, {
          x: args.x,
          y: args.y,
        }),
      ),
  );

  server.registerTool(
    "browser_press_key",
    {
      description: "Press an allowlisted key in the embedded browser.",
      inputSchema: {
        browserId,
        key: z.string(),
        modifiers: z.array(z.enum(["shift", "control", "alt"])).optional(),
      },
    },
    async (args) =>
      jsonResult(
        await host.pressKey(args.browserId || "embedded-0", args.key, args.modifiers || []),
      ),
  );

  server.registerTool(
    "browser_wait",
    {
      description: "Wait up to 5s then return embedded browser state.",
      inputSchema: {
        browserId,
        ms: z.number().int().min(0).max(5000).optional(),
      },
    },
    async (args) => jsonResult(await host.wait(args.browserId || "embedded-0", args.ms ?? 250)),
  );

  return server;
}

function jsonResult(data) {
  const body = { ok: true, data };
  return {
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return undefined;
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return undefined;
  return JSON.parse(raw);
}

export async function listenLoopbackMcp({ host, security, port }) {
  security.assertEnabled();
  const sessions = new Map();

  const httpServer = createServer(async (req, res) => {
    try {
      security.assertAuth(req.headers.authorization);

      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            bridge: "embedded-browser-mcp-poc",
            sessionId: security.sessionId,
            expiresAt: new Date(security.expiresAt).toISOString(),
            tokenFingerprint: security.tokenFingerprint,
          }),
        );
        return;
      }

      // Local harness control plane (same auth). Used when Streamable HTTP client wiring is awkward.
      if (req.method === "POST" && req.url === "/qa/call") {
        const body = await readJsonBody(req);
        const result = await dispatchQaCall(host, body || {});
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, data: result }));
        return;
      }

      if (req.url !== "/mcp") {
        res.writeHead(404).end("not found");
        return;
      }

      const sessionIdHeader = req.headers["mcp-session-id"];
      const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const existing = sessionId ? sessions.get(sessionId) : undefined;
        if (existing) {
          existing.lastActive = Date.now();
          await existing.transport.handleRequest(req, res, body);
          return;
        }
        if (!sessionId && isInitializeRequest(body)) {
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (sid) => {
              sessions.set(sid, { transport, lastActive: Date.now() });
            },
          });
          transport.onclose = () => {
            const sid = transport.sessionId;
            if (sid) sessions.delete(sid);
          };
          const mcp = createBridgeMcpServer(host);
          await mcp.connect(transport);
          await transport.handleRequest(req, res, body);
          return;
        }
        if (sessionId) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null }));
          return;
        }
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32000, message: "Bad Request: No valid session ID provided" },
            id: null,
          }),
        );
        return;
      }

      if ((req.method === "GET" || req.method === "DELETE") && sessionId && sessions.has(sessionId)) {
        const existing = sessions.get(sessionId);
        existing.lastActive = Date.now();
        await existing.transport.handleRequest(req, res);
        return;
      }

      res.writeHead(405).end("method not allowed");
    } catch (error) {
      const code = error?.code || "INTERNAL";
      const status =
        code === "UNAUTHORIZED" || code === "AUTH_MISCONFIGURED"
          ? 401
          : code === "BRIDGE_OFF" || code === "SESSION_EXPIRED" || code === "URL_DENIED"
            ? 403
            : 500;
      if (!res.headersSent) {
        res.writeHead(status, { "content-type": "application/json" });
      }
      res.end(JSON.stringify({ ok: false, error: { code, message: String(error.message || error) } }));
      await security.audit("mcp.error", { code, message: String(error.message || error) });
    }
  });

  await new Promise((resolve, reject) => {
    httpServer.listen(port, "127.0.0.1", (err) => (err ? reject(err) : resolve()));
  });
  await security.audit("mcp.listen", { host: "127.0.0.1", port, path: "/mcp" });
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    healthUrl: `http://127.0.0.1:${port}/health`,
    qaCallUrl: `http://127.0.0.1:${port}/qa/call`,
    close: async () => {
      for (const session of sessions.values()) {
        try {
          await session.transport.close();
        } catch {
          /* ignore */
        }
      }
      sessions.clear();
      await new Promise((resolve) => httpServer.close(() => resolve()));
    },
  };
}

async function dispatchQaCall(host, body) {
  const tool = String(body.tool || "");
  const args = body.arguments || {};
  switch (tool) {
    case "browser_list":
      return { browsers: host.listBrowsers() };
    case "browser_get_state":
      return host.getState(args.browserId || "embedded-0");
    case "browser_screenshot":
      return await host.screenshot(args.browserId || "embedded-0", {
        includeShellCompare: args.includeShellCompare === true,
      });
    case "browser_click":
      return await host.click(
        args.browserId || "embedded-0",
        args.x,
        args.y,
        args.imageWidth,
        args.imageHeight,
      );
    case "browser_type":
      return await host.type(args.browserId || "embedded-0", args.text);
    case "browser_scroll":
      return await host.scroll(args.browserId || "embedded-0", args.deltaY, {
        x: args.x,
        y: args.y,
      });
    case "browser_press_key":
      return await host.pressKey(args.browserId || "embedded-0", args.key, args.modifiers || []);
    case "browser_wait":
      return await host.wait(args.browserId || "embedded-0", args.ms ?? 250);
    case "fixture_probe":
      return await host.fixtureProbe(args.browserId || "embedded-0");
    default:
      throw Object.assign(new Error(`Unknown tool: ${tool}`), { code: "UNKNOWN_TOOL" });
  }
}
