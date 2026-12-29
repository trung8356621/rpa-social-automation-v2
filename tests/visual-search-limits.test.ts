import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { matchTemplate } from "../src/main/visual.js";

async function png(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y);
      const index = (y * width + x) * 3;
      data[index] = r;
      data[index + 1] = g;
      data[index + 2] = b;
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

function icon(x: number, y: number, left: number, top: number) {
  return x >= left && x < left + 16 && y >= top && y < top + 16 && ((x + y) % 3 !== 0);
}

test("viewport search finishes a dark frame with one small icon", async () => {
  const frame = await png(320, 180, (x, y) => icon(x, y, 40, 30) ? [230, 230, 230] : [12, 12, 14]);
  const template = await png(16, 16, (x, y) => icon(x, y, 0, 0) ? [230, 230, 230] : [12, 12, 14]);
  const events: Array<{ complete: boolean; reason: string; positions: number }> = [];
  const result = await matchTemplate(frame, template, { x: 200, y: 120, width: 16, height: 16 }, {
    expand: true,
    onSearch: (event) => events.push(event),
  });
  const viewport = events.find((event) => event.reason !== "LOW_SCORE") ?? events.at(-1);
  assert.equal(result.ambiguous, false);
  assert.equal(result.score >= 0.96, true);
  assert.equal(Math.abs(result.x - 48) <= 1, true);
  assert.equal(Math.abs(result.y - 38) <= 1, true);
  assert.equal(viewport?.complete, true);
});

test("viewport search still refuses two separated copies of the same icon", async () => {
  const frame = await png(480, 240, (x, y) =>
    icon(x, y, 20, 20) || icon(x, y, 400, 180) ? [230, 230, 230] : [12, 12, 14]);
  const template = await png(16, 16, (x, y) => icon(x, y, 0, 0) ? [230, 230, 230] : [12, 12, 14]);
  const events: Array<{ stage: string; complete: boolean; reason: string }> = [];
  const result = await matchTemplate(frame, template, { x: 220, y: 100, width: 16, height: 16 }, {
    expand: true,
    onSearch: (event) => events.push(event),
  });
  assert.equal(events.some((event) => event.stage === "viewport" && event.complete), true);
  assert.equal(result.ambiguous, true);
});
