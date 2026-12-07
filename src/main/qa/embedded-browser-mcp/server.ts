import { createServer, type Server } from "node:http";
import type { CreatorEmbeddedBrowserMcpHost } from "./host.js";
import type { createCreatorAuthoring } from "./authoring.js";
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
  authoring?: ReturnType<typeof createCreatorAuthoring>;
}): Promise<QaBridgeListener> {
  const { host, security, port } = options;
  security.assertEnabled();

  const httpServer: Server = createServer(async (req, res) => {
    try {
      security.assertAuth(req.headers.authorization);
      if (req.url === "/mcp" && options.authoring) {
        security.assertFreshSession();
        if (req.headers.origin) { res.writeHead(403).end(); return; }
        if (req.method !== "POST") { res.writeHead(405,{Allow:"POST"}).end(); return; }
        let body: RpcRequest | undefined;
        try { body = await readJsonBody(req) as RpcRequest | undefined; }
        catch {
          await security.audit("authoring.parse_error");
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Invalid or oversized JSON"}}));
          return;
        }
        const reply = await authoringRpc(options.authoring, security, body);
        if (reply === undefined) { res.writeHead(202).end(); return; }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(reply));
        return;
      }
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
  let bytes=0;
  for await (const chunk of req) {
    const data=Buffer.from(chunk);
    bytes+=data.length;
    if (bytes>256*1024) throw Error("REQUEST_TOO_LARGE");
    chunks.push(data);
  }
  if (!chunks.length) return undefined;
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return undefined;
  return JSON.parse(raw) as { tool?: string; arguments?: Record<string, unknown> };
}

type RpcRequest = { jsonrpc?:string; id?:string|number|null; method?:string; params?:Record<string,unknown> };
async function authoringRpc(
  authoring:ReturnType<typeof createCreatorAuthoring>,
  security:QaBridgeSecurity,
  request:RpcRequest|undefined,
) {
  const reply={jsonrpc:"2.0",id:request?.id??null};
  if (request?.jsonrpc!=="2.0" || typeof request.method!=="string")
    return {...reply,error:{code:-32600,message:"Invalid request"}};
  if (request.id===undefined) return undefined;
  const params=request.params??{};
  try {
    switch(request.method) {
      case "initialize":
        return {...reply,result:{protocolVersion:"2025-03-26",serverInfo:{name:"creator-authoring",version:"1.0.0"},capabilities:{tools:{},resources:{}}}};
      case "ping": return {...reply,result:{}};
      case "tools/list": return {...reply,result:{tools:authoring.tools}};
      case "resources/list": return {...reply,result:{resources:authoring.resources}};
      case "resources/templates/list": return {...reply,result:{resourceTemplates:[]}};
      case "resources/read": return {...reply,result:{contents:[authoring.readResource(params.uri)]}};
      case "tools/call": {
        const name=String(params.name??"");
        if (!authoring.tools.some(t=>t.name===name)) return {...reply,error:{code:-32602,message:"Unknown tool"}};
        let result;
        try {
          result=await authoring.call(name,(params.arguments??{}) as Record<string,unknown>);
        } catch(error) {
          await security.audit("authoring.call",{tool:name,ok:false});
          return {...reply,result:{isError:true,content:[{type:"text",text:String((error as Error).message)}]}};
        }
        await security.audit("authoring.call",{tool:name,ok:true});
        return {...reply,result:{content:[{type:"text",text:JSON.stringify(result)}]}};
      }
      default: return {...reply,error:{code:-32601,message:"Method not found"}};
    }
  } catch {
    return {...reply,error:{code:-32602,message:"Invalid request parameters"}};
  }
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
      return await host.screenshot(browserId, generation, args.includeShellCompare === true, args.includeImage === true);
    case "browser_observe":
      return await host.observe(browserId, generation);
    case "browser_find":
      return await host.find(browserId, args, args.snapshotRevision != null ? String(args.snapshotRevision) : undefined, generation);
    case "browser_observe_diff":
      return await host.observeDiff(browserId, args.sinceRevision != null ? String(args.sinceRevision) : undefined, generation);
    case "browser_wait_state":
      return await host.waitState(browserId, args, generation);
    case "browser_evidence_image":
      return await host.evidenceImage(browserId, {
        includeImage: args.includeImage === true,
        forceImage: args.forceImage === true,
        roi: args.roi && typeof args.roi === "object" ? args.roi as { x: number; y: number; width: number; height: number } : undefined,
        maxWidth: args.maxWidth != null ? Number(args.maxWidth) : undefined,
      }, generation);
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
