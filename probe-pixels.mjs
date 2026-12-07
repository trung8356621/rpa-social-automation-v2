import sharp from "sharp";
import { readFile } from "node:fs/promises";
const frame = await readFile(process.env.FRAME);
const tpl = await readFile(process.env.TPL);
const round2 = await readFile("D:/RPA-Master-Workspace/evidence/e23/assets/create-post.png");
// sample center pixel of button region in frame vs templates
async function sample(buf, left, top) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = ((top * info.width + left) * info.channels);
  return { r: data[i], g: data[i+1], b: data[i+2], a: data[i+3], w: info.width, h: info.height };
}
const f = await sample(frame, 905, 327);
const t = await sample(await sharp(tpl).png().toBuffer(), 63, 19);
const r = await sample(await sharp(round2).png().toBuffer(), 63, 19);
const fAt = await sample(frame, 842, 307);
console.log(JSON.stringify({ frameCenter: f, frameRoiOrigin: fAt, creatorTplCenter: t, round2Center: r }, null, 2));
