import sharp from "sharp";
import { readFile } from "fs/promises";
const { matchTemplate } = await import("file:///D:/workspace-2026/rpa-admin-reference/dist/main/visual.js");
const frame = await readFile(process.env.FRAME);
const tpl = await readFile(process.env.TPL);
const meta = await sharp(tpl).metadata();
const roi = { x: 688, y: 505, width: meta.width, height: meta.height };
const log = [];
try {
  const r = await matchTemplate(frame, tpl, roi, { expand: true, threshold: 0.96, onSearch: e => log.push(e) });
  console.log(JSON.stringify({ meta, roi, result: r, log }, null, 2));
} catch (e) {
  console.log(JSON.stringify({ meta, roi, error: String(e), log }, null, 2));
}
