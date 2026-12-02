#!/usr/bin/env node
/**
 * Local CLI adapter for Embedded Browser MCP POC (loopback only).
 * Never prints Bearer tokens. Writes structured JSON to stdout.
 */
import path from "node:path";
import {
  CLI_EVIDENCE_DIR,
  healthCheck,
  loadRuntime,
  publicRuntimeView,
  qaCall,
  toolFromCommand,
  writeScreenshotPng,
} from "../src/cli-client.mjs";

function usage() {
  return `rpa-browser-mcp — local loopback CLI for Embedded Browser MCP POC

Usage:
  node bin/rpa-browser-mcp.mjs <command> [options]

Commands:
  health
  list
  get_state [--browser-id ID]
  screenshot [--out FILE] [--include-shell-compare]
  click --x N --y N --image-width N --image-height N [--browser-id ID]
  type --text TEXT [--browser-id ID]
  scroll --delta-y N [--x N] [--y N] [--browser-id ID]
  press_key --key KEY [--modifier shift|control|alt]... [--browser-id ID]
  wait [--ms N] [--browser-id ID]
  fixture_probe [--browser-id ID]
  list_tabs
  select_tab --tab-id ID

Auth: reads Bearer token from evidence/runtime.json (never printed).
Requires bridge already running with RPA_EMBEDDED_BROWSER_MCP=1.
`;
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const command = args[0];
  const opts = { _: [] };
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h") {
      opts.help = true;
      continue;
    }
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (key === "include-shell-compare") {
        opts["include-shell-compare"] = true;
        continue;
      }
      if (key === "modifier") {
        opts.modifier = opts.modifier || [];
        opts.modifier.push(args[++i]);
        continue;
      }
      const value = args[i + 1];
      if (value == null || value.startsWith("--")) {
        opts[key] = true;
      } else {
        opts[key] = value;
        i++;
      }
      continue;
    }
    opts._.push(a);
  }
  return { command, opts };
}

function num(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    const err = new Error(`Missing or invalid --${name}`);
    err.code = "BAD_ARGS";
    throw err;
  }
  return n;
}

function emit(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload) + "\n");
  process.exitCode = exitCode;
}

async function main() {
  const { command, opts } = parseArgs(process.argv);
  if (!command || opts.help) {
    process.stderr.write(usage());
    process.exitCode = command ? 0 : 2;
    return;
  }

  try {
    const runtime = await loadRuntime();
    if (command === "health") {
      const health = await healthCheck(runtime);
      emit({ ok: true, command, data: { health, runtime: publicRuntimeView(runtime) } });
      return;
    }

    const tool = toolFromCommand(command);
    if (!tool) {
      const err = new Error(`Unknown command: ${command}`);
      err.code = "UNKNOWN_COMMAND";
      throw err;
    }

    // Default browser id depends on app; allow override.
    const browserId =
      opts["browser-id"] ||
      (runtime.app === "creator"
        ? "creator-embedded"
        : runtime.app === "client"
          ? "client-embedded"
          : "embedded-0");
    let args = { browserId };
    let data;
    if (opts.generation != null) args.generation = num(opts.generation, "generation");

    switch (command) {
      case "list":
        data = await qaCall(runtime, tool, {});
        break;
      case "get_state":
      case "fixture_probe":
      case "list_tabs":
      case "wait":
        args = {
          browserId,
          ...(args.generation != null ? { generation: args.generation } : {}),
          ...(command === "wait" ? { ms: opts.ms != null ? num(opts.ms, "ms") : 250 } : {}),
        };
        data = await qaCall(runtime, tool, args);
        break;
      case "select_tab":
        data = await qaCall(runtime, tool, {
          browserId,
          tabId: String(opts["tab-id"] || opts.tabId || ""),
          ...(args.generation != null ? { generation: args.generation } : {}),
        });
        break;
      case "screenshot": {
        data = await qaCall(runtime, tool, {
          browserId,
          includeShellCompare: opts["include-shell-compare"] === true,
        });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const out =
          opts.out ||
          path.join(CLI_EVIDENCE_DIR, `screenshot-${stamp}.png`);
        const saved = await writeScreenshotPng(data, path.resolve(out));
        // Never echo pngBase64 / tokens.
        data = {
          screenshot: saved,
          shellCompareBytes: data.shellCompare?.bytes ?? null,
        };
        break;
      }
      case "click":
        data = await qaCall(runtime, tool, {
          browserId,
          x: num(opts.x, "x"),
          y: num(opts.y, "y"),
          imageWidth: num(opts["image-width"], "image-width"),
          imageHeight: num(opts["image-height"], "image-height"),
        });
        break;
      case "type":
        if (!opts.text) {
          const err = new Error("Missing --text");
          err.code = "BAD_ARGS";
          throw err;
        }
        data = await qaCall(runtime, tool, { browserId, text: String(opts.text) });
        break;
      case "scroll":
        data = await qaCall(runtime, tool, {
          browserId,
          deltaY: num(opts["delta-y"], "delta-y"),
          ...(opts.x != null ? { x: num(opts.x, "x") } : {}),
          ...(opts.y != null ? { y: num(opts.y, "y") } : {}),
        });
        break;
      case "press_key":
        if (!opts.key) {
          const err = new Error("Missing --key");
          err.code = "BAD_ARGS";
          throw err;
        }
        data = await qaCall(runtime, tool, {
          browserId,
          key: String(opts.key),
          modifiers: Array.isArray(opts.modifier) ? opts.modifier : [],
        });
        break;
      default:
        data = await qaCall(runtime, tool, args);
    }

    emit({
      ok: true,
      command,
      tool,
      runtime: publicRuntimeView(runtime),
      data,
    });
  } catch (error) {
    emit(
      {
        ok: false,
        command: command || null,
        error: {
          code: error.code || "INTERNAL",
          message: String(error.message || error),
        },
      },
      1,
    );
  }
}

main();
