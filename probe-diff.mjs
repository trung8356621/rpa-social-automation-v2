import sharp from "sharp";
import { readFile } from "node:fs/promises";
const a = await sharp(process.env.TPL).removeAlpha().raw().toBuffer({resolveWithObject:true});
const b = await sharp("D:/RPA-Master-Workspace/evidence/e23/creator-first/final-button-crop.png").removeAlpha().raw().toBuffer({resolveWithObject:true});
console.log({a:a.info, b:b.info});
let diff=0, max=0, maxAt=0;
for (let i=0;i<a.data.length;i++){ const d=Math.abs(a.data[i]-b.data[i]); diff+=d; if(d>max){max=d; maxAt=i;} }
console.log({mean: diff/a.data.length, max, maxAt, maxPixel: [maxAt%3, Math.floor(maxAt/3)%a.info.width, Math.floor(maxAt/(3*a.info.width))]});
