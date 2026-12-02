import test from "node:test";
import assert from "node:assert/strict";
import {
  assertViewportSpaceRoi,
  isCropLocalZeroOriginAntiPattern,
} from "../src/shared/roi-viewport-contract.js";

test("accepts Creator-faithful viewport ROI for Create post", () => {
  const check = assertViewportSpaceRoi({
    roi: { x: 842, y: 307, width: 126, height: 39 },
    environment: { width: 1024, height: 560 },
    assetWidth: 126,
    assetHeight: 39,
    expectedOrigin: { x: 842.34, y: 307, tolerance: 1 },
  });
  assert.equal(check.ok, true);
});

test("rejects crop-local (0,0) when DOM origin is elsewhere", () => {
  assert.equal(
    isCropLocalZeroOriginAntiPattern({
      roi: { x: 0, y: 0, width: 126, height: 39 },
      domBox: { x: 842, y: 307 },
    }),
    true,
  );
  const check = assertViewportSpaceRoi({
    roi: { x: 0, y: 0, width: 126, height: 39 },
    environment: { width: 1024, height: 560 },
    assetWidth: 126,
    assetHeight: 39,
    expectedOrigin: { x: 842, y: 307, tolerance: 2 },
  });
  assert.equal(check.ok, false);
  assert.equal(check.reason, "roi_origin_mismatch_dom");
});

test("allows true top-left controls at (0,0)", () => {
  assert.equal(
    isCropLocalZeroOriginAntiPattern({
      roi: { x: 0, y: 0, width: 40, height: 20 },
      domBox: { x: 0, y: 0 },
    }),
    false,
  );
});
