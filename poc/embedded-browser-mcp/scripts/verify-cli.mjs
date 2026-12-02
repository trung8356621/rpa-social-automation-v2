/**
 * Local CLI verification — starts bridge, exercises CLI, writes redacted evidence.
 * Never persists Bearer tokens.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { CLI_EVIDENCE_DIR, EVIDENCE_DIR, POC_ROOT } from "../src/cli-client.mjs";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(POC_ROOT, "bin", "rpa-browser-mcp.mjs");

async function main() {
  await mkdir(CLI_EVIDENCE_DIR, { recursive: true });
  await rm(path.join(EVIDENCE_DIR, "runtime.json"), { force: true });

  const token = randomBytes(32).toString("base64url");
  const port = Number(process.env.RPA_EMBEDDED_BROWSER_MCP_PORT || 17992);
  const electronPath = require("electron");
  const child = spawn(electronPath, [path.join(POC_ROOT, "src", "electron-main.mjs")], {
    cwd: POC_ROOT,
    env: {
      ...process.env,
      RPA_EMBEDDED_BROWSER_MCP: "1",
      RPA_EMBEDDED_BROWSER_MCP_TOKEN: token,
      RPA_EMBEDDED_BROWSER_MCP_PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let boot = "";
  child.stdout.on("data", (c) => (boot += c.toString("utf8")));
  child.stderr.on("data", (c) => (boot += c.toString("utf8")));

  const report = {
    startedAt: new Date().toISOString(),
    checks: {},
    verdict: "NOT_TESTED",
  };

  try {
    await waitForRuntime(30000);
    const health = await runCli(["health"]);
    report.checks.health = health.ok === true;
    assertNoSecret(JSON.stringify(health));

    const listed = await runCli(["list"]);
    report.checks.list = listed.ok === true && Array.isArray(listed.data?.browsers);

    const state = await runCli(["get_state"]);
    report.checks.get_state = state.ok === true && typeof state.data?.partition === "string";

    const shotOut = path.join(CLI_EVIDENCE_DIR, "verify-screenshot.png");
    const shot = await runCli([
      "screenshot",
      "--out",
      shotOut,
      "--include-shell-compare",
    ]);
    report.checks.screenshot = shot.ok === true && shot.data?.screenshot?.path === shotOut;
    const png = await readFile(shotOut);
    report.checks.screenshotFile = png.length > 1000;

    const probe = await runCli(["fixture_probe"]);
    const clickX = probe.data?.nameRect?.x ?? 240;
    const clickY = probe.data?.nameRect?.y ?? 220;
    const width = shot.data?.screenshot?.width || 1024;
    const height = shot.data?.screenshot?.height || 560;

    const clicked = await runCli([
      "click",
      "--x",
      String(clickX),
      "--y",
      String(clickY),
      "--image-width",
      String(width),
      "--image-height",
      String(height),
    ]);
    report.checks.click = clicked.ok === true;

    const typed = await runCli(["type", "--text", "cli-qa"]);
    report.checks.type = typed.ok === true;

    const scrolled = await runCli(["scroll", "--delta-y", "-400"]);
    report.checks.scroll = scrolled.ok === true;

    const waited = await runCli(["wait", "--ms", "300"]);
    report.checks.wait = waited.ok === true;

    const after = await runCli(["fixture_probe"]);
    report.checks.actionsApplied =
      String(after.data?.nameValue || "").includes("cli-qa") &&
      Number(after.data?.scrollY || 0) > 0;

    report.checks.noTokenLeak = true;
    for (const sample of [health, listed, state, shot, clicked, typed, scrolled, waited, after]) {
      assertNoSecret(JSON.stringify(sample));
    }

    const required = Object.values(report.checks);
    report.verdict = required.every(Boolean) ? "PASS" : "PARTIAL";
    report.samples = {
      health: health.data?.health,
      listCount: listed.data?.browsers?.length ?? 0,
      screenshot: shot.data?.screenshot,
      after: after.data,
    };
    report.bootLogTail = boot.slice(-1500);
  } catch (error) {
    report.verdict = "BLOCKED";
    report.error = { code: error.code || "INTERNAL", message: String(error.message || error) };
    report.bootLogTail = boot.slice(-4000);
  } finally {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    await sleep(500);
    const out = path.join(CLI_EVIDENCE_DIR, "verify-cli-report.json");
    await writeFile(out, JSON.stringify(report, null, 2));
    // Master Workspace copy (redacted).
    const masterEvidence = path.join(
      "D:\\RPA-Master-Workspace",
      "evidence",
      "browser-mcp-cli",
    );
    await mkdir(masterEvidence, { recursive: true });
    await writeFile(
      path.join(masterEvidence, "verify-cli-report.json"),
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify({ verdict: report.verdict, checks: report.checks, evidence: out }, null, 2));
    process.exit(report.verdict === "PASS" ? 0 : 1);
  }
}

async function waitForRuntime(timeoutMs) {
  const file = path.join(EVIDENCE_DIR, "runtime.json");
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const raw = await readFile(file, "utf8");
      const json = JSON.parse(raw);
      if (json.ok && json.qaCallUrl && json.token) return json;
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  const err = new Error("runtime.json not ready for CLI verify");
  err.code = "RUNTIME_TIMEOUT";
  throw err;
}

async function runCli(args) {
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd: POC_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c) => (stderr += c.toString("utf8")));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
  assertNoSecret(result.stdout + result.stderr);
  let json;
  try {
    json = JSON.parse(result.stdout.trim().split(/\r?\n/).filter(Boolean).pop());
  } catch {
    const err = new Error(`CLI did not return JSON: ${result.stdout || result.stderr}`);
    err.code = "CLI_BAD_OUTPUT";
    throw err;
  }
  if (result.code !== 0 && json.ok !== false) {
    json.ok = false;
    json.error = json.error || { code: "CLI_EXIT", message: `exit ${result.code}` };
  }
  return json;
}

function assertNoSecret(text) {
  if (/Bearer\s+[A-Za-z0-9._\-]+/i.test(text)) {
    const err = new Error("Secret leak: Bearer token appeared in CLI output");
    err.code = "TOKEN_LEAK";
    throw err;
  }
  // runtime.json token is base64url ~43 chars; reject obvious "token":"<long>" dumps
  if (/"token"\s*:\s*"[A-Za-z0-9_\-]{20,}"/.test(text)) {
    const err = new Error("Secret leak: token field in CLI output");
    err.code = "TOKEN_LEAK";
    throw err;
  }
}

main();
