import sharp from "sharp";
import { readFile, writeFile } from "node:fs/promises";
const frame = await readFile(process.env.FRAME);
const { data, info } = await sharp(frame).raw().toBuffer({ resolveWithObject: true });
function px(x,y){ const i=((y*info.width+x)*info.channels); return [data[i],data[i+1],data[i+2]]; }
const samples = {};
for (const [x,y] of [[842,307],[860,320],[880,325],[900,325],[905,326],[920,326],[950,326],[842,326],[968,326]]) {
  samples[`${x},${y}`] = px(x,y);
}
// extract button region and save for visual check
await sharp(frame).extract({left:842,top:307,width:126,height:39}).png().toFile("D:/RPA-Master-Workspace/evidence/e23/creator-first/final-button-crop.png");
console.log(JSON.stringify(samples,null,2));
