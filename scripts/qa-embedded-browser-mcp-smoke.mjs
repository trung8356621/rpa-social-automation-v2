/**
 * Creator developer smoke for Embedded Browser MCP (Phase 3).
 * Starts Creator with QA bridge ON + isolated profile, exercises CLI, shuts down.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { homedir } from "node:os";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const evidenceDir = path.join("D:\\RPA-Master-Workspace", "evidence", "browser-mcp-creator");
const cliPath = path.join(root, "poc", "embedded-browser-mcp", "bin", "rpa-browser-mcp.mjs");
const discoveryDir = path.join(homedir(), "AppData", "Local", "RpaQaBrowserMcp", "bridges");

async function main() {
  await mkdir(evidenceDir, { recursive: true });
  await mkdir(path.join(root, "dist", "main"), { recursive: true });

  // Ensure main build
  const build = spawn("npm", ["run", "build"], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
    shell: true,
  });
  await new Promise((resolve, reject) => {
    build.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`build exit ${code}`))));
  });

  const token = randomBytes(32).toString("base64url");
  const port = 18081;
  // Clear stale discovery entries so we don't attach to a dead bridge.
  try {
    const files = await readdir(discoveryDir);
    for (const f of files) {
      if (f.startsWith("creator-")) {
        await writeFile(path.join(discoveryDir, f), "", "utf8").catch(() => undefined);
        const { unlink } = await import("node:fs/promises");
        await unlink(path.join(discoveryDir, f)).catch(() => undefined);
      }
    }
  } catch {
    /* ignore */
  }

  const electron = require("electron");
  const child = spawn(
    electron,
    [".", "--qa-isolated", "--qa-profile=browser-mcp-smoke"],
    {
      cwd: root,
      env: {
        ...process.env,
        RPA_EMBEDDED_BROWSER_MCP: "1",
        RPA_EMBEDDED_BROWSER_MCP_TOKEN: token,
        RPA_EMBEDDED_BROWSER_MCP_PORT: String(port),
        RPA_EMBEDDED_BROWSER_MCP_ALLOWLIST: "http://127.0.0.1,http://localhost",
        RPA_EMBEDDED_BROWSER_MCP_ALLOW_TAB_SETUP: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
    },
  );
  let boot = "";
  child.stdout.on("data", (c) => (boot += c.toString("utf8")));
  child.stderr.on("data", (c) => (boot += c.toString("utf8")));

  const report = { startedAt: new Date().toISOString(), checks: {}, verdict: "NOT_TESTED" };
  try {
    const runtimePath = await waitForCreatorRuntime(90000, token, port, () => ({
      exitCode: child.exitCode,
      boot,
    }));
    process.env.RPA_EMBEDDED_BROWSER_MCP_RUNTIME = runtimePath;

    const health = await runCli(["health"]);
    report.checks.health = health.ok === true;
    assertNoSecret(JSON.stringify(health));

    const unauth = await fetch(`http://127.0.0.1:${port}/health`);
    report.checks.authRejection = unauth.status === 401;

    // Wait until Creator fixture navigation lands on loopback.
    let state = null;
    for (let i = 0; i < 40; i++) {
      state = await runCli(["get_state"]);
      if (state.ok && String(state.data?.url || "").includes("127.0.0.1")) break;
      await sleep(500);
    }
    report.checks.get_state = state?.ok === true && String(state.data?.url || "").includes("127.0.0.1");
    const partitionBefore = state?.data?.partition;

    const listed = await runCli(["list"]);
    report.checks.list = listed.ok === true && listed.data?.browsers?.[0]?.id === "creator-embedded";

    const shotPath = path.join(evidenceDir, "creator-shot.png");
    const shot = await runCli(["screenshot", "--out", shotPath]);
    report.checks.screenshot = shot.ok === true && shot.data?.screenshot?.target === "embedded";
    report.shot = shot.ok ? shot.data?.screenshot : shot.error;

    const probe = await runCli(["fixture_probe"]);
    const rect = probe.data?.draftRect || probe.data?.nameRect;
    report.checks.probe = Boolean(rect);

    const imageWidth = shot.data?.screenshot?.width || 1024;
    const imageHeight = shot.data?.screenshot?.height || 560;
    if (rect) {
      const clicked = await runCli([
        "click",
        "--x",
        String(rect.x),
        "--y",
        String(rect.y),
        "--image-width",
        String(imageWidth),
        "--image-height",
        String(imageHeight),
      ]);
      report.checks.click = clicked.ok === true;
      let typed = { ok: false };
      try {
        typed = await runCli(["type", "--text", "creator-mcp-qa"]);
      } catch (error) {
        report.typeError = String(error.message || error);
      }
      report.checks.type = typed.ok === true;
      const scrolled = await runCli(["scroll", "--delta-y", "-400"]);
      report.checks.scroll = scrolled.ok === true;
      const keyed = await runCli(["press_key", "--key", "Tab"]);
      report.checks.press_key = keyed.ok === true;
      await runCli(["wait", "--ms", "300"]);
    }
    const after = await runCli(["fixture_probe"]);
    report.checks.actions =
      String(after.data?.draftValue || after.data?.nameValue || "").includes("creator-mcp-qa") ||
      Number(after.data?.scrollY || 0) > 0;

    const stateAfter = await runCli(["get_state"]);
    report.checks.partitionStable = stateAfter.data?.partition === partitionBefore;

    // Stale generation rejection
    const stale = await qaCallRaw(runtimePath, {
      tool: "browser_get_state",
      arguments: { browserId: "creator-embedded", generation: 999999 },
    });
    report.checks.staleRejection = stale.ok === false && stale.error?.code === "STALE_BROWSER";

    // --- Task A: real Browser Session tab switch via list_tabs / select_tab ---
    const fixtureUrl = String(state?.data?.url || "http://127.0.0.1:47841/");
    const tabA = await qaCallRaw(runtimePath, {
      tool: "qa_ensure_fixture_tab",
      arguments: { name: "MCP-Tab-A", url: fixtureUrl },
    });
    const tabB = await qaCallRaw(runtimePath, {
      tool: "qa_ensure_fixture_tab",
      arguments: { name: "MCP-Tab-B", url: fixtureUrl },
    });
    report.checks.tabSetup =
      tabA.ok === true && tabB.ok === true && tabA.data?.tabId && tabB.data?.tabId && tabA.data.tabId !== tabB.data.tabId;

    const idA = tabA.data?.tabId;
    const idB = tabB.data?.tabId;
    // Type distinct content on B, then A
    async function typeOnActive(label) {
      const shot = await runCli(["screenshot", "--out", path.join(evidenceDir, `tab-${label}-prep.png`)]);
      const probe = await runCli(["fixture_probe"]);
      const r = probe.data?.draftRect || probe.data?.nameRect;
      if (!r || !shot.ok) return { ok: false };
      await runCli([
        "click",
        "--x",
        String(r.x),
        "--y",
        String(r.y),
        "--image-width",
        String(shot.data.screenshot.width),
        "--image-height",
        String(shot.data.screenshot.height),
      ]);
      await runCli(["type", "--text", `tab-content-${label}`]);
      const afterType = await runCli(["fixture_probe"]);
      return {
        ok: String(afterType.data?.draftValue || afterType.data?.nameValue || "").includes(`tab-content-${label}`),
        partition: afterType.data?.partition,
        webContentsId: afterType.data?.webContentsId,
        tabId: afterType.data?.tabId,
      };
    }

    await qaCallRaw(runtimePath, { tool: "browser_select_tab", arguments: { tabId: idB } });
    const typedB = await typeOnActive("B");
    await qaCallRaw(runtimePath, { tool: "browser_select_tab", arguments: { tabId: idA } });
    const typedA = await typeOnActive("A");

    const listedTabs = await runCli(["list_tabs"]);
    report.checks.listTabs =
      listedTabs.ok === true &&
      (listedTabs.data?.tabs || []).length >= 2 &&
      (listedTabs.data?.tabs || []).every((t) => t.tabId && t.browserId === "creator-embedded");

    // A → B → A
    const toB = await runCli(["select_tab", "--tab-id", idB]);
    const probeOnB = await runCli(["fixture_probe"]);
    const shotB = await runCli(["screenshot", "--out", path.join(evidenceDir, "tab-B-active.png")]);
    const toA = await runCli(["select_tab", "--tab-id", idA]);
    const probeOnA = await runCli(["fixture_probe"]);
    const shotA = await runCli(["screenshot", "--out", path.join(evidenceDir, "tab-A-active.png")]);

    const staleTab = await qaCallRaw(runtimePath, {
      tool: "browser_select_tab",
      arguments: { tabId: "00000000-0000-0000-0000-000000000000" },
    });

    report.checks.tabSwitch =
      toB.ok === true &&
      toA.ok === true &&
      toB.data?.tabId === idB &&
      toA.data?.tabId === idA &&
      String(probeOnB.data?.draftValue || "").includes("tab-content-B") &&
      String(probeOnA.data?.draftValue || "").includes("tab-content-A") &&
      typedA.ok &&
      typedB.ok &&
      shotA.ok &&
      shotB.ok &&
      typedA.partition !== typedB.partition &&
      probeOnA.data?.partition === typedA.partition &&
      probeOnB.data?.partition === typedB.partition &&
      staleTab.ok === false &&
      (staleTab.error?.code === "UNKNOWN_TAB" || /không tìm thấy/i.test(String(staleTab.error?.message || "")));

    report.checks.noTokenLeak = true;
    report.verdict = Object.values(report.checks).every(Boolean) ? "PASS" : "PARTIAL";
    report.samples = {
      health: health.data?.health,
      browser: listed.data?.browsers?.[0],
      after,
      partitionBefore,
      tabs: listedTabs.data,
      probeOnA: probeOnA.data,
      probeOnB: probeOnB.data,
      typedA,
      typedB,
    };
    report.bootLogTail = boot.slice(-2500);
  } catch (error) {
    report.verdict = "BLOCKED";
    report.error = { message: String(error?.message || error), stack: String(error?.stack || "") };
    report.bootLogTail = boot.slice(-5000);
  } finally {
    child.kill();
    await sleep(1000);
    // Port should be closed
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      report.checks.portClosedAfterExit = false;
      report.portStillOpenStatus = r.status;
    } catch {
      report.checks.portClosedAfterExit = true;
    }
    if (report.verdict === "PASS" && !report.checks.portClosedAfterExit) report.verdict = "PARTIAL";
    await writeFile(path.join(evidenceDir, "creator-smoke.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ verdict: report.verdict, checks: report.checks }, null, 2));
    process.exit(report.verdict === "PASS" ? 0 : 1);
  }
}

async function waitForCreatorRuntime(timeoutMs, expectedToken, expectedPort, statusFn) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const files = await readdir(discoveryDir);
      for (const f of files.filter((n) => n.startsWith("creator-") && n.endsWith(".json"))) {
        const rawDisc = await readFile(path.join(discoveryDir, f), "utf8");
        if (!rawDisc.trim()) continue;
        const disc = JSON.parse(rawDisc);
        if (!disc.runtimePath || Number(disc.port) !== Number(expectedPort)) continue;
        const raw = await readFile(disc.runtimePath, "utf8");
        const rt = JSON.parse(raw);
        if (!rt.ok || rt.token !== expectedToken || !rt.qaCallUrl) continue;
        const health = await fetch(rt.healthUrl, {
          headers: { Authorization: `Bearer ${rt.token}` },
          signal: AbortSignal.timeout(2000),
        }).catch(() => null);
        if (health && health.ok) return disc.runtimePath;
      }
    } catch {
      /* retry */
    }
    const st = statusFn?.() || {};
    if (st.exitCode != null) {
      throw new Error(`Creator exited early code=${st.exitCode} boot=${String(st.boot || "").slice(-2000)}`);
    }
    await sleep(400);
  }
  const st = statusFn?.() || {};
  throw new Error(`Creator QA runtime not ready boot=${String(st.boot || "").slice(-2000)}`);
}

async function runCli(args) {
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      env: { ...process.env },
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
  const line = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
  return JSON.parse(line);
}

async function qaCallRaw(runtimePath, body) {
  const rt = JSON.parse(await readFile(runtimePath, "utf8"));
  const res = await fetch(rt.qaCallUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${rt.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return res.json();
}

function assertNoSecret(text) {
  if (/Bearer\s+[A-Za-z0-9._\-]+/i.test(text)) throw new Error("token leak");
  if (/"token"\s*:\s*"[A-Za-z0-9_\-]{20,}"/.test(text)) throw new Error("token field leak");
}

main();
