import sharp from "sharp";
import { readFile, writeFile } from "node:fs/promises";
const { matchTemplate } = await import("file:///D:/workspace-2026/rpa-admin-reference/dist/main/visual.js");
const frame = await readFile(process.env.FRAME);
const template = await readFile(process.env.TPL);
const tMeta = await sharp(template).metadata();
const roi = { x: 842, y: 307, width: tMeta.width, height: tMeta.height };
const log = [];
try {
  const result = await matchTemplate(frame, template, roi, { expand: true, threshold: 0.96, onSearch: e => log.push(e) });
  console.log(JSON.stringify({ tMeta, result, log }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ tMeta, error: String(err), log }, null, 2));
}
