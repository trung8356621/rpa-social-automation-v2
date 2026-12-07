import sharp from "sharp";
import { readFile } from "fs/promises";
const { matchTemplate } = await import("file:///D:/workspace-2026/rpa-admin-reference/dist/main/visual.js");
const frame = await readFile(process.env.FRAME);
const tpl = await readFile(process.env.TPL);
const meta = await sharp(tpl).metadata();
// try common rois
for (const roi of [
  {x:232,y:199,width:meta.width,height:meta.height},
  {x:844,y:309,width:meta.width,height:meta.height},
]) {
  const log=[];
  try {
    const r = await matchTemplate(frame, tpl, roi, {expand:false, threshold:0.96, onSearch:e=>log.push(e)});
    console.log(JSON.stringify({roi, score:r.score, reason:log[0]?.reason}));
  } catch (e) {
    console.log(JSON.stringify({roi, error:String(e), score:log[0]?.score, reason:log[0]?.reason}));
  }
}
