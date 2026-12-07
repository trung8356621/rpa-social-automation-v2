import sharp from "sharp";
import { readFile } from "node:fs/promises";
const { matchTemplate } = await import("file:///D:/workspace-2026/rpa-admin-reference/dist/main/visual.js");
const frame = await readFile(process.env.FRAME);
// crop from SAME frame as template — should score ~1.0
const selfTpl = await sharp(frame).extract({left:842,top:307,width:126,height:39}).png().toBuffer();
const log=[];
const result = await matchTemplate(frame, selfTpl, {x:842,y:307,width:126,height:39}, {expand:false, threshold:0.96, onSearch:e=>log.push(e)});
console.log(JSON.stringify({selfMatch: result, log}, null, 2));
