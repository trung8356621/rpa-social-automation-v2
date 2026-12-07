import sharp from "sharp";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(
  "D:/workspace-2026/rpa-admin-reference/package.json",
);
// Use compiled visual matcher from Creator dist
const { matchTemplate } = await import(
  "file:///D:/workspace-2026/rpa-admin-reference/dist/main/visual.js"
);

const framePath =
  "D:/workspace-2026/rpa-admin-reference/.local/qa-profile-e23-creator-text6/test-runs/05032789-b23b-429c-9392-fc0583176314/10467a5b-d930-48c4-addc-2ee657a32a93/final.png";
const templatePath =
  "D:/workspace-2026/rpa-admin-reference/.local/qa-profile-e23-creator-text6/targets/0eba2fc6-6aab-4589-9a6e-04a0f8c649c9.png";

const frame = await readFile(framePath);
const template = await readFile(templatePath);
const fMeta = await sharp(frame).metadata();
const tMeta = await sharp(template).metadata();
const roi = { x: 842, y: 307, width: tMeta.width, height: tMeta.height };
const log = [];
try {
  const result = await matchTemplate(frame, template, roi, {
    expand: true,
    threshold: 0.96,
    onSearch: (e) => log.push(e),
  });
  await writeFile(
    "D:/RPA-Master-Workspace/evidence/e23/creator-first/match-probe.json",
    JSON.stringify({ fMeta, tMeta, roi, result, log }, null, 2),
  );
  console.log(JSON.stringify({ fMeta, tMeta, roi, result, log }, null, 2));
} catch (err) {
  await writeFile(
    "D:/RPA-Master-Workspace/evidence/e23/creator-first/match-probe.json",
    JSON.stringify({ fMeta, tMeta, roi, error: String(err), log }, null, 2),
  );
  console.log(JSON.stringify({ fMeta, tMeta, roi, error: String(err), log }, null, 2));
}
