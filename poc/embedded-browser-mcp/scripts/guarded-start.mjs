import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

if (process.env.RPA_EMBEDDED_BROWSER_MCP !== "1") {
  console.error("Refusing to start: RPA_EMBEDDED_BROWSER_MCP is not 1 (bridge default OFF).");
  process.exit(2);
}

const electronPath = require("electron");
const child = spawn(electronPath, [path.join(root, "src", "electron-main.mjs")], {
  cwd: root,
  env: process.env,
  stdio: "inherit",
});
child.on("exit", (code) => process.exit(code ?? 1));
