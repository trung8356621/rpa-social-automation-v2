import type { Rect } from "./contracts.js";

/**
 * Visual target ROI contract (Creator crop → Registry → Client matcher):
 *
 * - Asset PNG = the cropped template (width×height pixels).
 * - `target.roi` = **viewport-space search origin**: top-left of the template
 *   in the capture viewport (`environment.width`×`environment.height`), with
 *   `roi.width`/`roi.height` equal to the asset dimensions.
 * - ROI is NOT crop-local (0,0) unless the control truly sits at the viewport
 *   top-left. Client `matchTemplate` searches locally around `roi.x/y` (±64).
 *
 * Staff/Playwright packaging that zeros x/y while keeping crop size is a
 * contract violation and causes TARGET_NOT_CONFIDENT on dense UIs.
 */
export type ViewportRoiCheck = {
  ok: boolean;
  reason?: string;
  roi: Rect;
  environment: { width: number; height: number };
  assetWidth: number;
  assetHeight: number;
};

export function assertViewportSpaceRoi(params: {
  roi: Rect;
  environment: { width: number; height: number };
  assetWidth: number;
  assetHeight: number;
  /** When set, require ROI origin within this tolerance of the live DOM box. */
  expectedOrigin?: { x: number; y: number; tolerance?: number };
}): ViewportRoiCheck {
  const { roi, environment, assetWidth, assetHeight } = params;
  const base = { roi, environment, assetWidth, assetHeight, ok: false as boolean };
  if (![roi.x, roi.y, roi.width, roi.height].every(Number.isFinite)) {
    return { ...base, reason: "roi_not_finite" };
  }
  if (roi.width < 4 || roi.height < 4) {
    return { ...base, reason: "roi_too_small" };
  }
  if (Math.round(roi.width) !== Math.round(assetWidth) || Math.round(roi.height) !== Math.round(assetHeight)) {
    return { ...base, reason: "roi_size_mismatch_asset" };
  }
  if (roi.x < 0 || roi.y < 0) {
    return { ...base, reason: "roi_negative_origin" };
  }
  if (roi.x + roi.width > environment.width + 1 || roi.y + roi.height > environment.height + 1) {
    return { ...base, reason: "roi_outside_environment" };
  }
  if (params.expectedOrigin) {
    const tol = params.expectedOrigin.tolerance ?? 2;
    if (
      Math.abs(roi.x - params.expectedOrigin.x) > tol ||
      Math.abs(roi.y - params.expectedOrigin.y) > tol
    ) {
      return { ...base, reason: "roi_origin_mismatch_dom" };
    }
  }
  return { ...base, ok: true };
}

/** Detect the Round-2 Staff packaging anti-pattern: crop size at (0,0) while DOM origin is elsewhere. */
export function isCropLocalZeroOriginAntiPattern(params: {
  roi: Rect;
  domBox: { x: number; y: number };
  originEpsilon?: number;
}): boolean {
  const eps = params.originEpsilon ?? 1;
  const atZero = Math.abs(params.roi.x) <= eps && Math.abs(params.roi.y) <= eps;
  const domElsewhere =
    Math.abs(params.domBox.x) > eps + 8 || Math.abs(params.domBox.y) > eps + 8;
  return atZero && domElsewhere;
}
