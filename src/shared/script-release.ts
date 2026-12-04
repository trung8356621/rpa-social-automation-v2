import type { Flow, Step, Variable, VisualTarget } from "./contracts.js";
import { computeExecutionDigest, computeScriptContentDigest } from "./script-digest.js";
import { MISSING_DEMO_REASON } from "./video-demo-policy.js";

/** SEO-OPS Social Automation Script Registry publish body (kind=script). */
export type ScriptVariable = {
  /** Stable Creator Variable id — required for Default Pattern + Step bindings. */
  id: string;
  key: string;
  type: Variable["type"];
  description?: string;
};

export type ScriptVideoDemo = {
  artifact_ref: string;
  mime: "video/webm" | "video/mp4";
  sha256?: string;
  test_run_id: string;
  script_version: string;
  reviewed: boolean;
  audio: false;
  desktop_capture: false;
  execution_digest?: string;
  thumbnail_ref?: string;
  thumbnail_sha256?: string;
};

export type ScriptReleaseManifest = {
  runtime_contract?: "recovery_handler_v1";
  script_id: string;
  action_tag_key?: string;
  result_type?: "status" | "collection";
  collection_type?: string;
  /** Explicit Client business verifier (omit for legacy undeclared fallback). */
  business_verification?: "wordpress_draft" | "status_execution" | "sandbox_post_presence";
  variables: ScriptVariable[];
  outputs: { key: string; type: string }[];
  steps: Array<Record<string, unknown>>;
  runtime_requirements: { runner_min: string };
  assets: Array<{ path: string; sha256: string; kind: string }>;
  video_demo?: ScriptVideoDemo;
  /** Default Pattern values keyed by Variable id (not key). */
  default_pattern?: { values: Record<string, string | string[] | number> };
  zoom?: number;
  groups?: Array<Record<string, unknown>>;
};

export type ScriptPublishBody = {
  package_key: string;
  kind: "script";
  name: string;
  version: string;
  schema_version: 1;
  description?: string;
  manifest: ScriptReleaseManifest;
  dependencies: [];
  runtime_compatibility: { runner_min: string };
  /** SHA-256 of the canonical release fields; excluded from its own digest input. */
  content_digest?: string;
  action_tag_key?: string;
  script_request_id?: string;
};

export type ScriptExportInput = {
  flow: Flow;
  steps: Step[];
  version: string;
  packageKey?: string;
  runnerMin?: string;
  assets?: ScriptReleaseManifest["assets"];
  videoDemo?: ScriptVideoDemo;
  description?: string;
};

/** Catalog inspection only — never throws for incomplete Scripts; never publishes. */
export type ScriptCatalogSnapshot = {
  package_key: string;
  name: string;
  version: string;
  content_digest: string;
  execution_digest: string;
  incomplete: boolean;
  incomplete_reasons: string[];
  /** Step/OCR health — distribution warning only; does not block packaging. */
  health_warnings: string[];
  /** Present only when Script is publishable (has steps + valid body). */
  publish_body: ScriptPublishBody | null;
  action_tag_key?: string;
  result_type?: "status" | "collection";
  collection_type?: string;
};

/** Reasons that describe Step health, not package transport integrity. */
export function isScriptHealthWarningReason(reason: string): boolean {
  return (
    reason.startsWith("invalid_step:") ||
    reason === "invalid_variable_ref" ||
    reason.startsWith("invalid_variable_ref:") ||
    reason.startsWith("missing_asset:") ||
    /matchTo_without_ocr/i.test(reason)
  );
}

const PACKAGE_KEY = /^[a-z0-9][a-z0-9._-]{1,126}[a-z0-9]$/;
const RELEASE_VERSION = /^(?:[1-9][0-9]*|[0-9]+\.[0-9]+\.[0-9]+(?:[.-][A-Za-z0-9.-]+)?)$/;

function packageKeyFor(flow: Flow, explicit?: string): string {
  const packageKey =
    explicit ??
    flow.id
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, ".")
      .replace(/^\.+|\.+$/g, "");
  if (!PACKAGE_KEY.test(packageKey)) throw new Error("SCRIPT_EXPORT: invalid package_key");
  return packageKey;
}

function mapStepPayloads(
  flow: Flow,
  steps: Step[],
): { stepPayloads: Array<Record<string, unknown>>; missing: string[]; invalid: string[] } {
  const missing: string[] = [];
  const invalid: string[] = [];
  const stepPayloads: Array<Record<string, unknown>> = [];
  for (const ref of flow.steps) {
    const step = steps.find((s) => s.id === ref.id && s.version === ref.version);
    if (!step) {
      missing.push(`${ref.id}@${ref.version}`);
      continue;
    }
    const variable = flow.variables?.find((v) => v.id === step.payload.variableId);
    const p = step.payload;
    if (p.target && matchToRequiresMissingOcr(p.target as unknown as Record<string, unknown>)) {
      invalid.push(`${step.id}@${step.version}:matchTo_without_ocr`);
    }
    const target = p.target
      ? {
          asset: p.target.asset,
          roi: p.target.roi,
          ...(p.target.matchTo !== undefined ? { matchTo: p.target.matchTo } : {}),
          ...(p.target.environment ? { environment: p.target.environment } : {}),
          ...(p.target.ocr ? { ocr: p.target.ocr } : {}),
        }
      : undefined;
    stepPayloads.push({
      id: step.id,
      version: step.version,
      name: step.name,
      action: p.writeIdentity === undefined ? p.action : `${p.action}_SCOPED`,
      ...(p.writeIdentity !== undefined ? { writeIdentity: p.writeIdentity } : {}),
      // Prefer stable id; keep variable_key for older SEO-OPS readers.
      ...(p.variableId ? { variableId: p.variableId } : {}),
      ...(variable ? { variable_key: variable.key } : {}),
      ...(p.method !== undefined ? { method: p.method } : {}),
      ...(p.threshold !== undefined ? { threshold: p.threshold } : {}),
      ...(p.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}),
      ...(p.inputMethod !== undefined ? { inputMethod: p.inputMethod } : {}),
      ...(p.deltaY !== undefined ? { deltaY: p.deltaY } : {}),
      // SLEEP duration must survive Creator → Registry → Client (not timeoutMs alone).
      ...(p.sleepMs !== undefined ? { sleepMs: p.sleepMs } : {}),
      ...(p.quickTagRows !== undefined ? { quickTagRows: p.quickTagRows } : {}),
      ...(p.text !== undefined ? { text: p.text } : {}),
      ...(p.files !== undefined ? { files: p.files } : {}),
      ...(p.targetSource === 'recovery_runtime' ? { targetSource: p.targetSource, target: 'click_coordinates' } : target ? { target } : {}),
    });
  }
  return { stepPayloads, missing, invalid };
}

export type NormalizeImportedTargetResult =
  | { ok: true; target: VisualTarget }
  | { ok: false; code: "invalid_target" | "invalid_payload"; message: string };

/** True when Match To scroll mode is set without confirmed OCR (never coerce Match To). */
export function matchToRequiresMissingOcr(targetRaw: Record<string, unknown>): boolean {
  const matchTo = targetRaw.matchTo;
  if (matchTo !== "top" && matchTo !== "middle" && matchTo !== "bottom") return false;
  const ocr = targetRaw.ocr;
  if (!ocr || typeof ocr !== "object") return true;
  return (ocr as { confirmed?: unknown }).confirmed !== true;
}

/**
 * Rebuild a VisualTarget from a Script release target.
 * Preserves Match To exactly — never downgrades top/middle/bottom to none.
 * Returns invalid_payload when Match To requires OCR that the release omitted.
 */
export function normalizeImportedVisualTarget(
  targetRaw: Record<string, unknown>,
): NormalizeImportedTargetResult {
  const asset = String(targetRaw.asset ?? "");
  const roiRaw = targetRaw.roi;
  if (!asset || !roiRaw || typeof roiRaw !== "object") {
    return { ok: false, code: "invalid_target", message: "target asset/roi missing" };
  }
  const r = roiRaw as Record<string, unknown>;
  const roi = {
    x: Number(r.x),
    y: Number(r.y),
    width: Number(r.width),
    height: Number(r.height),
  };
  if (![roi.x, roi.y, roi.width, roi.height].every(Number.isFinite)) {
    return { ok: false, code: "invalid_target", message: "target roi invalid" };
  }

  if (matchToRequiresMissingOcr(targetRaw)) {
    return {
      ok: false,
      code: "invalid_payload",
      message:
        "Match To top/middle/bottom requires confirmed OCR; release invalid until republish",
    };
  }

  const hasOcrField = Object.prototype.hasOwnProperty.call(targetRaw, "ocr");
  const ocrRaw =
    targetRaw.ocr && typeof targetRaw.ocr === "object"
      ? (targetRaw.ocr as Record<string, unknown>)
      : undefined;
  const bboxRaw =
    ocrRaw?.bbox && typeof ocrRaw.bbox === "object"
      ? (ocrRaw.bbox as Record<string, unknown>)
      : undefined;
  const ocrValid =
    !!ocrRaw &&
    ocrRaw.confirmed === true &&
    ocrRaw.language === "vie+eng" &&
    (ocrRaw.kind === "line" || ocrRaw.kind === "word") &&
    typeof ocrRaw.text === "string" &&
    !!bboxRaw &&
    [bboxRaw.x, bboxRaw.y, bboxRaw.width, bboxRaw.height, ocrRaw.confidence].every((n) =>
      Number.isFinite(Number(n)),
    );
  // Present-but-invalid OCR must reject — never silently drop execution fields.
  if (hasOcrField && targetRaw.ocr != null && !ocrValid) {
    return {
      ok: false,
      code: "invalid_payload",
      message: "OCR present but invalid; refuse partial target",
    };
  }
  const ocr = ocrValid
    ? ({
        confirmed: true as const,
        language: "vie+eng" as const,
        kind: ocrRaw!.kind as "line" | "word",
        text: String(ocrRaw!.text),
        confidence: Number(ocrRaw!.confidence),
        bbox: {
          x: Number(bboxRaw!.x),
          y: Number(bboxRaw!.y),
          width: Number(bboxRaw!.width),
          height: Number(bboxRaw!.height),
        },
      } satisfies NonNullable<VisualTarget["ocr"]>)
    : undefined;

  const matchRaw = targetRaw.matchTo;
  const matchTo =
    matchRaw === "none" ||
    matchRaw === "current" ||
    matchRaw === "top" ||
    matchRaw === "middle" ||
    matchRaw === "bottom"
      ? matchRaw
      : undefined;

  const envRaw =
    targetRaw.environment && typeof targetRaw.environment === "object"
      ? (targetRaw.environment as Record<string, unknown>)
      : undefined;
  const environment =
    envRaw &&
    [envRaw.width, envRaw.height, envRaw.zoom].every((n) =>
      Number.isFinite(Number(n)),
    )
      ? {
          width: Number(envRaw.width),
          height: Number(envRaw.height),
          zoom: Number(envRaw.zoom),
        }
      : undefined;

  return {
    ok: true,
    target: {
      asset,
      roi,
      ...(matchTo !== undefined ? { matchTo } : {}),
      ...(environment ? { environment } : {}),
      ...(ocr ? { ocr } : {}),
    },
  };
}

export function assembleBody(
  input: ScriptExportInput,
  stepPayloads: Array<Record<string, unknown>>,
): ScriptPublishBody {
  const runnerMin = input.runnerMin ?? "2.0.0";
  const packageKey = packageKeyFor(input.flow, input.packageKey);
  const variables: ScriptVariable[] = (input.flow.variables ?? []).map((v) => {
    if (!v.id || !v.key) throw new Error("SCRIPT_EXPORT: variable id/key required");
    return {
      id: v.id,
      key: v.key,
      type: v.type,
      ...(v.description ? { description: v.description } : {}),
    };
  });
  const defaultPattern = input.flow.defaultPattern?.values
    ? { values: { ...input.flow.defaultPattern.values } }
    : undefined;
  const resultType = input.flow.resultType ?? "status";
  const businessVerification = input.flow.businessVerification;
  if (resultType === "collection" && input.flow.collectionType === "known_post_v1" && (stepPayloads.length || businessVerification)) {
    throw new Error("SCRIPT_EXPORT: known_post_v1 is read-only and must have no action steps");
  }
  const recoverySteps = stepPayloads.filter((step) => step.targetSource === "recovery_runtime");
  if (recoverySteps.length && (stepPayloads.length !== 1 || recoverySteps[0].action !== "CLICK_TARGET" ||
      recoverySteps[0].target !== "click_coordinates" || variables.length || input.assets?.length ||
      input.flow.actionTagKey || input.flow.scriptRequestId || resultType !== "status")) {
    throw new Error("SCRIPT_EXPORT: Recovery Handler requires one runtime Click, with no variables, assets or Action Tag.");
  }
  const sandboxOutputs =
    businessVerification === "sandbox_post_presence"
      ? [
          { key: "post_url", type: "text" },
          { key: "post_id", type: "text" },
          { key: "group", type: "text" },
          { key: "author", type: "text" },
        ]
      : [
          { key: "status", type: "text" },
          { key: "message", type: "text" },
          { key: "runId", type: "text" },
          { key: "scenarioId", type: "text" },
        ];
  const manifest: ScriptReleaseManifest = {
    ...(recoverySteps.length ? { runtime_contract: "recovery_handler_v1" } : {}),
    script_id: input.flow.id,
    ...(input.flow.actionTagKey ? { action_tag_key: input.flow.actionTagKey } : {}),
    result_type: resultType,
    ...(resultType === "collection" && input.flow.collectionType ? { collection_type: input.flow.collectionType } : {}),
    ...(businessVerification ? { business_verification: businessVerification } : {}),
    variables,
    outputs: sandboxOutputs,
    steps: stepPayloads,
    runtime_requirements: { runner_min: runnerMin },
    assets: input.assets ?? [],
    zoom: input.flow.zoom,
    ...(defaultPattern ? { default_pattern: defaultPattern } : {}),
    ...(input.flow.groups?.length
      ? { groups: input.flow.groups.map((g) => structuredClone(g)) }
      : {}),
    ...(input.videoDemo ? { video_demo: input.videoDemo } : {}),
  };
  if ("script" in manifest || "code" in manifest) {
    throw new Error("SCRIPT_EXPORT: forbidden executable field");
  }
  return {
    package_key: packageKey,
    kind: "script",
    name: input.flow.name,
    version: input.version,
    schema_version: 1,
    ...(input.description ? { description: input.description } : {}),
    manifest,
    dependencies: [],
    runtime_compatibility: { runner_min: runnerMin },
    ...(input.flow.actionTagKey ? { action_tag_key: input.flow.actionTagKey } : {}),
    ...(input.flow.scriptRequestId ? { script_request_id: input.flow.scriptRequestId } : {}),
  };
}

/**
 * Catalog / status inspection — 0-step and missing-step Scripts are listed as incomplete.
 * Does not publish and does not throw for incompleteness.
 */
export function buildScriptCatalogSnapshot(input: ScriptExportInput): ScriptCatalogSnapshot {
  const reasons: string[] = [];
  if (!RELEASE_VERSION.test(input.version)) {
    reasons.push("invalid_version");
  }
  let package_key = input.flow.id;
  try {
    package_key = packageKeyFor(input.flow, input.packageKey);
  } catch {
    reasons.push("invalid_package_key");
    package_key = input.flow.id
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, ".")
      .replace(/^\.+|\.+$/g, "") || "invalid.script";
  }

  const { stepPayloads, missing, invalid } = mapStepPayloads(input.flow, input.steps);
  const health_warnings: string[] = [];
  for (const m of missing) reasons.push(`missing_step:${m}`);
  // Match-To/OCR gaps are Step Health warnings — payloads still ship as authored.
  for (const inv of invalid) health_warnings.push(`invalid_step:${inv}`);
  if (stepPayloads.length === 0 &&
      !(input.flow.resultType === "collection" && input.flow.collectionType === "known_post_v1")) reasons.push("steps_required");
  if (input.flow.resultType === "collection" && !input.flow.collectionType?.trim()) {
    reasons.push("collection_type_required");
  }

  const version = RELEASE_VERSION.test(input.version) ? input.version : "0.0.0";
  const softInput = { ...input, version };
  let body: ScriptPublishBody;
  try {
    body = assembleBody(softInput, stepPayloads);
    body = { ...body, package_key };
  } catch (e) {
    reasons.push(String((e as Error).message || e));
    body = {
      package_key,
      kind: "script",
      name: input.flow.name,
      version,
      schema_version: 1,
      manifest: {
        script_id: input.flow.id,
        variables: [],
        outputs: [],
        steps: [],
        runtime_requirements: { runner_min: "2.0.0" },
        assets: input.assets ?? [],
      },
      dependencies: [],
      runtime_compatibility: { runner_min: "2.0.0" },
    };
  }

  const contentDigest = computeScriptContentDigest(body);
  body.content_digest = contentDigest;
  let publish_body: ScriptPublishBody | null = null;
  try {
    publish_body = assertScriptPublishBody(structuredClone(body));
  } catch {
    publish_body = null;
  }

  const incomplete = reasons.length > 0 || publish_body === null;
  return {
    package_key: body.package_key,
    name: body.name,
    version: body.version,
    content_digest: contentDigest,
    execution_digest: computeExecutionDigest(body.manifest),
    incomplete,
    incomplete_reasons: [...new Set(reasons)],
    health_warnings: [...new Set(health_warnings)],
    publish_body,
    action_tag_key: body.manifest.action_tag_key,
    result_type: body.manifest.result_type,
    collection_type: body.manifest.collection_type,
  };
}

/** Map Scenario/Flow → SEO-OPS Script release (publish path — requires Steps). */
export function buildScriptPublishBody(input: ScriptExportInput): ScriptPublishBody {
  const { flow, steps, version } = input;
  if (!RELEASE_VERSION.test(version)) throw new Error("SCRIPT_EXPORT: invalid version");
  const { stepPayloads, missing } = mapStepPayloads(flow, steps);
  if (missing.length) {
    throw new Error(`SCRIPT_EXPORT: missing step ${missing[0]}`);
  }
  // Invalid Step health (Match-To/OCR gaps, etc.) ships as authored — catalog/sync warn; runtime still validates.
  if (stepPayloads.length === 0 &&
      !(input.flow.resultType === "collection" && input.flow.collectionType === "known_post_v1")) throw new Error("SCRIPT_EXPORT: steps required");
  const body = assembleBody(input, stepPayloads);
  body.content_digest = computeScriptContentDigest(body);
  return body;
}

export function assertScriptPublishBody(body: ScriptPublishBody) {
  if (body.kind !== "script") throw new Error("SCRIPT_EXPORT: kind must be script");
  if (!body.manifest.script_id) throw new Error("SCRIPT_EXPORT: script_id required");
  if (!Array.isArray(body.manifest.variables)) throw new Error("SCRIPT_EXPORT: variables required");
  const knownPost = body.manifest.result_type === "collection" && body.manifest.collection_type === "known_post_v1";
  if (!Array.isArray(body.manifest.steps) || (knownPost ? body.manifest.steps.length !== 0 : body.manifest.steps.length === 0)) {
    throw new Error("SCRIPT_EXPORT: steps required");
  }
  if (body.manifest.result_type && !["status", "collection"].includes(body.manifest.result_type)) {
    throw new Error("SCRIPT_EXPORT: invalid result_type");
  }
  if (body.manifest.result_type === "collection") {
    if (!body.manifest.collection_type || typeof body.manifest.collection_type !== "string" || !body.manifest.collection_type.trim()) {
      throw new Error("SCRIPT_EXPORT: collection_type required when result_type is collection");
    }
  }
  const v = body.manifest.video_demo;
  if (v) {
    if (v.audio !== false || v.desktop_capture !== false) {
      throw new Error("SCRIPT_EXPORT: video demo must be browser-only silent capture");
    }
    if (!v.test_run_id || !v.artifact_ref) throw new Error("SCRIPT_EXPORT: video demo incomplete");
    if (!v.reviewed) throw new Error("SCRIPT_EXPORT: video demo must be reviewed");
    if (!v.thumbnail_ref) throw new Error("SCRIPT_EXPORT: video demo thumbnail required");
  }
  const expectedDigest = computeScriptContentDigest(body);
  if (body.content_digest && body.content_digest.toLowerCase() !== expectedDigest) {
    throw new Error("SCRIPT_EXPORT: content_digest mismatch");
  }
  body.content_digest = expectedDigest;
  return body;
}
