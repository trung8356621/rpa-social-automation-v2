/**
 * Optional local stdio MCP proxy for Desktop MCP Inspector / Cursor.
 * Still requires the Electron bridge process (loopback HTTP) to be running.
 * GPT Work cloud agents generally cannot use this transport against a desktop loopback.
 */
import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const runtimePath = path.resolve(__dirname, "..", "evidence", "runtime.json");

async function loadRuntime() {
  const raw = await readFile(runtimePath, "utf8");
  return JSON.parse(raw);
}

async function forward(message) {
  const runtime = await loadRuntime();
  const headers = {
    Authorization: `Bearer ${runtime.token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  const res = await fetch(runtime.mcpUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(message),
  });
  const text = await res.text();
  process.stdout.write(text.endsWith("\n") ? text : text + "\n");
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32700, message: `Parse error: ${error.message}` },
        id: null,
      }) + "\n",
    );
    return;
  }
  forward(message).catch((error) => {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: { code: -32000, message: String(error.message || error) },
      }) + "\n",
    );
  });
});
