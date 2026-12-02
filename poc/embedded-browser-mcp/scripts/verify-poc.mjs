/**
 * Connectivity verification against the running loopback bridge.
 * Proves: embedded screenshot ≠ shell, click/type/scroll on fixture, session retained.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const evidenceDir = path.join(root, "evidence");
const require = createRequire(import.meta.url);

async function main() {
  await mkdir(evidenceDir, { recursive: true });
  try {
    await writeFile(path.join(evidenceDir, "runtime.json"), "");
  } catch {
    /* ignore */
  }

  const token = process.env.RPA_EMBEDDED_BROWSER_MCP_TOKEN || randomBytes(32).toString("base64url");
  const port = Number(process.env.RPA_EMBEDDED_BROWSER_MCP_PORT || 17991);
  const env = {
    ...process.env,
    RPA_EMBEDDED_BROWSER_MCP: "1",
    RPA_EMBEDDED_BROWSER_MCP_TOKEN: token,
    RPA_EMBEDDED_BROWSER_MCP_PORT: String(port),
  };

  const electronPath = require("electron");
  const child = spawn(electronPath, [path.join(root, "src", "electron-main.mjs")], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let bootLog = "";
  child.stdout.on("data", (chunk) => {
    bootLog += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk) => {
    bootLog += chunk.toString("utf8");
  });

  const report = {
    startedAt: new Date().toISOString(),
    checks: {},
    verdict: "NOT_TESTED",
  };

  try {
    const runtime = await waitForRuntime(evidenceDir, 30000);
    report.runtime = {
      mcpUrl: runtime.mcpUrl,
      healthUrl: runtime.healthUrl,
      qaCallUrl: runtime.qaCallUrl,
      sessionId: runtime.sessionId,
      tokenFingerprint: runtime.tokenFingerprint,
    };

    const health = await fetchJson(runtime.healthUrl, token);
    report.checks.health = health.ok === true;

    const qa = await runQaSequence(runtime.qaCallUrl || `http://127.0.0.1:${port}/qa/call`, token);
    report.checks.screenshotEmbedded = qa.screenshotEmbedded;
    report.checks.shellDiffers = qa.shellDiffers;
    report.checks.markerVisible = qa.markerVisible;
    report.checks.clickTypeScroll = qa.clickTypeScroll;
    report.checks.sessionRetained = qa.sessionRetained;
    report.qa = qa.details;

    const mcp = await runMcpSequence(runtime.mcpUrl, token);
    report.checks.mcpToolsListed = mcp.toolsListed;
    report.checks.mcpScreenshot = mcp.screenshotOk;
    report.mcp = mcp.details;

    await writeFile(
      path.join(evidenceDir, "embedded-screenshot.b64.txt"),
      qa.details.embeddedB64.slice(0, 120) + "...(truncated)",
      "utf8",
    );
    // Keep verify-report.json free of full PNG payloads.
    if (qa.details?.embeddedB64) {
      qa.details.embeddedB64 = `${qa.details.embeddedB64.slice(0, 32)}...(redacted ${qa.details.embeddedB64.length} chars)`;
    }

    const required = [
      report.checks.health,
      report.checks.screenshotEmbedded,
      report.checks.shellDiffers,
      report.checks.markerVisible,
      report.checks.clickTypeScroll,
      report.checks.sessionRetained,
      report.checks.mcpToolsListed,
      report.checks.mcpScreenshot,
    ];
    report.verdict = required.every(Boolean) ? "PASS" : required.some(Boolean) ? "PARTIAL" : "BLOCKED";
    report.bootLogTail = bootLog.slice(-2000);
  } catch (error) {
    report.verdict = "BLOCKED";
    report.error = String(error?.stack || error);
    report.bootLogTail = bootLog.slice(-4000);
  } finally {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    await sleep(800);
    await writeFile(path.join(evidenceDir, "verify-report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ verdict: report.verdict, checks: report.checks }, null, 2));
    process.exit(report.verdict === "PASS" ? 0 : 1);
  }
}

async function waitForRuntime(dir, timeoutMs) {
  const file = path.join(dir, "runtime.json");
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const raw = await readFile(file, "utf8");
      if (!raw.trim()) {
        await sleep(200);
        continue;
      }
      const json = JSON.parse(raw);
      if (json.mcpUrl && json.token) return json;
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error("runtime.json not ready");
}

async function fetchJson(url, token) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  return res.json();
}

async function qaCall(url, token, tool, args = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ tool, arguments: args }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json();
  if (!res.ok || body.ok === false) {
    throw new Error(`${tool} failed: ${JSON.stringify(body)}`);
  }
  return body.data;
}

async function runQaSequence(qaUrl, token) {
  const listed = await qaCall(qaUrl, token, "browser_list");
  const shot = await qaCall(qaUrl, token, "browser_screenshot", { includeShellCompare: true });
  const probeAfterShot = await qaCall(qaUrl, token, "fixture_probe");
  const markerVisible =
    typeof shot.pngBase64 === "string" &&
    shot.pngBase64.length > 1000 &&
    shot.target === "embedded" &&
    probeAfterShot.markerText === "POC-MARK";

  // Click the Name field center from fixture probe (viewport DIP coords ≡ screenshot coords here).
  const clickX = probeAfterShot.nameRect?.x ?? 240;
  const clickY = probeAfterShot.nameRect?.y ?? 220;
  await qaCall(qaUrl, token, "browser_click", {
    x: clickX,
    y: clickY,
    imageWidth: shot.width,
    imageHeight: shot.height,
  });
  await qaCall(qaUrl, token, "browser_wait", { ms: 150 });
  await qaCall(qaUrl, token, "browser_type", { text: "qa-poc" });
  await qaCall(qaUrl, token, "browser_scroll", { deltaY: -500 });
  await qaCall(qaUrl, token, "browser_wait", { ms: 400 });
  const after = await qaCall(qaUrl, token, "fixture_probe");
  const state = await qaCall(qaUrl, token, "browser_get_state");

  const clickTypeScroll =
    String(after.nameValue || "").includes("qa-poc") && Number(after.scrollY || 0) > 0;
  const shellDiffers =
    typeof shot.shellCompare?.bytes === "number" &&
    shot.shellCompare.bytes > 0 &&
    shot.shellCompare.bytes !== shot.bytes &&
    typeof shot.shellCompare.pngBase64 === "string" &&
    shot.shellCompare.pngBase64 !== shot.pngBase64;
  const sessionRetained =
    state.partition === "persist:rpa-embedded-mcp-poc" &&
    String(state.url).startsWith("http://127.0.0.1:");

  return {
    screenshotEmbedded: shot.target === "embedded" && shot.bytes > 0,
    shellDiffers,
    markerVisible,
    clickTypeScroll,
    sessionRetained,
    details: {
      listed,
      after,
      state,
      shotMeta: {
        target: shot.target,
        bytes: shot.bytes,
        width: shot.width,
        height: shot.height,
        url: shot.url,
        backend: shot.backend,
        shellCompareBytes: shot.shellCompare?.bytes ?? null,
      },
      embeddedB64: shot.pngBase64,
    },
  };
}

async function runMcpSequence(mcpUrl, token) {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({ name: "rpa-embedded-mcp-verify", version: "0.1.0" });
  await client.connect(transport);
  try {
    const listed = await client.listTools();
    const names = (listed.tools || []).map((t) => t.name).sort();
    const expected = [
      "browser_click",
      "browser_get_state",
      "browser_list",
      "browser_press_key",
      "browser_screenshot",
      "browser_scroll",
      "browser_type",
      "browser_wait",
    ];
    const toolsListed = expected.every((n) => names.includes(n));
    const shot = await client.callTool({
      name: "browser_screenshot",
      arguments: { includeShellCompare: false },
    });
    const hasImage = (shot.content || []).some((c) => c.type === "image" && c.data);
    return {
      toolsListed,
      screenshotOk: hasImage && shot.isError !== true,
      details: { toolNames: names },
    };
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

main();
