import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Flow, Step } from "../src/shared/contracts.js";
import {
  assertScriptPublishBody,
  buildScriptPublishBody,
  matchToRequiresMissingOcr,
  normalizeImportedVisualTarget,
} from "../src/shared/script-release.js";
import {
  assertNotScreenshot,
  attachVideoDemo,
  toScriptVideoDemo,
} from "../src/shared/video-demo.js";
import { validateScriptSubmission } from "../src/shared/seo-ops-publish.js";
import { importScriptRelease } from "../src/shared/script-sync.js";
import { validatePayload } from "../src/main/storage.js";
import { materializeScriptRelease } from "../src/shared/script-materialize.js";
import { resolvePayload } from "../src/shared/flow-model.js";
import { computeExecutionDigest } from "../src/shared/script-digest.js";

const flow: Flow = {
  id: "facebook-group-post",
  name: "Facebook Group Post",
  zoom: 1,
  steps: [{ id: "s1", version: 1 }],
  variables: [
    { id: "v1", key: "text", type: "text", description: "Body" },
    { id: "v2", key: "group_url", type: "text" },
  ],
};

const steps: Step[] = [
  {
    id: "s1",
    version: 1,
    name: "Type",
    createdAt: "2026-01-01T00:00:00.000Z",
    payload: { action: "CLICK_AND_TYPE", variableId: "v1" },
  },
];

const caseId = "11111111-1111-1111-1111-111111111111";
const runId = "22222222-2222-2222-2222-222222222222";

describe("script-release", () => {
  it("round-trips a known-post Collector package without write actions", () => {
    const readOnly: Flow = {
      ...flow,
      steps: [],
      resultType: "collection",
      collectionType: "known_post_v1",
      variables: [
        { id: "permalink", key: "target_permalink", type: "text" },
        { id: "post", key: "target_post", type: "text" },
      ],
    };
    const body = buildScriptPublishBody({ flow: readOnly, steps: [], version: "1", packageKey: "qa.known_post" });
    assertScriptPublishBody(body);
    assert.deepEqual(body.manifest.steps, []);
    assert.notEqual(computeExecutionDigest(body.manifest), computeExecutionDigest({ ...body.manifest, collection_type: "other" }));
    const restored = materializeScriptRelease({ release: { package_key: body.package_key, manifest: body.manifest } });
    assert.ok(restored.ok);
    assert.equal(restored.flow.collectionType, "known_post_v1");
    assert.throws(() => buildScriptPublishBody({
      flow: { ...readOnly, steps: flow.steps }, steps, version: "1", packageKey: "qa.known_post",
    }), /read-only/);
  });

  it("round-trips scoped writes, includes identity in the digest and binds Test Lab values", () => {
    const scopedFlow: Flow = { ...flow, defaultPattern: { values: {
      v1: "Test comment", v2: "http://127.0.0.1:18844/posts/p1",
    } } };
    const scoped: Step = { ...steps[0], payload: { ...steps[0].payload,
      target: { asset: "editor.png", roi: { x: 0, y: 0, width: 20, height: 12 } },
      writeIdentity: { version: 1, permalink: { variable: "group_url" }, postId: "p1", parentId: null },
    } };
    const build = (step: Step) => buildScriptPublishBody({
      flow: scopedFlow, steps: [step], version: "1", packageKey: "qa.identity",
    });
    const body = build(scoped);
    const manifestStep = body.manifest.steps[0];
    assert.equal(manifestStep.action, "CLICK_AND_TYPE_SCOPED");
    assert.deepEqual(manifestStep.writeIdentity, scoped.payload.writeIdentity);
    const result = materializeScriptRelease({ release: { package_key: "qa.identity", manifest: body.manifest } });
    assert.ok(result.ok);
    assert.deepEqual(result.steps[0].payload.writeIdentity, scoped.payload.writeIdentity);
    assert.deepEqual(materializeScriptRelease({ release: { package_key: "qa.identity",
      manifest: { ...body.manifest, steps: [{ ...manifestStep, target: "invalid-asset" }] },
    } }), { ok: false, reason: "invalid_payload" });
    assert.equal(resolvePayload(result.steps[0].payload, scopedFlow).writeIdentity?.permalink,
      "http://127.0.0.1:18844/posts/p1");
    const changed = build({ ...scoped, payload: { ...scoped.payload, writeIdentity: {
      version: 1, permalink: { variable: "group_url" }, postId: "p2", parentId: null,
    } } });
    assert.notEqual(computeExecutionDigest(changed.manifest), computeExecutionDigest(body.manifest));
  });

  it("preserves SLEEP sleepMs and SCROLL deltaY in publish body", () => {
    const sleepStep: Step = {
      id: "sleep-1",
      version: 1,
      name: "Settle media previews",
      createdAt: "2026-01-01T00:00:00.000Z",
      payload: { action: "SLEEP", sleepMs: 2500, timeoutMs: 5000 },
    };
    const scrollStep: Step = {
      id: "scroll-1",
      version: 1,
      name: "Reveal publish actions",
      createdAt: "2026-01-01T00:00:00.000Z",
      payload: { action: "SCROLL", deltaY: 420, timeoutMs: 5000 },
    };
    const body = buildScriptPublishBody({
      flow: {
        ...flow,
        id: "gallery-sleep-contract",
        variables: [],
        steps: [
          { id: sleepStep.id, version: 1 },
          { id: scrollStep.id, version: 1 },
        ],
      },
      steps: [sleepStep, scrollStep],
      version: "1",
      packageKey: "qa.sandbox.gallery.sleep.contract",
    });
    const sleep = body.manifest.steps.find((s: { action?: string }) => s.action === "SLEEP");
    const scroll = body.manifest.steps.find((s: { action?: string }) => s.action === "SCROLL");
    assert.equal(sleep?.sleepMs, 2500);
    assert.equal(sleep?.timeoutMs, 5000);
    assert.equal(scroll?.deltaY, 420);
  });

  it("exports only a single Recovery runtime click as a compatible Handler", () => {
    const payload = { action: "CLICK_TARGET", targetSource: "recovery_runtime" } as const;
    validatePayload(payload);
    const input = {
      flow: { ...flow, id: "dismiss-modal", variables: [] },
      steps: [{ ...steps[0], payload }],
      version: "1",
    };
    const body = buildScriptPublishBody(input);
    assert.equal(body.manifest.runtime_contract, "recovery_handler_v1");
    assert.equal(body.manifest.steps[0].targetSource, "recovery_runtime");
    assert.equal(body.manifest.steps[0].target, "click_coordinates");
    assert.throws(() => buildScriptPublishBody({ ...input, flow: { ...input.flow, variables: flow.variables } }), /Recovery Handler/);
  });
  it("builds SEO-OPS script publish body from scenario", () => {
    const attachment = attachVideoDemo({
      scriptId: flow.id,
      scriptVersion: "1.0.0",
      caseId,
      testRunId: runId,
      executionDigest: "a".repeat(64),
      sha256: "b".repeat(64),
      thumbnailRef: `${caseId}/${runId}/recording-thumb.jpg`,
      thumbnailSha256: "c".repeat(64),
      reviewed: true,
    });
    const body = buildScriptPublishBody({
      flow,
      steps,
      version: "1.0.0",
      packageKey: "facebook.group.post.script",
      videoDemo: toScriptVideoDemo(attachment),
    });
    assert.equal(body.kind, "script");
    assert.equal(body.manifest.script_id, "facebook-group-post");
    assert.equal(body.manifest.variables.length, 2);
    assert.equal(body.manifest.variables[0].id, "v1");
    assert.equal(body.manifest.steps[0].variable_key, "text");
    assert.equal(body.manifest.steps[0].variableId, "v1");
    assert.match(body.content_digest ?? "", /^[a-f0-9]{64}$/);
    assertScriptPublishBody(body);
  });

  it("attaches reviewed video demo metadata", () => {
    const attachment = attachVideoDemo({
      scriptId: flow.id,
      scriptVersion: "1.0.0",
      caseId,
      testRunId: runId,
      executionDigest: "a".repeat(64),
      sha256: "b".repeat(64),
      thumbnailRef: `${caseId}/${runId}/recording-thumb.jpg`,
      reviewed: true,
    });
    const demo = toScriptVideoDemo(attachment);
    const body = buildScriptPublishBody({
      flow,
      steps,
      version: "1.0.0",
      packageKey: "facebook.group.post.script",
      videoDemo: demo,
    });
    assert.equal(body.manifest.video_demo?.test_run_id, attachment.testRunId);
    assert.equal(body.manifest.video_demo?.audio, false);
    assert.equal(body.manifest.video_demo?.desktop_capture, false);
    validateScriptSubmission({ body, idempotencyKey: "k1" });
  });

  it("rejects screenshot paths as video demos", () => {
    assert.throws(() => assertNotScreenshot("case/run/final.png"));
    assert.doesNotThrow(() => assertNotScreenshot("case/run/recording.webm"));
  });

  it("requires review before video demo on release", () => {
    const attachment = attachVideoDemo({
      scriptId: flow.id,
      scriptVersion: "1.0.0",
      caseId,
      testRunId: runId,
      executionDigest: "a".repeat(64),
      thumbnailRef: `${caseId}/${runId}/recording-thumb.jpg`,
      reviewed: false,
    });
    assert.throws(() => toScriptVideoDemo(attachment));
  });

  it("exports OCR + execution fields and rejects Match To without OCR (no silent none)", () => {
    const ocr = {
      confirmed: true as const,
      language: "vie+eng" as const,
      kind: "line" as const,
      text: "@ Bạn viết gì đi...",
      confidence: 88,
      bbox: { x: 18, y: 16, width: 168, height: 41 },
    };
    const clickFlow: Flow = {
      ...flow,
      steps: [{ id: "c1", version: 12 }],
      variables: [],
    };
    const clickSteps: Step[] = [
      {
        id: "c1",
        version: 12,
        name: "CLICK_TARGET",
        createdAt: "2026-10-22T09:15:33.747Z",
        payload: {
          action: "CLICK_TARGET",
          method: "auto",
          threshold: 0.96,
          timeoutMs: 3000,
          target: {
            asset: "17ddecd0-1e09-4198-a20a-171b8ff0d080.png",
            roi: { x: 164, y: 177, width: 685, height: 132 },
            matchTo: "top",
            ocr,
          },
        },
      },
    ];
    const attachment = attachVideoDemo({
      scriptId: clickFlow.id,
      scriptVersion: "1.0.0",
      caseId,
      testRunId: runId,
      executionDigest: "a".repeat(64),
      sha256: "b".repeat(64),
      thumbnailRef: `${caseId}/${runId}/recording-thumb.jpg`,
      thumbnailSha256: "c".repeat(64),
      reviewed: true,
    });
    const body = buildScriptPublishBody({
      flow: clickFlow,
      steps: clickSteps,
      version: "1.0.0",
      packageKey: "facebook.group.post.script",
      videoDemo: toScriptVideoDemo(attachment),
    });
    const exportedStep = body.manifest.steps[0];
    const exported = exportedStep.target as Record<string, unknown>;
    assert.equal(exported.matchTo, "top");
    assert.deepEqual(exported.ocr, ocr);
    assert.equal(exportedStep.method, "auto");
    assert.equal(exportedStep.threshold, 0.96);
    assert.equal(exportedStep.timeoutMs, 3000);

    const restored = normalizeImportedVisualTarget(exported);
    assert.equal(restored.ok, true);
    if (restored.ok) {
      assert.equal(restored.target.matchTo, "top");
      assert.deepEqual(restored.target.ocr, ocr);
      validatePayload({
        action: "CLICK_TARGET",
        method: "auto",
        threshold: 0.96,
        timeoutMs: 3000,
        target: restored.target,
      });
    }

    const brokenTarget = {
      asset: "17ddecd0-1e09-4198-a20a-171b8ff0d080.png",
      roi: { x: 164, y: 177, width: 685, height: 132 },
      matchTo: "top",
    };
    assert.equal(matchToRequiresMissingOcr(brokenTarget), true);
    const rejected = normalizeImportedVisualTarget(brokenTarget);
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.code, "invalid_payload");
    // No successful target with matchTo rewritten to none.
    assert.equal("target" in rejected, false);

    const badRelease = importScriptRelease({
      package_key: "legacy.broken",
      name: "Broken",
      version: "1.0.0",
      content_digest: "d".repeat(64),
      manifest: {
        script_id: "legacy-broken",
        variables: [],
        steps: [
          {
            id: "c1",
            version: 12,
            action: "CLICK_TARGET",
            target: brokenTarget,
          },
        ],
        assets: [
          {
            path: "17ddecd0-1e09-4198-a20a-171b8ff0d080.png",
            sha256: "a".repeat(64),
            kind: "roi",
          },
        ],
      },
    });
    assert.equal(badRelease.incomplete, true);
    assert.equal(badRelease.ready_to_execute, false);
    assert.ok(badRelease.incomplete_reasons.includes("invalid_payload"));
    assert.equal(badRelease.flowPayload, null);

    assert.throws(
      () =>
        validatePayload({
          action: "CLICK_TARGET",
          target: brokenTarget as never,
        }),
      /Match To cần OCR đã xác nhận/,
    );
  });
});
