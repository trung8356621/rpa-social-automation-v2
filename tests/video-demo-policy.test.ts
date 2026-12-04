import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Flow, Step } from "../src/shared/contracts.js";
import {
  assertScriptPublishBody,
  buildScriptCatalogSnapshot,
  buildScriptPublishBody,
} from "../src/shared/script-release.js";
import {
  assertDemoBelongsToScript,
  assertExecutionDigestMatches,
  canUseAsScriptDemo,
  hasMissingDemoReason,
} from "../src/shared/video-demo-policy.js";
import { attachVideoDemo, toScriptVideoDemo } from "../src/shared/video-demo.js";
import { planScriptSync } from "../src/shared/script-sync.js";
import { validateScriptSubmission } from "../src/shared/seo-ops-publish.js";
import { labelForStatus, statusFromPlanSides } from "../src/shared/sync-status.js";

const flow: Flow = {
  id: "script-a",
  name: "Script A",
  zoom: 1,
  steps: [{ id: "s1", version: 1 }],
  variables: [],
  defaultPattern: { values: {} },
};

const steps: Step[] = [
  {
    id: "s1",
    version: 1,
    name: "sleep",
    createdAt: "2026-01-01T00:00:00.000Z",
    payload: { action: "SLEEP", timeoutMs: 50 },
  },
];

const caseId = "11111111-1111-1111-1111-111111111111";
const runId = "22222222-2222-2222-2222-222222222222";

function demoFor(scriptId: string, digest: string, version = "1.0.0") {
  return attachVideoDemo({
    scriptId,
    scriptVersion: version,
    caseId,
    testRunId: runId,
    executionDigest: digest,
    sha256: "b".repeat(64),
    thumbnailRef: `${caseId}/${runId}/recording-thumb.jpg`,
    thumbnailSha256: "c".repeat(64),
    reviewed: true,
  });
}

describe("video demo policy", () => {
  it("user-selected demo: any status with playable recording is eligible", () => {
    for (const status of ["PASS", "ACTION_SENT", "BLOCKED", "ERROR", "FAILED", "SKIPPED"] as const) {
      assert.equal(
        canUseAsScriptDemo({
          status,
          runId,
          recordingPath: `${caseId}/${runId}/recording.webm`,
        }).ok,
        true,
        status,
      );
    }
    assert.equal(
      canUseAsScriptDemo({
        status: "PASS",
        runId,
        recordingError: "encoder failed",
      }).ok,
      false,
    );
    assert.equal(
      canUseAsScriptDemo({
        status: "BLOCKED",
        runId,
      }).ok,
      false,
    );
    assert.equal(
      canUseAsScriptDemo({
        status: "ERROR",
        recordingPath: `${caseId}/${runId}/recording.webm`,
      }).ok,
      false,
    );
  });

  it("failed/partial run with video remains attachable; missing video is not", () => {
    assert.equal(
      canUseAsScriptDemo({
        status: "ERROR",
        runId,
        recordingPath: `${caseId}/${runId}/recording.webm`,
      }).ok,
      true,
    );
    const noVideo = canUseAsScriptDemo({
      status: "BLOCKED",
      runId,
    });
    assert.equal(noVideo.ok, false);
    assert.match(noVideo.reason ?? "", /recording incomplete or missing/i);
  });

  it("rejects video from a different Script", () => {
    const probe = buildScriptCatalogSnapshot({ flow, steps, version: "1.0.0", assets: [] });
    const foreign = demoFor("script-b", probe.execution_digest);
    assert.throws(() => assertDemoBelongsToScript(foreign, "script-a"), /different Script/);
  });

  it("rejects stale execution digest", () => {
    const attachment = demoFor("script-a", "a".repeat(64));
    assert.throws(
      () => assertExecutionDigestMatches(attachment, "b".repeat(64)),
      /execution changed/i,
    );
  });

  it("catalog retains the draft and the publish boundary rejects missing_demo", () => {
    const snap = buildScriptCatalogSnapshot({ flow, steps, version: "1.0.0", assets: [] });
    assert.equal(snap.incomplete, false);
    assert.ok(!hasMissingDemoReason(snap.incomplete_reasons));
    assert.ok(snap.publish_body);
    assert.throws(() => validateScriptSubmission({ body: snap.publish_body!, idempotencyKey: "publish" }), /missing_demo/);
  });

  it("valid demo allows publish; missing demo cannot push", () => {
    const probe = buildScriptCatalogSnapshot({ flow, steps, version: "1.0.0", assets: [] });
    const attachment = demoFor(flow.id, probe.execution_digest);
    const demo = toScriptVideoDemo(attachment);
    const ready = buildScriptCatalogSnapshot({
      flow,
      steps,
      version: "1.0.0",
      assets: [],
      videoDemo: demo,
    });
    assert.equal(ready.incomplete, false);
    assert.ok(ready.publish_body);
    assertScriptPublishBody(ready.publish_body!);

    const planReady = planScriptSync(
      [{
        script_id: flow.id,
        package_key: ready.package_key,
        version: ready.version,
        content_digest: ready.content_digest,
        publish_body: ready.publish_body!,
      }],
      [],
    );
    assert.equal(planReady.push_to_remote.length, 1);

    const missing = buildScriptCatalogSnapshot({ flow, steps, version: "1.0.0", assets: [] });
    assert.ok(missing.publish_body);
    assert.throws(() => validateScriptSubmission({ body: missing.publish_body!, idempotencyKey: "publish" }), /missing_demo/);
  });

  it("Registry submission requires a demo while draft structure can be validated", () => {
    const body = buildScriptPublishBody({ flow, steps, version: "1.0.0" });
    assert.doesNotThrow(() => assertScriptPublishBody(body));
    assert.throws(() => validateScriptSubmission({ body, idempotencyKey: "publish" }), /missing_demo/);
  });

  it("UI status Missing demo does not look like sync error", () => {
    assert.equal(labelForStatus("missing_demo"), "Missing demo");
    assert.equal(
      statusFromPlanSides({
        hasLocal: true,
        hasRemote: false,
        sameDigest: false,
        conflict: false,
        localAhead: false,
        remoteAhead: false,
        incomplete: true,
        missingDemo: true,
      }),
      "missing_demo",
    );
  });

  it("browser-only silent capture flags stay false (no profile/cookie packaging)", () => {
    const probe = buildScriptCatalogSnapshot({ flow, steps, version: "1.0.0", assets: [] });
    const demo = toScriptVideoDemo(demoFor(flow.id, probe.execution_digest));
    assert.equal(demo.audio, false);
    assert.equal(demo.desktop_capture, false);
    assert.match(demo.artifact_ref, /recording\.webm$/);
    assert.ok(!/cookie|profile|partition/i.test(JSON.stringify(demo)));
  });
});
