import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  boundsToRoi,
  compactSnapshot,
  compactTrace,
  diffSnapshots,
  findElements,
  saveEvidencePng,
} from "../src/main/qa/embedded-browser-mcp/observe.js";

const raw = {
  url: "https://www.threads.com/search?q=secret",
  title: "Search",
  viewport: { width: 1024, height: 560, scrollX: 0, scrollY: 12 },
  dialogs: ["New thread"],
  elements: [
    { role: "link", name: "Search", enabled: true, focused: false, visible: true, bounds: { x: 8, y: 120, width: 48, height: 48 } },
    { role: "button", name: "Post", enabled: false, focused: false, visible: true, bounds: { x: 800, y: 20, width: 72, height: 32 } },
    { role: "textbox", name: "What's new?", enabled: true, focused: true, visible: true, bounds: { x: 200, y: 180, width: 400, height: 40 } },
  ],
};

test("compact snapshot drops query strings and caps names", () => {
  const snapshot = compactSnapshot({
    ...raw,
    elements: [{ ...raw.elements[0], name: "Search " + "x".repeat(120) }, ...raw.elements.slice(1)],
  }, 1);
  assert.equal(snapshot.url, "https://www.threads.com/search");
  assert.equal(snapshot.elements[0].name.length, 80);
  assert.equal(snapshot.elements[0].id.startsWith(snapshot.snapshotRevision.slice(0, 8) + ":"), true);
  assert.equal(snapshot.viewport.scrollY, 12);
  assert.equal(snapshot.dialogs[0], "New thread");
  const filtered = compactSnapshot({
    ...raw,
    elements: [
      ...raw.elements,
      { role: "button", name: "cindy.freeland.92’s profile picture", enabled: true, focused: false, visible: true, bounds: { x: 10, y: 10, width: 20, height: 20 } },
      { role: "link", name: "17 minutes ago", enabled: true, focused: false, visible: true, bounds: { x: 40, y: 10, width: 40, height: 16 } },
      { role: "link", name: "2 weeks ago", enabled: true, focused: false, visible: true, bounds: { x: 80, y: 10, width: 40, height: 16 } },
    ],
  }, 1);
  assert.equal(filtered.elements.some((item) => /profile picture|minutes ago|weeks ago/.test(item.name)), false);
});

test("find filters by role, name, and enabled state", () => {
  const snapshot = compactSnapshot(raw, 1);
  const found = findElements(snapshot, { role: "link", name: "search", enabled: true, visible: true });
  assert.equal(found.matchCount, 1);
  assert.equal(found.elements[0].name, "Search");
  assert.equal(findElements(snapshot, { role: "button", enabled: true }).matchCount, 0);
});

test("diff returns only changed controls", () => {
  const before = compactSnapshot(raw, 1);
  const after = compactSnapshot({
    ...raw,
    url: "https://www.threads.com/",
    elements: [
      { ...raw.elements[0], bounds: { x: 8, y: 40, width: 48, height: 48 } },
      raw.elements[1],
      { role: "button", name: "Cancel", enabled: true, focused: false, visible: true, bounds: { x: 40, y: 40, width: 64, height: 28 } },
    ],
  }, 1);
  const diff = diffSnapshots(before, after);
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.url, { from: "https://www.threads.com/search", to: "https://www.threads.com/" });
  assert.equal(diff.added.some((item) => item.name === "Cancel"), true);
  assert.equal(diff.removed.some((item) => item.name === "What's new?"), true);
  assert.equal(diff.updated.some((item) => item.name === "Search"), true);
});

test("element bounds map into capture pixels", () => {
  const roi = boundsToRoi({ x: 10, y: 20, width: 40, height: 20 }, { width: 1024, height: 560 }, { width: 1024, height: 560 }, 0);
  assert.deepEqual(roi, { x: 10, y: 20, width: 40, height: 20 });
});

test("execution trace keeps match and dispatch without screenshots", () => {
  const trace = compactTrace({
    id: "run-1",
    ok: true,
    status: "ACTION_SENT",
    action: "CLICK_TARGET",
    clickSent: true,
    match: { score: 1, x: 32, y: 132, method: "image" },
    resolution: { blockedReason: undefined, attempts: [{ method: "image", outcome: "matched", score: 1 }] },
    message: "sent",
  });
  assert.equal(trace.matched, true);
  assert.equal(trace.dispatched, true);
  assert.equal(trace.verified, false);
  assert.equal(trace.clickSent, true);
  assert.equal(trace.match?.x, 32);
  assert.equal("before" in trace, false);
});

test("evidence save writes a local png and does not require model pixels", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "qa-observe-"));
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const saved = await saveEvidencePng(dir, png, "observe");
  assert.equal(saved.bytes, png.length);
  assert.equal((await readFile(saved.path)).equals(png), true);
  assert.equal(saved.path.endsWith(".png"), true);
});
