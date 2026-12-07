import sharp from "sharp";
import { readFile } from "node:fs/promises";
const { matchTemplate } = await import("file:///D:/workspace-2026/rpa-admin-reference/dist/main/visual.js");
const frame = await readFile(process.env.FRAME);
const round2 = await readFile("D:/RPA-Master-Workspace/evidence/e23/assets/create-post.png");
const tMeta = await sharp(round2).metadata();
const roi = { x: 842, y: 307, width: tMeta.width, height: tMeta.height };
const log = [];
try {
  const result = await matchTemplate(frame, round2, roi, { expand: false, threshold: 0.96, onSearch: e => log.push(e) });
  console.log(JSON.stringify({ label: "round2-asset", tMeta, result, log }, null, 2));
} catch (err) {
  console.log(JSON.stringify({ label: "round2-asset", tMeta, error: String(err), log }, null, 2));
}
// Compare crop from final vs template MSE
const tpl = await readFile(process.env.TPL);
const extracted = await sharp(frame).extract({ left: 842, top: 307, width: 126, height: 39 }).raw().toBuffer();
const tplRaw = await sharp(tpl).resize(126, 39).removeAlpha().raw().toBuffer();
let diff = 0;
for (let i = 0; i < extracted.length; i++) diff += Math.abs(extracted[i] - tplRaw[i]);
console.log(JSON.stringify({ meanAbsDiff: diff / extracted.length, extractedBytes: extracted.length }));
