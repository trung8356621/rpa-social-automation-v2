import {
  beginTestRunLog,
  endTestRunLog,
  logMainError,
  logMainEvent,
  logTestBoundary,
} from "./main-error-log.js";
import { resolvePayload } from "../shared/flow-model.js";
import { validatePayload } from "./storage.js";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Flow, Payload, Result, ExecutionStart, ExecutionDetails, Rect, Step } from "../shared/contracts.js";
import { BrowserCore, InputFocusNotSettled, InputNotReady } from "./browser-core.js";
import { Store } from "./storage.js";
import { localOcr, type OcrEngine } from "./ocr.js";
import { advanceOcrSearch, clearOcrSearch } from "./ocr-match-scroll.js";
import { normalizeTargetText, resolveVisualTarget, TargetNotConfident, OcrNotFound, OcrTechnicalError } from "./target-resolver.js";
import { uploadPreflightError, UploadError } from "./upload-files.js";
import { effectiveMatchTo, matchToLabel, matchToLogLabel } from "../shared/match-to.js";
import { quickTag, QuickTagBlocked } from "./quick-tag.js";
import { assertVisualEnvironment } from "../shared/visual-environment.js";
import { snapshotNetworkSettings, type NetworkRunSettings } from "../shared/network-mode.js";
type TestLogScope = { runId: string; batchRunId?: string; ocrPasses: number; scrolls: number; network: NetworkRunSettings };
export class Runtime {
  busy = false;
  private latestRuns = new Set<string>();
  private batch?: TestLogScope & { status: string };
  private batchFlow?: Flow;
  private batchSteps?: Step[];
  private lookupStep(id: string, version: number) {
    if (!this.batchSteps) return this.store.step(id, version);
    const step = this.batchSteps.find(s => s.id === id && s.version === version);
    if (!step) throw new Error("Snapshot Step/version not found.");
    return step;
  }
  startPlayAllLog(
    flow?: Flow,
    snapshotSteps?: Step[],
    options?: { runId?: string; openLog?: boolean },
  ) {
    if (this.busy || this.batch) throw new Error("Đang có lượt chạy.");
    const runId = options?.runId ?? randomUUID();
    const openLog = options?.openLog !== false;
    if (openLog) {
      beginTestRunLog(runId, "Play All");
      logTestBoundary(this.runDir, "START", {
        runId,
        label: "Play All",
        status: "STARTED",
      });
    }
    this.batch = { runId, ocrPasses: 0, scrolls: 0, status: "STARTED",
      network: snapshotNetworkSettings(this.store.networkSettings()) };
    this.batchSteps = snapshotSteps ? structuredClone(snapshotSteps) : undefined;
    this.batchFlow = flow ? structuredClone(flow) : undefined;
    return this.batch.runId;
  }
  endPlayAllLog(runId: string, failed = false) {
    if (!this.batch || this.batch.runId !== runId) throw new Error("Play All log runId không khớp.");
    // Always release batch ownership — a stuck busy flag must not block Run Again after BLOCKED.
    const batch = this.batch;
    const busyDuringEnd = this.busy;
    this.busy = false;
    this.batch = undefined;
    this.batchFlow = undefined;
    this.batchSteps = undefined;
    const status = failed
      ? "FAILED"
      : batch.status === "STARTED"
        ? "COMPLETED"
        : batch.status;
    try {
      logTestBoundary(this.runDir, "END", {
        ...batch,
        label: "Play All",
        status,
        ...(busyDuringEnd ? { recoveredBusy: true } : {}),
      });
    } finally {
      endTestRunLog(runId);
    }
  }

  /** Defensive cleanup when a Test Case / Play All ends abnormally. */
  releaseExecutionLock(batchRunId?: string) {
    this.busy = false;
    if (!batchRunId || this.batch?.runId === batchRunId) {
      this.batch = undefined;
      this.batchFlow = undefined;
      this.batchSteps = undefined;
    }
  }
  playAllNetwork(runId: string): NetworkRunSettings {
    if (!this.batch || this.batch.runId !== runId) throw new Error("Play All log runId không khớp.");
    return this.batch.network;
  }
  constructor(
    readonly browser: BrowserCore,
    readonly store: Store,
    readonly assetDir: string,
    readonly runDir: string,
    readonly ocr: OcrEngine = localOcr,
    readonly onClick?: (x: number, y: number) => void,
    readonly onExecution?: (execution: ExecutionStart) => void,
  ) {}
  private executionStart(payload: Payload, stepId: string, version: number, overrideId?: string): ExecutionStart {
    const matchTo = effectiveMatchTo(payload);
    return { stepId, version, overrideId, matchTo,
      ...(payload.action === "SLEEP" ? { sleepMs: payload.sleepMs } : {}),
      pipeline: payload.action === "SLEEP" ? "sleep" : payload.action === "QUICK_TAG" ? "quick-tag-position" : matchTo === "none" ? "auto-roi" : "ocr-viewport" };
  }
  async test(
    stepId: string,
    version: number,
    overrideId?: string,
    batchRunId?: string,
  ): Promise<Result[]> {
    return this.testRequests([{ stepId, version, overrideId }], 0, batchRunId);
  }
  async testPair(
    firstId: string,
    secondId: string,
    delayMs: number,
  ): Promise<Result[]> {
    const flow = this.store.flow();
    const index = flow?.steps.findIndex((s) => s.id === firstId) ?? -1;
    if (
      !flow ||
      index < 0 ||
      flow.steps[index + 1]?.id !== secondId ||
      !Number.isInteger(delayMs) ||
      delayMs < 0 ||
      delayMs > 10000
    )
      throw new Error(
        "Cần hai Step Base liên tiếp trong flow, delay 0–10000ms.",
      );
    const first = flow.steps[index],
      second = flow.steps[index + 1];
    if (
      this.store.step(first.id, first.version).payload.action !==
        "CLICK_TARGET" ||
      this.store.step(second.id, second.version).payload.action !== "TYPE_ONLY"
    )
      throw new Error("Cặp test chỉ hỗ trợ CLICK_TARGET → TYPE_ONLY đã lưu.");
    return this.testRequests(
      [
        { stepId: first.id, version: first.version },
        { stepId: second.id, version: second.version },
      ],
      delayMs,
    );
  }
  private async testRequests(
    requests: { stepId: string; version: number; overrideId?: string }[],
    delayMs = 0,
    batchRunId?: string,
  ): Promise<Result[]> {
    const network = batchRunId ? this.playAllNetwork(batchRunId) : snapshotNetworkSettings(this.store.networkSettings());
    const scope: TestLogScope = { runId: randomUUID(), batchRunId, ocrPasses: 0, scrolls: 0, network };
    const label = requests.map(request => {
      let matchLabel = "unknown";
      try {
        const payload = request.overrideId
          ? this.store.overrides().find(o => o.id === request.overrideId)?.segment[0]
          : this.lookupStep(request.stepId,request.version).payload;
        matchLabel = matchToLogLabel(payload);
      } catch { /* Invalid versions still receive a paired boundary and validation error. */ }
      return `Step ${request.stepId} | v${request.version} | Match To ${matchLabel}`;
    }).join(" → ");
    const ownsLog = !batchRunId;
    if (ownsLog) beginTestRunLog(scope.runId, label);
    let status = "FAILED";
    logTestBoundary(this.runDir, "START", { runId: scope.runId, batchRunId: scope.batchRunId, label, status: "STARTED" });
    try {
      if ((batchRunId && this.batch?.runId !== batchRunId) || (this.batch && !batchRunId))
        throw new Error("Play All log runId không khớp.");
      const results = await this.runRequests(requests, delayMs, scope);
      status = results.find(result => !result.ok)?.status ?? results.at(-1)?.status ?? "FAILED";
      return results;
    } catch (error) {
      status = /Viewport|Zoom|variable|không thuộc flow|không hợp lệ|Invalid Step|Match To|orphan Variable|thiếu OCR|Ghim version|→ Step /i.test(error instanceof Error ? error.message : String(error)) ? "BLOCKED" : "FAILED";
      logMainError(this.runDir, "test-error", error, {
        runId: scope.runId,
        batchRunId: scope.batchRunId,
        label,
        status,
      });
      throw error;
    } finally {
      logTestBoundary(this.runDir, "END", { runId: scope.runId, batchRunId: scope.batchRunId, label, status, ocrPasses: scope.ocrPasses, scrolls: scope.scrolls });
      if (this.batch && this.batch.runId === batchRunId) {
        this.batch.ocrPasses += scope.ocrPasses;
        this.batch.scrolls += scope.scrolls;
        if (!["ACTION_SENT", "VERIFIED"].includes(status)) this.batch.status = status;
      }
      if (ownsLog) endTestRunLog(scope.runId);
    }
  }
  private async runRequests(
    requests: { stepId: string; version: number; overrideId?: string }[],
    delayMs: number,
    scope: TestLogScope,
  ): Promise<Result[]> {
    if (this.busy) throw new Error("Đang có một tác vụ chạy.");
    this.latestRuns.clear();
    // Test Case values are scoped to this batch; never write them to Default Pattern.
    const flow = scope.batchRunId ? this.batchFlow ?? this.store.flow() : this.store.flow();
    if (
      !flow ||
      requests.some((r) => !flow.steps.some((s) => s.id === r.stepId))
    )
      throw new Error("Step không thuộc flow.");
    if (flow.zoom !== this.browser.zoom)
      throw new Error("Zoom flow không khớp browser.");
    const plans = requests.map(({ stepId, version, overrideId }) => {
      this.store.assertStepExecutable(stepId, version, flow);
      const step = this.lookupStep(stepId, version);
      const override = overrideId
        ? this.store.overrides().find((o) => o.id === overrideId)
        : undefined;
      if (
        overrideId &&
        (!override ||
          override.stepId !== stepId ||
          override.baseVersion !== version)
      )
        throw new Error(
          "Override khác Base version; cần test lại/tạo override mới.",
        );
      return {
        stepId,
        version,
        overrideId,
        payloads: (override?.segment || [step.payload]).map((p) => {
          const resolved: Payload = p.action === "SLEEP"
            ? {
                action: "SLEEP",
                // Prefer authored step duration so package/Test Lab identity match;
                // fall back to network-mode delay only when sleepMs was never set.
                sleepMs:
                  typeof p.sleepMs === "number" && Number.isFinite(p.sleepMs) && p.sleepMs > 0
                    ? p.sleepMs
                    : scope.network.sleepDelayMs,
              }
            : resolvePayload(p, flow);
          validatePayload(resolved);
          return resolved;
        }),
        source: override ? ("override" as const) : ("base" as const),
      };
    });
    // Read-only upload preflight happens before capture, matching, scrolling,
    // clicking, or opening a file chooser.
    for (const plan of plans) for (const payload of plan.payloads) {
      if (payload.action !== "UPLOAD_FILE") continue;
      const error = await uploadPreflightError(payload, flow, plan.stepId, plan.version);
      if (error) {
        logMainError(this.runDir, "upload-preflight", new Error(error.details?.join("; ") || error.message), { runId: scope.runId, batchRunId: scope.batchRunId, ...error });
        return [{ id: randomUUID(), ok: false, status: "BLOCKED", action: payload.action,
          message: error.message, error, source: plan.source, stepId: plan.stepId,
          version: plan.version, flowId: flow.id, overrideId: plan.overrideId, clickSent: false }];
      }
    }
    // Width changes reflow page content. Refuse the entire plan before any capture,
    // click, file chooser or input; legacy targets retain their original 1024 viewport.
    const first = plans[0];
    if (first?.payloads[0]) this.onExecution?.(this.executionStart(first.payloads[0], first.stepId, first.version, first.overrideId));
    for (const plan of plans)
      for (const payload of plan.payloads) {
        try {
          assertVisualEnvironment(payload, flow.zoom, {
            width: this.browser.bounds.width,
            height: this.browser.bounds.height,
            zoom: this.browser.zoom,
          });
        } catch (error) {
          logMainError(this.runDir, "preflight", error, {
            runId: scope.runId,
            batchRunId: scope.batchRunId,
            ...this.executionStart(payload, plan.stepId, plan.version, plan.overrideId),
            ocrPasses: 0, scrolls: 0, stopReason: "VIEWPORT_MISMATCH", viewport: this.browser.bounds,
          });
          throw error;
        }
      }
    this.busy = true;
    this.latestRuns.clear();
    try {
      const results: Result[] = [];
      for (let i = 0; i < plans.length; i++) {
        const { stepId, version, overrideId, payloads, source } = plans[i];
        if (i && delayMs) await new Promise((r) => setTimeout(r, delayMs));
        for (const payload of payloads) {
          const result = await this.execute(
            payload,
            stepId,
            version,
            source,
            overrideId,
            scope,
          );
          results.push(result);
          this.latestRuns.add(result.id);
          if (!result.ok) return results;
        }
      }
      return results;
    } finally {
      this.busy = false;
    }
  }
  async review(
    runId: string,
    verdict: "correct" | "incorrect",
    previewConfirmed = false,
  ): Promise<Result> {
    if (this.busy) throw new Error("Đang test; đợi tác vụ kết thúc.");
    if (
      !["correct", "incorrect"].includes(verdict) ||
      !this.latestRuns.has(runId)
    )
      throw new Error("Chỉ xác nhận lần test mới nhất trong phiên hiện tại.");
    const row = this.store.db
      .prepare("SELECT payload FROM runs WHERE id=?")
      .get(runId) as { payload: string } | undefined;
    if (!row) throw new Error("Không tìm thấy lần test.");
    const result: Result = JSON.parse(row.payload);
    const flow = this.store.flow();
    if (
      !["CLICK_TARGET", "CLICK_AND_TYPE", "UPLOAD_FILE", "TYPE_ONLY"].includes(
        result.action,
      ) ||
      result.status !== "ACTION_SENT" ||
      result.review ||
      !flow ||
      result.flowId !== flow.id ||
      !flow.steps.some(
        (s) => s.id === result.stepId && s.version === result.version,
      )
    )
      throw new Error(
        "Lần test không còn chờ xác nhận ở flow/version hiện tại; hãy test lại.",
      );
    if (
      result.action === "UPLOAD_FILE" &&
      verdict === "correct" &&
      (previewConfirmed !== true || result.upload?.phase !== "files_selected")
    )
      throw new Error(
        "Cần quan sát đủ thumbnail/preview ảnh thật trước khi xác nhận UPLOAD_FILE; chọn file chưa phải upload thành công.",
      );
    result.review = { verdict, at: new Date().toISOString(), by: "user" };
    result.status = verdict === "correct" ? "VERIFIED" : "REJECTED";
    result.ok = verdict === "correct";
    if (result.upload && verdict === "correct")
      result.upload.preview = "confirmed_by_user";
    result.message =
      verdict === "correct"
        ? result.action === "UPLOAD_FILE"
          ? "Người dùng xác nhận đủ thumbnail/preview ảnh thật trong composer. Chưa Publish."
          : "Người dùng đã quan sát browser và xác nhận kết quả đúng cho Step này."
        : "Người dùng xác nhận kết quả sai. Base được giữ nguyên; lưu Redesign để tạo version mới.";
    this.busy = true;
    try {
      await writeFile(
        path.join(this.runDir, `${result.id}.json`),
        JSON.stringify(result, null, 2),
      );
      this.store.db
        .prepare("UPDATE runs SET payload=? WHERE id=?")
        .run(JSON.stringify(result), runId);
      return result;
    } finally {
      this.busy = false;
    }
  }
  private async execute(
    payload: Payload,
    stepId: string,
    version: number,
    source: "base" | "override",
    overrideId: string | undefined,
    scope: TestLogScope,
  ): Promise<Result> {
    // Screenshot capture can disturb native focus on this Electron/Windows build.
    // Focus-sensitive input runs first without a pre-capture or any refocus.
    const execution: ExecutionDetails = { ...this.executionStart(payload, stepId, version, overrideId),
      runId: randomUUID(), testRunId: scope.runId, batchRunId: scope.batchRunId, ocrPasses: 0, scrolls: 0, stopReason: "STARTED", network: scope.network };
    this.onExecution?.(execution);
    logMainEvent(this.runDir, "execution-start", {
      ...execution,
      action: payload.action,
      viewport: {
        width: this.browser.bounds.width,
        height: this.browser.bounds.height,
        zoom: this.browser.zoom,
      },
    });
    let before: Result["before"];
    let afterQuickTag: Result["after"];
    let status: Result["status"] = "FAILED",
      message = "Input đã gửi; cần VERIFY riêng để xác nhận nghiệp vụ.",
      match: Result["match"],
      input: Result["input"];
    let resolution: Result["resolution"];
    let clickSent = false;
    let networkHint: string | undefined;
    const pageWasLoading = this.browser.view.webContents.isLoading();
    let upload: Result["upload"] =
      payload.action === "UPLOAD_FILE"
        ? {
            transport: "cdp-file-chooser",
            fileCount: payload.files?.length ?? 0,
            assignedCount: 0,
            phase: "waiting_chooser",
            preview: "unverified",
          }
        : undefined;
    try {
      before = ["TYPE_ONLY", "SCROLL", "SLEEP"].includes(payload.action) ? undefined : await this.browser.capture();
      if (payload.action === "SLEEP") {
        const startedAt = Date.now();
        logMainEvent(this.runDir, "sleep-start", { ...execution, sleepMs: payload.sleepMs });
        await new Promise(resolve => setTimeout(resolve, payload.sleepMs!));
        const elapsedMs = Date.now() - startedAt;
        logMainEvent(this.runDir, "sleep-end", { ...execution, sleepMs: payload.sleepMs, elapsedMs });
        status = "VERIFIED";
        message = `SLEEP: đã chờ ${payload.sleepMs}ms (thực tế ${elapsedMs}ms).`;
      } else if (payload.action === "QUICK_TAG") {
        const template = await readFile(path.join(this.assetDir, payload.target!.asset));
        afterQuickTag = await quickTag(this.browser, payload, before!, template, (x, y) => {
          this.browser.click(x, y);
          this.onClick?.(x, y);
          clickSent = true;
        }, details => logMainEvent(this.runDir, "quick-tag", { ...execution, ...details }));
        status = "ACTION_SENT";
        message = `QUICK_TAG: đã gửi ${payload.quickTagCount} click theo vị trí và quan sát hàng đầu thay đổi. Không xác minh danh tính; cần kiểm tra thủ công.`;
      } else if (payload.action === "TYPE_ONLY") {
        input = await this.browser.typeOnly(payload.text!, payload.inputMethod);
        message = `Đã gửi ${input.method === "clipboard" ? "clipboard paste" : "native text + phím Shift+Enter"}; caret chưa được tự kiểm chứng. Quan sát chữ và xác nhận thủ công hoặc VERIFY riêng.${input.warning ? ` ${input.warning}` : ""}`;
        status = "ACTION_SENT";
      } else if (payload.action === "SCROLL") {
        // File chooser / CDP upload can leave WebContents unfocused; wheel scroll
        // still works without keyboard focus (E23 image publish after UPLOAD_FILE).
        this.browser.scroll(payload.deltaY!, undefined, { requireFocus: false });
        status = "ACTION_SENT";
      } else {
        const files =
          payload.action === "UPLOAD_FILE"
            ? payload.files
            : undefined;
        const template = await readFile(
          path.join(this.assetDir, payload.target!.asset),
        );
        const mode = effectiveMatchTo(payload);
        // None uses AUTO in-place; only explicit OCR scan modes may scroll.
        const matchTo = mode === "none" ? undefined : mode;
        const deadline = Date.now() + (matchTo ? 120000
          : payload.action === "WAIT_VERIFY" ? (payload.timeoutMs ?? 3000) : 0);
        let scrolls = 0;
        let reached = false;
        let resetScrolls = 0;
        let recoveryScrolls = 0;
        let recoveryAttempts = 0;
        let recoveryExpected: { x: number; y: number; tolerance: number } | undefined;
        let destinationSettles = 0;
        let candidateTrace: Result["resolution"];
        let candidatePass = 0;
        let searchRegion: Rect | undefined;
        let lastSearchTrace: Result["resolution"];
        let current = before!;
        // Match To: OCR the live viewport first. Only reset+scroll when that miss.
        let pendingScanReset = false;
        if (matchTo) await clearOcrSearch(this.browser.view.webContents);
        try {
          if (matchTo) {
            const scope = await advanceOcrSearch(this.browser.view.webContents, matchTo, this.browser.zoom, false, true);
            searchRegion = scope.searchRegion;
            if (!searchRegion?.width || !searchRegion.height)
              throw new TargetNotConfident("SCAN_RANGE_EMPTY: phạm vi quét không còn hiển thị.");
            pendingScanReset = true;
            logMainEvent(this.runDir, "ocr-scan-start", {
              ...execution,
              viewport: {
                width: this.browser.bounds.width,
                height: this.browser.bounds.height,
                zoom: this.browser.zoom,
              },
              initialScroll: {
                moved: false,
                reached: false,
                reason: "VIEWPORT_FIRST",
                scrollTop: scope.scrollTop,
                scrollHeight: scope.scrollHeight,
                goal: scope.goal,
                searchRegion,
              },
            });
          }
          do {
            try {
              if (matchTo) {
                const scope = await advanceOcrSearch(this.browser.view.webContents, matchTo, this.browser.zoom, false, true);
                searchRegion = scope.searchRegion;
                if (!searchRegion?.width || !searchRegion.height)
                  throw new TargetNotConfident("SCAN_RANGE_EMPTY: phạm vi quét không còn hiển thị.");
              }
              const resolved = await resolveVisualTarget(
                this.browser.captureBuffer(current.id),
                template,
                payload,
                this.ocr,
                searchRegion,
                (event) => {
                  const expected = payload.target?.ocr;
                  if (event.phase === "start") {
                    execution.ocrPasses++;
                    logMainEvent(this.runDir, "ocr-expected", { ...execution, captureId: current.id,
                      expectedText: expected?.text, expectedKind: expected?.kind,
                      normalizedExpected: normalizeTargetText(expected?.text ?? ""), offset: event.offset, searchRegion });
                  } else {
                    logMainEvent(this.runDir, "ocr-raw", { ...execution, captureId: current.id,
                      expectedText: expected?.text, expectedKind: expected?.kind,
                      rawText: event.result!.text, confidence: event.result!.confidence,
                      lines: event.result!.segments.filter(segment => segment.kind === "line"),
                      words: event.result!.segments.filter(segment => segment.kind === "word"), offset: event.offset, searchRegion });
                  }
                },
                (event) => logMainEvent(this.runDir, "image-search", { ...execution, captureId: current.id, ...event }),
              );
              const { resolution: trace, ...position } = resolved;
              if (matchTo && Date.now() >= deadline)
                throw new TargetNotConfident("TIME_LIMIT: Match To hết thời gian tìm OCR; chưa gửi action.", trace);
              if (recoveryExpected && (Math.abs(position.x-recoveryExpected.x) > recoveryExpected.tolerance ||
                  Math.abs(position.y-recoveryExpected.y) > recoveryExpected.tolerance))
                throw new TargetNotConfident("EDGE_RECOVERY_TARGET_CHANGED: OCR sau cuộn không còn cùng mục tiêu; không click.", trace, true);
              match = position;
              resolution = trace;
              logMainEvent(this.runDir, "ocr-pass", { ...execution, outcome: "MATCHED", captureId: current.id, method: position.method, position, context: trace.context, searchRegion });
              if (trace.attempts.some((attempt) => attempt.outcome === "failed"))
                logMainError(this.runDir, "visual-fallback", new Error("Visual/OCR attempt failed; fallback selected"),
                  { stepId, version, action: payload.action, resolution: trace });
              break;
            } catch (error) {
              if (matchTo) {
                // Recoverable OCR outcomes remain distinct while scanning; technical/ambiguous errors stop.
                if (!(error instanceof OcrNotFound)) throw error;
                lastSearchTrace = error.resolution;
                if (error.outcome !== "NOT_FOUND" && (candidateTrace?.ocrOutcome !== "CONTEXT_REJECTED" || error.outcome === "CONTEXT_REJECTED")) {
                  candidateTrace = error.resolution;
                  candidatePass = execution.ocrPasses;
                }
                logMainEvent(this.runDir, "ocr-pass", { ...execution, outcome: error.outcome, captureId: current.id,
                  context: error.resolution?.context, attempts: error.resolution?.attempts, searchRegion, recovery: error.recovery });
                if (Date.now() >= deadline) throw new TargetNotConfident("TIME_LIMIT: hết thời gian quét OCR.", candidateTrace ?? lastSearchTrace);
                if (reached || scrolls >= 40) {
                  // Destination reached with OCR miss ≠ scroll budget exhaustion.
                  const reason = reached && scrolls < 40
                    ? "OCR_TARGET_MISSING_AT_DESTINATION: đã tới đích Match To nhưng OCR không nhận ra chữ mục tiêu."
                    : "SCROLL_LIMIT: hết giới hạn quét OCR.";
                  throw new TargetNotConfident(reason, candidateTrace ?? lastSearchTrace);
                }
                // Do not scan past a recognized edge target. Move it into a safe area,
                // then use a fresh screenshot/OCR/context result, at most twice.
                if (error.recovery || recoveryExpected) {
                  if (recoveryAttempts >= 2)
                    throw new TargetNotConfident(`EDGE_RECOVERY_EXHAUSTED: ${error.outcome}; không click.`, candidateTrace ?? lastSearchTrace);
                  recoveryAttempts++;
                  if (error.recovery) {
                    const box = error.recovery;
                    const x = box.x+box.width/2, y = box.y+box.height/2;
                    if (recoveryExpected && (Math.abs(x-recoveryExpected.x) > recoveryExpected.tolerance ||
                        Math.abs(y-recoveryExpected.y) > recoveryExpected.tolerance))
                      throw new TargetNotConfident("EDGE_RECOVERY_TARGET_CHANGED: ứng viên OCR đã đổi; không click.", lastSearchTrace, true);
                    const progress = await advanceOcrSearch(this.browser.view.webContents, matchTo, this.browser.zoom, false, false, y);
                    if (progress.moved) recoveryScrolls++;
                    reached = progress.reached;
                    execution.scrolls = resetScrolls+scrolls+recoveryScrolls;
                    recoveryExpected = { x, y: y-(progress.deltaYDip ?? 0), tolerance: Math.max(32,box.height) };
                    logMainEvent(this.runDir, "ocr-edge-recovery", { ...execution, recoveryAttempts, candidate: box, ...progress });
                  } else {
                    logMainEvent(this.runDir, "ocr-edge-recheck", { ...execution, recoveryAttempts, outcome: error.outcome });
                  }
                  await new Promise(resolve => setTimeout(resolve,250));
                  current = await this.browser.capture();
                  continue;
                }
                if (pendingScanReset) {
                  pendingScanReset = false;
                  const reset = await advanceOcrSearch(this.browser.view.webContents, matchTo, this.browser.zoom, true);
                  if (reset.moved) resetScrolls = 1;
                  execution.scrolls = resetScrolls + scrolls + recoveryScrolls;
                  logMainEvent(this.runDir, "ocr-scan-reset", { ...execution, initialScroll: reset });
                  if (reset.moved) {
                    await new Promise(resolve => setTimeout(resolve, 250));
                    current = await this.browser.capture();
                    continue;
                  }
                  // Already at scan origin — fall through to forward Match To scroll.
                }
              } else {
                if (!(error instanceof TargetNotConfident) || Date.now() >= deadline) throw error;
              }
            }
            if (matchTo) {
              const progress = await advanceOcrSearch(this.browser.view.webContents, matchTo, this.browser.zoom);
              reached = progress.reached;
              if (progress.moved) scrolls++;
              execution.scrolls = scrolls + resetScrolls + recoveryScrolls;
              logMainEvent(this.runDir, "ocr-scroll", { ...execution, ...progress });
              if (!progress.moved) {
                if (progress.reason === "DESTINATION_REACHED" && destinationSettles < 1 && Date.now() < deadline) {
                  destinationSettles++;
                  logMainEvent(this.runDir,"ocr-destination-settle", { ...execution, ...progress });
                  await new Promise(resolve => setTimeout(resolve,250));
                  current = await this.browser.capture();
                  continue;
                }
                const stopCode = progress.reason === "DESTINATION_REACHED"
                  ? "OCR_TARGET_MISSING_AT_DESTINATION"
                  : (progress.reason ?? "SCROLL_STALLED");
                throw new TargetNotConfident(`${stopCode}: lastOCR=${lastSearchTrace?.ocrOutcome ?? "NOT_FOUND"}; bestCandidate=${candidateTrace?.ocrOutcome ?? "NOT_FOUND"}@OCR${candidatePass}; chưa gửi action.`, candidateTrace ?? lastSearchTrace);
              }
            }
            await new Promise((r) => setTimeout(r, matchTo ? 250 : 200));
            current = await this.browser.capture();
          } while (true);
        } finally {
          if (matchTo) await clearOcrSearch(this.browser.view.webContents);
        }
        if (payload.action === "UPLOAD_FILE") {
          upload = await this.browser.uploadFiles(files!, () => {
            logMainEvent(this.runDir, "click", { ...execution, x: match!.x, y: match!.y });
            this.browser.click(match!.x, match!.y);
            this.onClick?.(match!.x, match!.y);
            clickSent = true;
          });
          status = "ACTION_SENT";
        } else if (
          ["CLICK_TARGET", "CLICK_AND_TYPE"].includes(payload.action)
        ) {
          logMainEvent(this.runDir, "click", { ...execution, x: match.x, y: match.y });
          const focusBefore =
            payload.action === "CLICK_AND_TYPE"
              ? await this.browser.activeElementMeta()
              : undefined;
          const clickEditable = focusBefore
            ? await this.browser.activeElementMeta({ x: match.x, y: match.y })
            : undefined;
          if (payload.writeIdentity !== undefined)
            await this.browser.verifyWriteIdentity(payload.writeIdentity, payload.action, match.x, match.y);
          this.browser.click(match.x, match.y);
          this.onClick?.(match.x, match.y);
          clickSent = true;
          if (payload.action === "CLICK_AND_TYPE") {
            const settle = await this.browser.settleFocusAfterClickForType(
              focusBefore!,
              undefined,
              clickEditable?.editable ? clickEditable : undefined,
            );
            logMainEvent(this.runDir, "click-type-settle", {
              ...execution,
              settled: settle.settled,
              changed: settle.changed,
              tag: settle.tag,
              elapsedMs: settle.elapsedMs,
            });
            if (!settle.settled)
              throw new InputFocusNotSettled({
                settled: false,
                changed: settle.changed,
                tag: settle.tag,
                elapsedMs: settle.elapsedMs,
              });
            if (payload.writeIdentity !== undefined)
              await this.browser.verifyWriteIdentity(payload.writeIdentity, payload.action, match.x, match.y, true);
            input = await this.browser.typeOnly(
              payload.text!,
              payload.inputMethod,
            );
          }
          status = "ACTION_SENT";
        } else status = "VERIFIED";
        message =
          payload.action === "UPLOAD_FILE"
            ? `Đã giao ${upload!.assignedCount} ảnh cho file chooser. Chưa xác nhận upload/preview thành công; đợi và quan sát đủ thumbnail ảnh thật, không Publish.`
            : payload.action === "WAIT_VERIFY"
              ? `VERIFIED: điều kiện ${match.method === "ocr" ? `chữ “${match.text}”` : "ảnh"} đã khớp. Chỉ xác nhận điều kiện của step.`
              : `Đã gửi click một lần${input ? " rồi gửi nội dung nhập" : ""}; chưa xác nhận kết quả nghiệp vụ.${input?.warning ? ` ${input.warning}` : ""}`;
      }
      execution.stopReason = payload.action === "SLEEP" ? "SLEEP_COMPLETED" : match ? (resolution?.context?.some(context => context.confirmed) ? "MATCHED_CONTEXT_CONFIRMED" : "MATCHED") : "ACTION_SENT";
    } catch (e) {
      const ocrFailure = e instanceof TargetNotConfident
        ? e.resolution?.attempts.find(attempt => attempt.method === "ocr" && attempt.outcome === "failed") : undefined;
      execution.stopReason = e instanceof OcrTechnicalError || ocrFailure ? "OCR_TECHNICAL"
        : e instanceof OcrNotFound ? e.outcome
        : e instanceof TargetNotConfident && e.ambiguous ? "OCR_AMBIGUOUS"
        : e instanceof Error ? e.message.split(":")[0] : "RUNTIME_ERROR";
      logMainError(this.runDir, "runtime", e, {
        ...execution,
        stepId, version, overrideId, action: payload.action,
        clickSent, resolution: e instanceof TargetNotConfident ? e.resolution : resolution,
      });
      status = ocrFailure ? "FAILED" :
        e instanceof TargetNotConfident ||
        e instanceof InputNotReady ||
        e instanceof InputFocusNotSettled ||
        e instanceof QuickTagBlocked ||
        (e instanceof UploadError && !clickSent)
          ? "BLOCKED"
          : "FAILED";
      if (e instanceof InputNotReady)
        input = { method: payload.inputMethod ?? "keyboard", focus: e.focus };
      message = ocrFailure ? `OCR_TECHNICAL: ${ocrFailure.reason}` :
        e instanceof TargetNotConfident
          ? `BLOCKED: ${e.message}`
          : (e as Error).message;
      if (e instanceof TargetNotConfident) resolution = e.resolution;
      if (e instanceof UploadError && e.upload) upload = e.upload;
      if (payload.action === "CLICK_AND_TYPE" && clickSent)
        message = e instanceof InputFocusNotSettled
          ? `Đã click target một lần. ${message}`
          : `Đã click target một lần; nhập liệu chưa hoàn tất và có thể đã nhập một phần. ${message}`;
      if (payload.action === "QUICK_TAG" && clickSent)
        message = `QUICK_TAG đã gửi click, có thể đã chọn một phần. Kiểm tra thủ công trước khi Play lại. ${message}`;
      // Offer timing advice only with evidence of loading and an image-only miss.
      // OCR/data/viewport/focus errors and ambiguous targets need a different fix.
      if (e instanceof TargetNotConfident && !(e instanceof OcrNotFound) && !e.ambiguous &&
          !payload.target?.ocr && !clickSent && !ocrFailure &&
          (pageWasLoading || this.browser.view.webContents.isLoading()) &&
          e.resolution?.attempts.some(attempt => attempt.method === "image" && attempt.outcome === "not_confident")) {
        networkHint = scope.network.mode === "very-slow"
          ? "Trang có thể chưa tải xong. Hãy thử chỉnh giá trị delay trong Settings rồi chạy lại."
          : "Trang có thể chưa tải xong. Hãy thử chuyển Network Mode sang mức chậm hơn rồi chạy lại.";
        message += ` ${networkHint}`;
      }
    }
    scope.ocrPasses += execution.ocrPasses;
    scope.scrolls += execution.scrolls;
    logMainEvent(this.runDir, "execution-stop", { ...execution, status, clickSent, match, resolution, networkHint });
    message = `v${version} · ${overrideId ? "Override" : "Base"} · Match To ${matchToLabel(execution.matchTo)} · ${execution.pipeline}: ${message}`;
    if (upload?.cleanupWarning) message += ` ${upload.cleanupWarning}`;
    await new Promise((r) => setTimeout(r, 120));
    // Keep the live page/focus after input. Evidence capture is an explicit user action.
    let after: Result["after"], evidenceWarning: string | undefined;
    if (payload.action === "QUICK_TAG") {
      after = afterQuickTag;
    } else if (payload.action === "UPLOAD_FILE") {
      await new Promise((r) => setTimeout(r, 750));
      try {
        after = await this.browser.capture();
      } catch (error) {
        logMainError(this.runDir, "upload-evidence", error, { stepId, version });
        evidenceWarning = `Không chụp được ảnh sau upload: ${(error as Error).message}`;
      }
    } else
      after = ["CLICK_TARGET", "CLICK_AND_TYPE", "TYPE_ONLY", "SLEEP"].includes(
        payload.action,
      )
        ? undefined
        : await this.browser.capture();
    const result: Result = {
      id: execution.runId,
      execution,
      ok: status === "ACTION_SENT" || status === "VERIFIED",
      status,
      action: payload.action,
      message,
      networkHint,
      before,
      after,
      match,
      input,
      source,
      stepId,
      version,
      flowId: (this.batchFlow ?? this.store.flow())!.id,
      overrideId,
      targetAsset: payload.target?.asset,
      clickSent,
      resolution,
      upload,
      evidenceWarning,
    };
    // Store paths/metadata in history, not duplicate base64 screenshots in SQLite.
    const metadata = {
      ...result,
      before: before ? { ...before, dataUrl: undefined } : undefined,
      after: after ? { ...after, dataUrl: undefined } : undefined,
    };
    this.store.db
      .prepare("INSERT INTO runs VALUES(?,?)")
      .run(result.id, JSON.stringify(metadata));
    await writeFile(
      path.join(this.runDir, `${result.id}.json`),
      JSON.stringify(metadata, null, 2),
    );
    return result;
  }
}
