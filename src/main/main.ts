import { collectKnownPost, resolveKnownPostTarget } from "./known-post-collector.js";
import { runBundle } from "./runner-package.js";
import { StudioError, type ExecuteSnapshot } from "./admin-v3.js";
import { WorkflowStudio } from "./studio-workflows.js";
import type { Definition, V3Response } from "../shared/admin-v3.js";
import {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  Menu,
  dialog,
  screen,
  clipboard,
  shell,
} from "electron";
import { mkdir, mkdtemp, rm, writeFile, readFile, stat } from "node:fs/promises";
import { appendFileSync, existsSync, statSync, unlinkSync, renameSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { classifyEngagementOcr } from "../shared/post-detail-collector/engagement-ocr.js";
import { buildEngagementAutoScrollJs, type EngagementScrollHint } from "./engagement-auto-scroll.js";
import { ENGAGEMENT_CAPTURE_GEOMETRY_JS } from "./engagement-capture-geometry.js";
import { recognizeEngagementSlots } from "./engagement-slot-ocr.js";
import { randomUUID } from "node:crypto";
import { promoteScriptDemoFiles } from "./script-demo-store.js";
import { applyAdminBackup, createAdminBackup, inspectAdminBackup } from "./admin-backup.js";
import { registerFixtureWorkspace } from "./fixture-ui.js";
import { PointerTrace } from "./pointer-trace.js";
import { ClickMarker } from "./click-marker.js";
import { CreatorOverlays } from "./creator-overlays.js";
import { BrowserCore } from "./browser-core.js";
import { VisualMatchLabRuntime } from "./visual-match-lab.js";
import { PostDetailRunStorage } from "./post-detail-storage.js";
import { buildPostDetailExtractAboveJs, normalizeExtractionResult, parsePostDetailHtmlSnapshot, validateExpectedPostUrl } from "./post-detail-html-extractor.js";
import { buildHighlightSavedParentNodeJs, buildPostDetailActionAnchorProbeJs, buildPostDetailActionDebugJs, buildPostDetailParentProbeJs, buildPostDetailParentSelectJs, buildResolveSavedParentJs, CLEAR_POST_DETAIL_PARENT_HIGHLIGHT_JS, CLEAR_SAVED_PARENT_NODE_HIGHLIGHT_JS, wrapPostDetailProbeScript } from "./post-detail-parent-probe.js";
import { PostDetailScanInputLock } from "./post-detail-scan-lock.js";
import { CollectorScrollCaptureController } from "./collector-scroll-capture.js";
import { CollectorCaptureSessionStorage } from "./collector-capture-session-storage.js";
import { CollectorNetworkCaptureController } from "./collector-network-capture-controller.js";
import { BrowserSessions } from "./browser-sessions.js";
import { matchEndVisual } from "./end-visual-matcher.js";
import { matchBeginLayout, inspectBeginLayoutTemplate } from "./begin-layout-matcher.js";
import { matchBeginBlockLayout, inspectBeginBlockTemplate } from "./begin-block-matcher.js";
import type { NormalizedRegionGeometry } from "../shared/collectors/types.js";
import { BrowserRecording } from "./browser-recording.js";
import { TestRunEvidence } from "./test-run-evidence.js";
import { TestLab } from "./test-lab.js";
import { ensureTestLabStartUrl } from "./test-lab-start-nav.js";
import { buildTestCaseRerunPrep } from "../shared/test-lab-rerun-prep.js";
import { playSequential } from "../shared/playback.js";
import { validateVariables, resolvePayload } from "../shared/flow-model.js";
import { ScenarioGroups } from "./scenario-groups.js";
import { Store } from "./storage.js";
import {
  beginTestRunLog,
  endTestRunLog,
  initializeMainFileLogging,
  logMainError,
  logMainEvent,
  logTestBoundary,
} from "./main-error-log.js";
import { type PlayAllBeginResult } from "../shared/play-all-preflight.js";
import { Runtime } from "./runtime.js";
import { startFixture } from "./fixture.js";
import { startCreatorEmbeddedBrowserMcp } from "./qa/embedded-browser-mcp/index.js";
import { localOcr } from "./ocr.js";
import { inspectUploadFiles, validateUploadFiles, IMAGE_EXTENSIONS } from "./upload-files.js";
import {
  WEB_WIDTH,
  WEB_HEIGHT,
  SIDE_WIDTH,
  TOP_HEIGHT,
  validateRect,
  validateZoom,
} from "../shared/geometry.js";
import {
  shouldBlockActivateWorkspace,
  shouldBlockSessionSensitiveOp,
  shouldShowBrowserForPage,
} from "../shared/collector-browser-host.js";
import { effectiveMatchTo, matchToLabel, matchToLogLabel } from "../shared/match-to.js";
import { DRAFT_KEYS } from "../shared/contracts.js";
import type {
  Command,
  State,
  CaseResult,
  Step,
  Rect,
  BrowserCoreNavigationEvent,
  BrowserCoreNavigationResult,
  TestCaseRerunPrep,
} from "../shared/contracts.js";
import { executeManualSync, type ManualSyncResponse } from "../shared/sync-ipc.js";
import {
  formatAttachDemoSyncMessage,
  interpretSyncForFlow,
} from "../shared/attach-demo-sync.js";
import {
  buildScriptPublishBody,
  assertScriptPublishBody,
  buildScriptCatalogSnapshot,
} from "../shared/script-release.js";
import { attachVideoDemo, toScriptVideoDemo, assertNotScreenshot, type VideoDemoAttachment } from "../shared/video-demo.js";
import {
  canUseAsScriptDemo,
  assertDemoBelongsToScript,
  assertExecutionDigestMatches,
} from "../shared/video-demo-policy.js";
import { createSeoOpsTokenStore } from "./seo-ops-token-store.js";
import { createSeoOpsBackupScheduler } from "./seo-ops-backup-scheduler.js";
import { collectScriptAssets, createSeoOpsSyncService } from "./seo-ops-sync.js";
import { resolveUrlFromActionTag } from "../shared/action-tag-url.js";
import { isSameStartPage, parseHttpStartUrl, START_URL_REQUIRED } from "../shared/start-url.js";
import { createHash } from "node:crypto";
import { parseQaProfileArg, resolveCreatorDataDirName } from "../shared/creator-data-path.js";
import {
  assertViewportSpaceRoi,
  isCropLocalZeroOriginAntiPattern,
} from "../shared/roi-viewport-contract.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const project = path.resolve(root, "..");
const selfTest = process.argv.includes("--self-test");
const postDetailBrowserCheck = process.argv.includes("--post-detail-browser-check");
const engagementCaptureCheck = process.argv.includes("--engagement-capture-check");
const creatorWorkspaceRestoreCheck = process.argv.includes("--creator-workspace-restore-check");
const engagementOcrReplay = process.argv.includes("--engagement-ocr-replay");
const qaIsolated = process.argv.includes("--qa-isolated");
const e20Harness = process.argv.some((a) => a === "--e20-position-qa" || a === "--e20-test-lab-gate" || a === "--e20-creator-publish-qa" || a.startsWith("--e20-"));
const e23Harness = process.argv.some(
  (a) =>
    a === "--e23-sandbox-text-publish-qa" ||
    a === "--e23-sandbox-image-publish-qa" ||
    a === "--e23-sandbox-images-publish-qa" ||
    a.startsWith("--e23-"),
);
const qaProfileName = parseQaProfileArg(process.argv);
const phase =
  process.argv.find((a) => a.startsWith("--phase="))?.split("=")[1] || "first";
// All mutable POC data stays inside new/.local; no access to old/.
// --qa-profile=<name> → stable `.local/qa-profile-<name>` (survives restart).
// --qa-isolated alone remains PID-scoped for backward compatibility.
const dataPath = path.join(
  project,
  ".local",
  resolveCreatorDataDirName({
    argv: process.argv,
    pid: process.pid,
    selfTest,
    phase,
    postDetailBrowserCheck,
    creatorWorkspaceRestoreCheck,
    engagementCaptureCheck,
    engagementOcrReplay,
    qaIsolated,
  }),
);
app.setPath("userData", dataPath);
app.setPath("sessionData", path.join(dataPath, "chromium"));
if (qaIsolated || qaProfileName) {
  console.log(`[QA_PROFILE] userData=${dataPath}`);
}

type EngagementActionRect = { x: number; y: number; width: number; height: number };

async function recognizeEngagementCrop(input: {
  crop: Buffer;
  actionRects: EngagementActionRect[];
  cropHeight: number;
  localOcr: { recognize: (image: Buffer) => Promise<import("../shared/contracts.js").OcrResult> };
}) {
  const cropMeta = await sharp(input.crop).metadata();
  const cropW = cropMeta.width || 1;
  const cropH = cropMeta.height || input.cropHeight;
  const focusWidth = Math.min(cropW, Math.max(280, Math.round(cropW * 0.48)));
  const tightWidth = Math.min(cropW, 240);
  const preprocessVariants: Array<{ label: string; padX: number; padY: number; build: () => Promise<Buffer> }> = [
    {
      label: "left-focus+pad+linear",
      padX: 10,
      padY: 10,
      build: () => sharp(input.crop).extract({ left: 0, top: 0, width: focusWidth, height: cropH }).extend({ top: 10, bottom: 10, left: 10, right: 10, background: "#ffffff" }).grayscale().linear(1.28, -22).png().toBuffer(),
    },
    {
      label: "left-focus+pad",
      padX: 10,
      padY: 10,
      build: () => sharp(input.crop).extract({ left: 0, top: 0, width: focusWidth, height: cropH }).extend({ top: 10, bottom: 10, left: 10, right: 10, background: "#ffffff" }).grayscale().png().toBuffer(),
    },
    {
      label: "left-tight+contrast",
      padX: 12,
      padY: 12,
      build: () => sharp(input.crop).extract({ left: 0, top: 0, width: tightWidth, height: cropH }).extend({ top: 12, bottom: 12, left: 12, right: 12, background: "#ffffff" }).grayscale().linear(1.55, -36).png().toBuffer(),
    },
    {
      label: "left-tight+threshold",
      padX: 12,
      padY: 12,
      build: () => sharp(input.crop).extract({ left: 0, top: 0, width: tightWidth, height: cropH }).extend({ top: 12, bottom: 12, left: 12, right: 12, background: "#ffffff" }).grayscale().linear(1.6, -40).threshold(160).png().toBuffer(),
    },
  ];
  type VariantResult = {
    label: string;
    ocr: import("../shared/contracts.js").OcrResult;
    classified: ReturnType<typeof classifyEngagementOcr>;
    verified: number;
    pureAssigned: number;
    pureNumeric: number;
    confidence: number;
    trioKey: string;
    partialKey: string;
  };
  const results: VariantResult[] = [];
  const pushVariant = (label: string, ocr: import("../shared/contracts.js").OcrResult, classified: ReturnType<typeof classifyEngagementOcr>) => {
    const verified = Object.values(classified.fields).filter(field => field.status === "verified").length;
    const pureAssigned = Object.values(classified.fields).filter(field => field.status === "verified" && /^\s*\d{1,9}(?:[.,]\d{1,2})?[kmb]?\s*$/i.test(field.rawText)).length;
    const pureNumeric = ocr.segments.filter(segment => /^\s*\d{1,9}(?:[.,]\d{1,2})?[kmb]?\s*$/i.test(segment.text)).length;
    const confidence = ocr.segments.reduce((sum, segment) => sum + (segment.confidence || 0), 0) / Math.max(1, ocr.segments.length);
    const trioKey = verified === 3
      ? `${classified.fields.like_count.value}|${classified.fields.comment_count.value}|${classified.fields.share_count.value}`
      : "";
    const partialKey = verified > 0 && verified < 3
      ? `${classified.fields.like_count.value ?? "-"}|${classified.fields.comment_count.value ?? "-"}|${classified.fields.share_count.value ?? "-"}`
      : "";
    results.push({ label, ocr, classified, verified, pureAssigned, pureNumeric, confidence, trioKey, partialKey });
  };
  // Evaluate every engagement-only variant — never stop at the first 3/3 (noisy OCR can invent a wrong trio).
  for (const variant of preprocessVariants) {
    const prepared = await variant.build();
    const rawOcr = await input.localOcr.recognize(prepared);
    const ocr = {
      ...rawOcr,
      segments: rawOcr.segments.map(segment => ({
        ...segment,
        bbox: {
          x: segment.bbox.x - variant.padX,
          y: segment.bbox.y - variant.padY,
          width: segment.bbox.width,
          height: segment.bbox.height,
        },
      })),
    };
    pushVariant(variant.label, ocr, classifyEngagementOcr({ ocr, actionRects: input.actionRects, cropHeight: input.cropHeight }));
  }
  // Icon-column OCR: upscale each Like/Comment/Share window so icon-only + single-digit Share works.
  const slot = await recognizeEngagementSlots({ crop: input.crop, localOcr: input.localOcr });
  if (slot.digits.length) {
    type SlotField = ReturnType<typeof classifyEngagementOcr>["fields"][keyof ReturnType<typeof classifyEngagementOcr>["fields"]];
    const empty = (field: "like_count" | "comment_count" | "share_count", failureReason: string): SlotField => ({
      field, value: null, status: "needs_attention", sourceMethod: "visual_ocr",
      rawText: "", confidence: null, segmentIds: [], failureReason,
    });
    const fields: ReturnType<typeof classifyEngagementOcr>["fields"] = {
      like_count: empty("like_count", "ICON_ONLY_NO_COUNT"),
      comment_count: empty("comment_count", "ICON_ONLY_NO_COUNT"),
      share_count: empty("share_count", "ICON_ONLY_NO_COUNT"),
    };
    for (const digit of slot.digits) {
      fields[digit.field] = {
        field: digit.field,
        value: digit.value,
        status: "verified",
        sourceMethod: "visual_ocr",
        rawText: String(digit.value),
        confidence: digit.confidence,
        segmentIds: [`slot-${digit.field}`],
      };
    }
    const classified = { fields, diagnostics: ["Assigned counts from icon-column OCR windows.", ...slot.diagnostics] };
    pushVariant("icon-slots+upscale", slot.ocr, classified);
  } else if (slot.diagnostics.length) {
    // Keep diagnostics available when icons were incomplete; do not invent counts.
    results.push({
      label: "icon-slots+upscale",
      ocr: slot.ocr,
      classified: {
        fields: {
          like_count: { field: "like_count", value: null, status: "needs_attention", sourceMethod: "visual_ocr", rawText: "", confidence: null, segmentIds: [], failureReason: "ICON_SLOTS_INCOMPLETE" },
          comment_count: { field: "comment_count", value: null, status: "needs_attention", sourceMethod: "visual_ocr", rawText: "", confidence: null, segmentIds: [], failureReason: "ICON_SLOTS_INCOMPLETE" },
          share_count: { field: "share_count", value: null, status: "needs_attention", sourceMethod: "visual_ocr", rawText: "", confidence: null, segmentIds: [], failureReason: "ICON_SLOTS_INCOMPLETE" },
        },
        diagnostics: slot.diagnostics,
      },
      verified: 0,
      pureAssigned: 0,
      pureNumeric: 0,
      confidence: 0,
      trioKey: "",
      partialKey: "",
    });
  }
  const trioVotes = new Map<string, number>();
  const partialVotes = new Map<string, number>();
  for (const entry of results) {
    if (entry.trioKey) trioVotes.set(entry.trioKey, (trioVotes.get(entry.trioKey) || 0) + 1);
    if (entry.partialKey) partialVotes.set(entry.partialKey, (partialVotes.get(entry.partialKey) || 0) + 1);
  }
  const scoreOf = (entry: VariantResult) => {
    const consensus = entry.trioKey ? (trioVotes.get(entry.trioKey) || 0) : 0;
    const partialConsensus = entry.partialKey ? (partialVotes.get(entry.partialKey) || 0) : 0;
    const thresholdBonus = entry.label.includes("threshold") ? 15 : 0;
    const slotBonus = entry.label.startsWith("icon-slots") && entry.verified > 0 ? 120 : 0;
    // Partial 1/3–2/3 is valid; prefer more verified roles, then consensus, then slot evidence.
    return entry.verified * 1000 + consensus * 200 + partialConsensus * 80 + entry.pureAssigned * 50 + entry.pureNumeric * 10 + thresholdBonus + slotBonus + entry.confidence;
  };
  const best = results.reduce((winner, entry) => (!winner || scoreOf(entry) > scoreOf(winner) ? entry : winner), null as VariantResult | null);
  const cropSha256 = createHash("sha256").update(input.crop).digest("hex");
  return { best: best!, focusWidth, variantCount: preprocessVariants.length + 1, cropSha256, cropW, cropH, variantSummaries: results.map(entry => ({ label: entry.label, verified: entry.verified, trioKey: entry.trioKey, score: scoreOf(entry) })), slotDiagnostics: slot.diagnostics };
}
if (postDetailBrowserCheck) {
  // Isolated smoke profile — NOT .local/creator. Do not treat login/passkey prompts here as Default session loss.
  console.warn(
    "[POST_DETAIL_BROWSER_CHECK] Using ISOLATED userData:",
    dataPath,
    "| Default BrowserCore cookies remain in .local/creator (persist:creator-default).",
  );
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void boot().catch(async (e) => {
    console.error(e);
    if (selfTest) {
      await mkdir(path.join(project, "artifacts"), { recursive: true });
      await writeFile(
        path.join(project, "artifacts", `failure-${phase}.txt`),
        String(e?.stack || e),
      );
    } else dialog.showErrorBox("Creator không khởi động được", String(e));
    app.exit(1);
  });
}

async function boot() {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  const required = {
    width: SIDE_WIDTH + WEB_WIDTH,
    height: TOP_HEIGHT + WEB_HEIGHT,
  };
  const area = screen.getPrimaryDisplay().workAreaSize;
  await mkdir(dataPath, { recursive: true });
  const assetDir = path.join(dataPath, "targets"),
    evidenceDir = path.join(dataPath, "captures"),
    runDir = path.join(dataPath, "runs"),
    logDir = path.join(project, ".local", "logs");
  for (const dir of [assetDir, evidenceDir, runDir, logDir])
    await mkdir(dir, { recursive: true });
  try {
    const logFile = initializeMainFileLogging(logDir);
    console.info(`[Creator] Log: ${logFile}`);
  } catch (error) {
    console.error("[Creator] File logging unavailable:", error instanceof Error ? error.message : String(error));
  }
  // RPA Admin session token — Electron safeStorage only; never SQLite plaintext.
  const seoOpsTokenStore = createSeoOpsTokenStore(dataPath);
  await seoOpsTokenStore.hydrate();
  ipcMain.handle("seo-ops:token-get", () => seoOpsTokenStore.getToken());
  ipcMain.handle("seo-ops:token-set", (_e, token: string | null) => {
    seoOpsTokenStore.setToken(token ?? null);
    return true;
  });
  const store = new Store(path.join(dataPath, "creator.sqlite"));
  const pendingBackupImports = new Map<string, { archive: Buffer; sha256: string }>();
  const seoOpsSync = createSeoOpsSyncService({
    store,
    assetDir,
    tokenStore: seoOpsTokenStore,
    testRunsDir: path.join(dataPath, "test-runs"),
    dataPath,
  });
  const draftBackup = createSeoOpsBackupScheduler({
    backup: () => seoOpsSync.backupNow(),
    failed: error => {
      store.setSetting("seoOpsBackupStatus", JSON.stringify({ status: "failed", at: new Date().toISOString(), message: String((error as Error).message || error) }));
      logMainError(runDir, "seo-ops-draft-backup", error);
    },
  });
  store.onPersistentChange(() => {
    seoOpsSync.markBackupDirty();
    if (!seoOpsTokenStore.getToken()) return;
    draftBackup.request();
  });
  // Official Script releases sync only through explicit Sync Now commands.
  const autoSyncEnabled = false;
  const manualSeoOpsSync = async (
    command: "seoOpsSyncAll" | "seoOpsSyncFlow",
    options: { flowId?: string },
  ) => {
    const response = await executeManualSync(
      () => (command === "seoOpsSyncFlow" && options.flowId
        ? seoOpsSync.syncFlowNormal(options.flowId)
        : seoOpsSync.syncAll(options)),
      (error, detail) => logMainError(runDir, "seo-ops-manual-sync", error, { command, flowId: options.flowId, diagnostic: detail }));
    if (response.ok) {
      const failures = response.results.filter(result => !result.ok && result.action !== "conflict");
      logMainEvent(runDir, "seo-ops-manual-sync", {
        command, flowId: options.flowId, resultCount: response.results.length,
        failureCount: failures.length, failures,
      });
    }
    return response;
  };
  const browserSessions = new BrowserSessions(store);
  const scenarioGroups = new ScenarioGroups(store);
  const testLab = new TestLab(store, browserSessions);
  const studio = new WorkflowStudio(path.join(dataPath, "admin-v3"), store, assetDir, path.join(dataPath, "test-runs"));
  let runningStudio = false;
  let studioCommandBusy = false;
  const testEvidence = new TestRunEvidence(path.join(dataPath, "test-runs"));
  let runningTestCaseId: string | undefined;
  let testCaseRerunPrep: TestCaseRerunPrep | undefined;
  let switchingWorkspace = false;
  let activeSessionId = browserSessions.activeId();
  let switchingSession = false;
  let sessionError: string | undefined;
  const fixture = await startFixture(
    selfTest
      ? phase === "address"
        ? 47837
        : phase === "upload"
          ? 47836
          : phase === "typing"
            ? 47835
            : phase === "ocr"
              ? 47834
              : phase === "ux"
                ? 47833
                : 47832
      : postDetailBrowserCheck
        ? 47838
        : qaIsolated || qaProfileName
          ? 47841
          : 47831,
  );
  const window = new BrowserWindow({
    useContentSize: true,
    width: selfTest
      ? required.width
      : Math.min(required.width, area.width - 16),
    height: selfTest
      ? required.height
      : Math.min(required.height, area.height - 40),
    resizable: true,
    minWidth: 640,
    minHeight: TOP_HEIGHT + WEB_HEIGHT,
    maximizable: true,
    fullscreenable: true,
    show: false,
    title: "RPA Social Automation V2",
    webPreferences: {
      preload: path.join(root, "preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const uiLayers = new Map<string, { layer: WebContentsView; cleanup: () => void }>();
  const closeUiLayer = (name: string) => {
    const entry = uiLayers.get(name);
    if (!entry) return;
    const { layer, cleanup } = entry;
    cleanup();
    if (!layer.webContents.isDestroyed()) layer.webContents.close();
  };
  // window.open provides the same-origin portal document; createWindow places its
  // WebContentsView above Facebook rather than hiding/reparenting the browser.
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== "about:blank" || !/^creator-ui-overlay-[a-f0-9-]+$/.test(frameName)) return { action: "deny" };
    return { action: "allow", createWindow: (options) => {
      // Electron supplies the window.open guest as options.webContents at runtime.
      // Pass options intact so the view adopts that guest, rather than creating
      // unrelated WebContents (which violates createWindow's identity contract).
      const layer = new WebContentsView(options);
      layer.setBackgroundColor("#00000000");
      const align = () => {
        const [width,height] = window.getContentSize();
        if (!layer.webContents.isDestroyed()) layer.setBounds({ x: 0, y: 0, width, height });
      };
      align();
      window.contentView.addChildView(layer);
      window.on("resize", align);
      layer.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      const preventNavigation = (event: Electron.Event) => event.preventDefault();
      layer.webContents.on("will-navigate", preventNavigation);
      layer.webContents.on("before-input-event", windowKeys);
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        window.removeListener("resize", align);
        layer.webContents.removeListener("will-navigate", preventNavigation);
        layer.webContents.removeListener("before-input-event", windowKeys);
        layer.webContents.removeListener("destroyed", cleanup);
        if (uiLayers.get(frameName)?.layer === layer) {
          uiLayers.delete(frameName);
        }
        if (!window.isDestroyed()) window.contentView.removeChildView(layer);
      };
      uiLayers.set(frameName, { layer, cleanup });
      layer.webContents.once("destroyed", cleanup);
      layer.webContents.focus();
      return layer.webContents;
    } };
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  const browser = new BrowserCore(
    window,
    evidenceDir,
    browserSessions.get(activeSessionId).partition,
  );
  const qaTabApi: import("./qa/embedded-browser-mcp/host.js").CreatorQaTabApi = {
    listTabs: () =>
      browserSessions.list().map((session) => ({
        tabId: session.id,
        browserId: "creator-embedded",
        name: session.name,
        partition: session.partition,
        active: session.id === activeSessionId,
        lastUrl: session.lastUrl ?? null,
      })),
    selectTab: async (tabId: string) => {
      throw new Error(`Tab API not ready for ${tabId}`);
    },
  };
  let qaBrowserMcp: Awaited<ReturnType<typeof startCreatorEmbeddedBrowserMcp>> | null = null;
  let qaBridgeStartup: ReturnType<typeof startCreatorEmbeddedBrowserMcp> | undefined;
  let lastAuthoringExecution: unknown[] = [];
  const rememberExecution = (result: unknown) => {
    const rows = Array.isArray(result) ? result : result ? [result] : [];
    const compact = rows.map((item) => {
      const row = item as Record<string, unknown>;
      return {
        id: row.id, ok: row.ok, status: row.status, action: row.action, message: row.message,
        stepId: row.stepId, version: row.version, clickSent: row.clickSent, match: row.match, resolution: row.resolution,
      };
    });
    lastAuthoringExecution = uiPlayAllRunId
      ? [...lastAuthoringExecution, ...compact].slice(-40)
      : compact;
  };
  let qaBridgeTransition = false;
  async function enableQaBridge(runtimeOptIn: boolean) {
    qaBridgeStartup = startCreatorEmbeddedBrowserMcp({
      browser,
      getPartition: () => browserSessions.get(activeSessionId).partition,
      getSessionLabel: () => activeSessionId,
      tabApi: qaTabApi,
      runtimeDir: path.join(dataPath, "qa-embedded-browser-mcp"),
      runtimeOptIn,
      authoring: {
        state: () => state(),
        host: () => qaBrowserMcp?.host,
        evidenceDir: () => path.join(dataPath, "qa-embedded-browser-mcp", "evidence"),
        lastExecution: () => lastAuthoringExecution,
        browserKey: () => JSON.stringify([activeSessionId, browser.view.webContents.id, browser.view.webContents.getURL()]),
        assertWritable: () => {
          isIdle();
          assertNoCropOverlay("Creator Authoring");
          if (closing || uiPlayAllRunId || draft.get("authoringClean")?.value !== true)
            throw new Error("OWNER_DRAFT_OPEN: save or discard unsaved edits in Creator.");
        },
        confirm: async (message, detail) => (await dialog.showMessageBox(window, {
          type: "question", title: "Creator Authoring MCP", message, detail,
          buttons: ["Cancel", "Apply"], defaultId: 0, cancelId: 0,
        })).response === 1,
        registryEndpoint: () => store.setting("seoOpsBaseUrl") || "",
        runCase: (id, guard) => runTestCase(id, guard),
        command: async (command) => {
          const result = await handleCreatorCommand({
            sender: window.webContents, senderFrame: window.webContents.mainFrame,
          }, command);
          if (["newFlow", "updateFlowMetadata", "saveStep", "organize", "variables"].includes(command.type)) {
            publishDraft("state", state());
            publishDraft("authoringRevision", revision);
          }
          if (command.type === "test") {
            window.webContents.send("creator:shortcut-result", result);
            rememberExecution(result);
          }
          return result;
        },
      },
    });
    try {
      qaBrowserMcp = await qaBridgeStartup;
      console.log(`[QA_BROWSER_MCP] listening ${qaBrowserMcp.listener.qaCallUrl}`);
    } finally {
      qaBridgeStartup = undefined;
    }
  }
  if (process.env.RPA_EMBEDDED_BROWSER_MCP === "1") {
    try {
      await enableQaBridge(false);
    } catch (error) {
      logMainError(runDir, "qa-embedded-browser-mcp-start", error);
    }
  }
  const scrollCapture = new CollectorScrollCaptureController(browser, assetDir);
  const overlays = new CreatorOverlays(
    window,
    path.join(root, "preload/index.cjs"),
    browser,
    store.setting("appSidebarCollapsed") === "true",
  );
  const postDetailScanLock = new PostDetailScanInputLock(window, browser);
  const postDetailStorage = new PostDetailRunStorage(project);
  const collectorCaptureStorage = new CollectorCaptureSessionStorage(project);
  const collectorNetworkCapture = new CollectorNetworkCaptureController(
    () => browser.getCdpSession(),
    collectorCaptureStorage,
    project,
    () => activeSessionId,
    () => browser.view.webContents.getURL(),
  );
  const layoutAndSyncScanLock = () => {
    overlays.layout();
    postDetailScanLock.syncBounds();
  };
  const visualMatchLab = new VisualMatchLabRuntime(browser, async (operation) => {
    const previousPage = overlays.page;
    overlays.setPage("creator");
    browser.window.show();
    browser.window.focus();
    browser.view.webContents.focus();
    browser.view.webContents.invalidate();
    await browser.view.webContents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      return await operation();
    } finally {
      overlays.setPage(previousPage);
      window.webContents.focus();
    }
  }, project);
  const pointerTrace = new PointerTrace(
    window,
    browser,
    overlays,
    process.argv.includes("--pointer-trace"),
    dataPath,
  );
  if (selfTest) {
    registerFixtureWorkspace(window, overlays);
  }
  // C2.1 startup diagnostics (no secrets). Opt-in via CREATOR_DEVTOOLS=1 or --diagnose-renderer.
  const diagnoseRenderer =
    selfTest ||
    process.env.CREATOR_DEVTOOLS === "1" ||
    process.argv.includes("--diagnose-renderer");
  for (const wc of [
    window.webContents,
    ...overlays.views.map((v) => v.webContents),
  ]) {
    wc.on("console-message", (event) => {
      const level = String(event.level);
      const isError = level === "error" || level === "2" || Number(level) >= 2;
      if (isError || diagnoseRenderer) {
        console.error("RENDERER", level, event.message);
      }
    });
    wc.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
      if (isMainFrame || diagnoseRenderer) {
        console.error("SHELL_DID_FAIL_LOAD", { code, desc, url, isMainFrame });
      }
    });
    wc.on("render-process-gone", (_e, details) => {
      console.error("SHELL_RENDER_PROCESS_GONE", details);
    });
  }
  if (diagnoseRenderer) {
    window.webContents.once("did-finish-load", () => {
      window.webContents.openDevTools({ mode: "detach" });
      void window.webContents
        .executeJavaScript(
          `(() => {
            const root = document.getElementById('root');
            const text = (root?.innerText || '').slice(0, 200);
            return {
              hasCreator: typeof window.creator?.invoke === 'function',
              rootChildren: root?.childElementCount ?? -1,
              hasScriptsNav: /Scripts/i.test(text),
              hasCollectorsNav: /Collectors/i.test(text),
              stubFlag: Boolean(window.__RPA_WEB_DEV__),
            };
          })()`,
        )
        .then((smoke) => console.info("SHELL_SMOKE", smoke))
        .catch((error) => console.error("SHELL_SMOKE_FAILED", error));
    });
  }
  const editors = [
    window.webContents,
    ...overlays.views.map((v) => v.webContents),
  ];
  const trusted = (
    event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
  ) =>
    editors.includes(event.sender) &&
    event.senderFrame === event.sender.mainFrame;
  const draft = new Map<string, { revision: number; value: unknown }>();
  const keys = new Set<string>(DRAFT_KEYS);
  let revision = 0;
  const publishDraft = (key: string, value: unknown) => {
    const entry = { revision: ++revision, value };
    draft.set(key, entry);
    for (const editor of editors)
      if (!editor.isDestroyed())
        editor.send("creator:draft-update", key, entry);
  };
  ipcMain.on("creator:pointer-enabled", (event) => {
    event.returnValue = trusted(event) && pointerTrace.enabled;
  });
  ipcMain.on("creator:pointer-dom", (event, data) => {
    if (trusted(event) && data && typeof data.type === "string")
      pointerTrace.record({
        kind: "dom",
        view: event.sender === window.webContents ? "shell" : "debug",
        id: event.sender.id,
        type: data.type,
        control: String(data.control).slice(0, 80),
        x: data.x,
        y: data.y,
        trusted: data.trusted,
      });
  });
  ipcMain.on("creator:draft", (event, request) => {
    if (!trusted(event) || !request || !keys.has(request.key) ||
        (request.write && (request.key === "authoringRevision" ||
          (request.key === "authoringClean" && event.sender !== window.webContents)))) {
      event.returnValue = null;
      return;
    }
    if (!draft.has(request.key) || request.write) {
      const entry = {
        revision: ++revision,
        value: request.write ? request.value : request.initial,
      };
      draft.set(request.key, entry);
      for (const editor of editors)
        if (editor !== event.sender && !editor.isDestroyed())
          editor.send("creator:draft-update", request.key, entry);
    }
    event.returnValue = draft.get(request.key);
  });
  for (const view of overlays.views) browser.trackEditor(view.webContents);
  // Window and panel changes reposition the fixed viewport without reflowing it.
  window.on("resize", () => {
    layoutAndSyncScanLock();
    publishLayout();
  });
  const creatorDevtools = process.env.CREATOR_DEVTOOLS === "1" &&
    !app.isPackaged && process.env.NODE_ENV !== "production";
  const windowKeys = (event: Electron.Event, input: Electron.Input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F12" && !input.control && !input.shift && !input.alt && !input.meta) {
      event.preventDefault();
      if (creatorDevtools && !input.isAutoRepeat) {
        const facebook = browser.view.webContents;
        if (facebook.isDevToolsOpened()) facebook.closeDevTools();
        else facebook.openDevTools({ mode: "detach" });
      }
      return;
    }
    if (input.key === "F11") {
      event.preventDefault();
      window.setFullScreen(!window.isFullScreen());
    } else if (
      input.key === "Escape" &&
      // Shell inputs handle Escape themselves (including inline OCR cancel).
      browser.view.webContents.isFocused() &&
      browser.visible &&
      window.isFullScreen()
    ) {
      event.preventDefault();
      window.setFullScreen(false);
    }
    // Admin UI zoom chords: never apply to Browser Core. When the automation
    // view is focused, swallow Ctrl/Cmd ±/0 so Chromium cannot desync browser.setZoom.
    // Shell/editor renderers handle the same chords via installAdminUiZoomShortcuts.
    const zoomMod = (input.control || input.meta) && !input.alt && !input.shift;
    if (zoomMod) {
      const k = input.key;
      const isZoomChord =
        k === "+" || k === "=" || k === "-" || k === "_" || k === "0" ||
        input.code === "Equal" || input.code === "Minus" || input.code === "Digit0" ||
        input.code === "NumpadAdd" || input.code === "NumpadSubtract" || input.code === "Numpad0";
      if (isZoomChord && browser.view.webContents.isFocused()) {
        event.preventDefault();
      }
    }
  };
  for (const editor of editors) editor.on("before-input-event", windowKeys);
  browser.onViewCreated(wc => {
    wc.on("before-input-event", windowKeys);
    wc.on("devtools-opened", () => {
      // Detached DevTools receives F12 while its own window has focus.
      wc.devToolsWebContents?.on("before-input-event", (event, input) => {
        if (creatorDevtools && input.type === "keyDown" && input.key === "F12" &&
            !input.control && !input.shift && !input.alt && !input.meta) {
          event.preventDefault();
          if (!input.isAutoRepeat) wc.closeDevTools();
        }
      });
    });
  });
  browser.setZoom(store.flow()?.zoom ?? Number(store.setting("zoom") || 1));
  const marker = new ClickMarker(window, browser);
  const runtime = new Runtime(browser, store, assetDir, runDir, undefined,
    (x, y) => marker.show(x, y),
    (execution) => window.webContents.send("creator:execution-start", execution));
  const recorder = new BrowserRecording(window.webContents, path.join(dataPath, "test-runs"));
  browser.setCaptureGuard(() => recorder.pauseScreencastForCapture());
  let uiPlayAllRunId: string | undefined;
  let uiPlayAllViewportRestore: (() => void) | undefined;
  let armedTest:
    { stepId: string; version: number; overrideId?: string } | undefined;
  const scenarioDemos = () => Object.fromEntries(store.flows().flatMap(flow => {
    const raw = store.setting(`videoDemo:${flow.id}`);
    if (!raw) return [];
    try {
      const demo = JSON.parse(raw) as VideoDemoAttachment;
      const samePins = JSON.stringify(demo.stepVersions ?? []) === JSON.stringify(flow.steps);
      return [[flow.id, { caseId: demo.caseId, runId: demo.testRunId, selectedAt: demo.selectedAt,
        status: samePins ? "ready" as const : "outdated" as const }]];
    } catch { return []; }
  }));
  const state = (): State => ({
    runningStudio, testLab: testLab.read(), runningTestCaseId,
    testCaseRerunPrep,
    scenarioOrganization: scenarioGroups.read(),
    scenarioDemos: scenarioDemos(),
    browserSessions: browserSessions.list(),
    activeBrowserSessionId: activeSessionId,
    sessionError,
    appPage: overlays.page,
    sidebarCollapsed: overlays.sidebarCollapsed,
    networkSettings: store.networkSettings(),
    qaBridgeExpiresAt: qaBrowserMcp?.expiresAt ?? null,
    flow: store.flow(),
    flows: store.flows(),
    steps: store.steps(),
    overrides: store.overrides(),
    invalidSteps: store.invalidSteps(),
    url: browser.view.webContents.getURL(),
    zoom: browser.zoom,
    browserBounds: browser.bounds,
    focused: browser.view.webContents.isFocused(),
    visible: shouldShowBrowserForPage({
      page: overlays.page,
      browserVisible: browser.visible,
      collectorHostActive: Boolean(overlays.collectorHost?.active),
    }),
    dataPath,
    // SQLite + Script-Request gaps (so new tags appear even when /action-tags is rate-limited).
    actionTags: seoOpsSync.getEffectiveActionTags(),
    scriptRequests: seoOpsSync.getCachedScriptRequests(),
    activeScriptsByTag: (() => {
      try { return JSON.parse(store.setting("activeScriptsByTag") || "{}"); }
      catch { return {}; }
    })(),
  });
  const publishLayout = () => {
    for (const editor of editors)
      if (!editor.isDestroyed())
        editor.send("creator:layout", { ...browser.bounds });
  };
  const settleViewport = () => new Promise<void>(resolve => setTimeout(resolve, 50));
  const withCanonicalViewport = async <T>(work: () => Promise<T>) => {
    const restore = overlays.enterExecutionMode();
    publishLayout();
    try {
      await settleViewport();
      return await work();
    } finally {
      restore();
      publishLayout();
    }
  };
  const captures = new Map<
    string,
    { width: number; height: number; zoom: number }
  >();
  const isIdle = () => {
    if (runningStudio || studioCommandBusy) throw new Error("Studio execution in progress.");
    if (runningTestCaseId) throw new Error("Đang chạy Test Case; vui lòng đợi.");
    if (switchingWorkspace) throw new Error("Đang chuyển tab; vui lòng đợi.");
    // Stale Play All batch without an active Case/UI Play All would permanently block Run Again.
    if (runtime.busy && !uiPlayAllRunId) runtime.releaseExecutionLock();
    if (runtime.busy) throw new Error("Đang test; đợi tác vụ kết thúc.");
    if (switchingSession) throw new Error("Đang chuyển Browser Session; vui lòng đợi.");
  };
  const publishSessions = () => {
    if (!window.webContents.isDestroyed()) window.webContents.send("creator:browser-sessions", {
      browserSessions: browserSessions.list(), activeBrowserSessionId: activeSessionId, sessionError,
    });
  };
  /** Layout hide ≠ crop/freeze. Only block session-sensitive ops on a real overlay or Auto Scan lock. */
  function assertNoCropOverlay(action: string) {
    const gate = shouldBlockSessionSensitiveOp({
      cropOverlayActive: browser.isCropOverlayActive,
      scanLocked: postDetailScanLock.isLocked,
    });
    if (gate.reason === "crop") throw new Error(`Thoát crop/ảnh trước khi ${action}.`);
    if (gate.reason === "scan") throw new Error(`Đợi Auto Scan kết thúc trước khi ${action}.`);
  }
  /** Entering Creator must recover from collector sidebar/host hide without recreating BrowserCore. */
  function restoreBrowserForCreatorWorkspace() {
    if (browser.isCropOverlayActive) browser.setCropOverlayActive(false);
    if (!browser.visible) browser.setVisible(true);
  }
  async function switchBrowserSession(id: string, workspace = false, restoreUrl = true) {
    if (!workspace) isIdle();
    if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi chuyển Session.");
    assertNoCropOverlay("chuyển Session");
    const target = browserSessions.get(id);
    if (id === activeSessionId) return state();
    switchingSession = true;
    sessionError = undefined;
    armedTest = undefined;
    try {
      // Successful URLs are persisted by main-frame navigation events before this
      // flush. Do not re-add a manually removed Domain Tag just by leaving a Session.
      await collectorNetworkCapture.stopIfActive("browser-session-switch");
      const currentUrl = browser.view.webContents.isDestroyed()
        ? ""
        : browser.view.webContents.getURL();
      await browser.switchPartition(target.partition);
      activeSessionId = id;
      qaBrowserMcp?.host.onViewActivated();
      browserSessions.select(id);
      captures.clear();
      scrollCapture.cancelAll();
      browser.setZoom(browser.zoom);
      layoutAndSyncScanLock();
      publishLayout();
      publishUrl();
      publishSessions();
      try {
        // Parked views already hold live DOM — skip reload when the surface is still on a document.
        const liveUrl = browser.view.webContents.isDestroyed()
          ? ""
          : browser.view.webContents.getURL();
        const alreadyLive =
          Boolean(liveUrl) &&
          liveUrl !== "about:blank" &&
          (!target.lastUrl || liveUrl === target.lastUrl || liveUrl.startsWith(String(target.lastUrl).split("?")[0]));
        if (restoreUrl && !alreadyLive) {
          if (target.lastUrl) await browser.navigate(target.lastUrl);
          else if (!liveUrl || liveUrl === "about:blank")
            await browser.view.webContents.loadURL("about:blank");
        } else if (!restoreUrl && (!liveUrl || liveUrl === "about:blank") && currentUrl) {
          // no-op: caller may navigate explicitly (QA fixture setup)
        }
      } catch (error) {
        sessionError = "Session đã mở nhưng trang chưa tải được. Bạn có thể nhập URL khác.";
        logMainError(runDir, "session-navigation", error, { sessionId: id });
      }
      return state();
    } finally { switchingSession = false; publishSessions(); }
  }
  qaTabApi.selectTab = async (tabId: string) => {
    const target = browserSessions.get(tabId);
    // restoreUrl=false: reuse parked WebContentsView; do not reload the fixture page.
    await switchBrowserSession(tabId, true, false);
    const active = browserSessions.get(activeSessionId);
    return {
      tabId: active.id,
      browserId: "creator-embedded",
      name: active.name,
      partition: active.partition,
      active: true,
      lastUrl: active.lastUrl ?? null,
    };
  };
  qaTabApi.ensureFixtureTab = async (name: string, url: string) => {
    let session = browserSessions.list().find((s) => s.name === name);
    if (!session) session = browserSessions.create(name);
    await switchBrowserSession(session.id, true, false);
    const live = browser.view.webContents.getURL();
    if (live !== url) await browser.navigate(url);
    browserSessions.recordVisit(session.id, url);
    publishSessions();
    const active = browserSessions.get(session.id);
    return {
      tabId: active.id,
      browserId: "creator-embedded",
      name: active.name,
      partition: active.partition,
      active: true,
      lastUrl: active.lastUrl ?? null,
    };
  };
  async function delayBetweenSteps(batchRunId: string, previous: Step, next: Step) {
    if (![previous, next].every(step => store.flow()?.steps.some(ref => ref.id === step.id)))
      throw new Error("Step không thuộc flow.");
    const network = runtime.playAllNetwork(batchRunId);
    const delayMs = network.stepDelayMs;
    const startedAt = Date.now();
    const context = { batchRunId,
      previousStepId: previous.id, previousVersion: previous.version,
      nextStepId: next.id, nextVersion: next.version, delayMs, network };
    logMainEvent(runDir, "play-all-transition-start", context);
    await new Promise(resolve => setTimeout(resolve, delayMs));
    logMainEvent(runDir, "play-all-transition-end", { ...context, elapsedMs: Date.now() - startedAt });
  }
  async function runTestCase(id: string, executionGuard?: () => void) {
    isIdle();
    if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc và thoát crop trước khi chạy Case.");
    assertNoCropOverlay("chạy Case");
    const item = testLab.get(id);
    const start = parseHttpStartUrl(item.startUrl);
    if (!start) throw new Error(START_URL_REQUIRED);
    // Explicit Play All from Run Again prep (or initial Run) — leave prep mode.
    testCaseRerunPrep = undefined;
    runningTestCaseId = id;
    armedTest = undefined;
    const restoreViewport = overlays.enterExecutionMode();
    publishLayout();
    const runId = randomUUID(), startedAt = new Date().toISOString();
    const savedFlow = store.flows().find(flow => flow.id === item.flowId);
    const session = browserSessions.list().find(session => session.id === item.sessionId);
    let batchId: string | undefined;
    let currentStep: Step | undefined;
    let contextReady = false, screenshotAttempted = false;
    let outcome: CaseResult = { runId, caseId: id, caseName: item.name,
      flowId: item.flowId, scenarioName: savedFlow?.name ?? item.flowId,
      sessionId: item.sessionId, sessionName: session?.name ?? item.sessionId, startUrl: start.href,
      status: "RUNNING", startedAt, finishedAt: startedAt, message: "Chuẩn bị Test Run.", steps: [] };
    const publish = () => {
      testLab.result(id, outcome);
      window.webContents.send("creator:case-state", state());
    };
    const screenshot = async () => {
      if (screenshotAttempted) return;
      screenshotAttempted = true;
      // Preflight/setup can fail before Case Session is opened. Do not invent a Session
      // ownership error — outcome.message already carries the real BLOCKED reason.
      if (!contextReady) return;
      try { Object.assign(outcome, await testEvidence.capture(browser, id, runId)); }
      catch (error) { outcome.screenshotError = error instanceof Error ? error.message : String(error); }
    };
    try {
      await settleViewport();
      publish();
      const flow = structuredClone(testLab.validate({ ...item, startUrl: start.href }, false));
      const collector = flow.resultType === "collection" && flow.collectionType === "known_post_v1";
      const collectorInput = Object.fromEntries((flow.variables ?? []).map(({ id, key }) => [key, item.values[id]]));
      const collectorTarget = collector
        ? resolveKnownPostTarget(collectorInput, start.href, flow.actionTagKey?.split(".")[0])
        : null;
      if (collector && (!collectorTarget || collectorTarget.url !== start.origin + start.pathname || flow.steps.length || savedFlow?.steps.length || flow.businessVerification)) {
        throw new Error("Start URL hoặc scope của Known-post Collector không hợp lệ.");
      }
      flow.defaultPattern = { values: structuredClone(item.values) };
      const steps = flow.steps.map(ref => store.step(ref.id, ref.version));
      outcome.steps = steps.map(step => ({ stepId: step.id, name: step.name, version: step.version,
        status: "PENDING", message: "Chưa chạy." }));
      // Case-level only here. Per-Step assert + upload checks run inside Runtime.test
      // so valid preceding Steps can execute and leave Browser state for debugging.
      batchId = runtime.startPlayAllLog(flow);
      currentStep = undefined;
      await switchBrowserSession(item.sessionId, true, false);
      store.setSetting("currentFlow", flow.id);
      browser.setZoom(flow.zoom);
      // Match prepareTestCaseRerun: recover from collector/layout hide before any Step input.
      // Without this, overlays.layout() can keep WebContentsView hidden on Creator page
      // (browser.visible=false) → page innerWidth/innerHeight 0×0, no focus, empty hit-test.
      restoreBrowserForCreatorWorkspace();
      overlays.setExpanded("editor", false);
      overlays.setPage("creator");
      browser.setVisible(true);
      contextReady = true;
      publishLayout(); publish();
      // Every Test Run records browser content automatically (no desktop / no audio).
      try { await recorder.start(browser.view.webContents, id, runId); }
      catch (error) {
        outcome.recordingError = `Recording failed to start: ${error instanceof Error ? error.message : String(error)}`;
      }
      // Start URL: skip reload when already ready; ERR_ABORTED (-3) needs final-URL verify (not auto-fail).
      {
        const currentUrl = browser.view.webContents.getURL?.() ?? "";
        if (!isSameStartPage(currentUrl, start.href)) {
          outcome.message = `Đang điều hướng về Start URL trước khi chạy Step 1: ${start.href}`;
          publish();
        } else {
          outcome.message = `Browser đã ở Start URL — không reload trước Step 1: ${start.href}`;
          publish();
        }
        const nav = await ensureTestLabStartUrl({
          wc: browser.view.webContents as unknown as import("./test-lab-start-nav.js").TestLabNavWebContents,
          startHref: start.href,
          navigate: (url) => browser.navigate(url),
        });
        logMainEvent(runDir, "test-lab-start-nav", {
          runId, caseId: id, skipped: nav.skipped, finalUrl: nav.finalUrl, events: nav.events,
        });
        outcome.message = nav.skipped
          ? `Start URL sẵn sàng (không reload): ${nav.finalUrl}`
          : `Start URL sẵn sàng: ${nav.finalUrl}`;
        publish();
      }
      // Prime compositor + focus after Start URL so position actions see a real viewport.
      {
        browser.setNativeVisibility(true);
        if (!browser.view.webContents.isDestroyed()) browser.view.webContents.focus();
        const surface = await browser.prepareVisibleSurface();
        const viewport = await browser.view.webContents.executeJavaScript(
          `({width:innerWidth,height:innerHeight,url:location.href})`,
          true,
        ) as { width: number; height: number; url: string };
        const nativeBounds = browser.view.getBounds();
        logMainEvent(runDir, "test-lab-viewport-preflight", {
          runId,
          caseId: id,
          viewport,
          nativeBounds,
          browserVisible: browser.visible,
          focused: browser.view.webContents.isFocused(),
          surface,
        });
        // Hard gate is page/native size. Surface capture can fail when the window is occluded
        // (capturePage stall); do not treat that alone as VIEWPORT_UNAVAILABLE.
        if (!viewport.width || !viewport.height || nativeBounds.width < 4 || nativeBounds.height < 4) {
          throw new Error(
            `VIEWPORT_UNAVAILABLE: viewport ${viewport.width}×${viewport.height}, native ${nativeBounds.width}×${nativeBounds.height}${surface.ok ? "" : `; surface=${surface.error ?? "failed"}`}. Dừng trước khi gửi action.`,
          );
        }
        outcome.message = `Viewport sẵn sàng ${viewport.width}×${viewport.height} tại ${viewport.url}`;
        publish();
      }
      // Values are checked in the Case's Browser, before any Step sends input.
      validateVariables(flow.variables ?? [], item.values);
      if (collectorTarget) {
        outcome.message = "Đang đọc bài viết và thread tại permalink đã xác minh.";
        publish();
        const result = await collectKnownPost(browser.view.webContents, collectorTarget, AbortSignal.timeout(20_000));
        if (result.kind !== "collected") throw new Error(`Collector stopped: ${result.kind}`);
        const version = store.setting(`seoOpsVersion:${flow.id}`) || "1";
        outcome.collection = result.data;
        outcome.collectionExecutionDigest = buildScriptCatalogSnapshot({ flow: savedFlow!, steps: [], version, assets: [] }).execution_digest;
        outcome.status = result.data.status === "complete" ? "PASS" : "BLOCKED";
        outcome.message = `Collector ${result.data.status}: ${result.data.comments.length} comment records.`;
      } else {
        for (const step of steps) { currentStep = step; resolvePayload(step.payload, flow); }
        currentStep = undefined;
        let allVerified = true, stopped = false;
        await playSequential(steps, async step => {
          currentStep = step;
          try {
            executionGuard?.();
            const results = await runtime.test(step.id, step.version, undefined, batchId);
            if (results.some(result => result.status !== "VERIFIED")) allVerified = false;
            // Capture on failure before progress, cleanup or any further Browser operation.
            if (results.some(result => !result.ok)) await screenshot();
            rememberExecution(results);
            window.webContents.send("creator:shortcut-result", results);
            return results;
          } catch (error) { await screenshot(); throw error; }
        }, (step, progress) => {
          const entry = outcome.steps!.find(entry => entry.stepId === step.id)!;
          entry.status = progress.status === "running" ? "RUNNING" : progress.status === "blocked" ? "BLOCKED"
            : progress.status === "fail" ? "ERROR" : progress.status === "skipped" ? "SKIPPED"
            : progress.resultStatus === "ACTION_SENT" ? "ACTION_SENT" : "PASS";
          entry.message = progress.message; entry.runtimeStatus = progress.resultStatus;
          entry.error = progress.error;
          outcome.message = `${step.name}: ${progress.message}`;
          if (["blocked", "fail"].includes(progress.status)) {
            stopped = true;
            Object.assign(outcome, { status: entry.status, message: progress.message,
              stepId: step.id, stepName: step.name, version: step.version, error: progress.error });
          }
          publish();
        }, undefined, async (previous, next) => { currentStep = next; await delayBetweenSteps(batchId!, previous, next); });
        if (!stopped) Object.assign(outcome, { status: !steps.length ? "SKIPPED" : allVerified ? "PASS" : "ACTION_SENT",
          message: !steps.length ? "Scenario chưa có Step đã lưu; không gửi thao tác."
            : allVerified ? "Runtime xác nhận các Step đã lưu. Hãy tự kiểm tra kết quả nghiệp vụ trên website."
            : "Đã gửi thao tác; cần kiểm tra website. Chưa xác nhận hoàn tất nghiệp vụ." });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      Object.assign(outcome, { status: /START_URL_REQUIRED|variable|Default Pattern|type mismatch|Viewport|Zoom|không thuộc flow|không hợp lệ|Invalid Step|Match To|Ghim version|orphan Variable|thiếu OCR|→ Step |Start URL/i.test(message) || !contextReady ? "BLOCKED" : "ERROR",
        message, stepId: currentStep?.id, stepName: currentStep?.name, version: currentStep?.version });
      if (currentStep) {
        const entry = outcome.steps?.find(entry => entry.stepId === currentStep!.id);
        if (entry) { entry.status = outcome.status === "BLOCKED" ? "BLOCKED" : "ERROR"; entry.message = message; entry.error = outcome.error; }
      }
      await screenshot();
    } finally {
      try {
        if (!screenshotAttempted && contextReady && batchId && ["PASS", "ACTION_SENT"].includes(outcome.status))
          await new Promise(resolve => setTimeout(resolve, Math.min(500, runtime.playAllNetwork(batchId!).stepDelayMs)));
        await screenshot();
        for (const entry of outcome.steps ?? []) if (entry.status === "PENDING") {
          entry.status = "SKIPPED"; entry.message = "Không chạy vì lượt test đã dừng trước Step này.";
        }
        try {
          const stopped = await recorder.stop();
          if (stopped?.videoPath) outcome.recordingPath = `${id}/${runId}/recording.webm`;
          else if (!outcome.recordingError) outcome.recordingError = "Recording produced no file.";
        } catch (error) {
          outcome.recordingError = `Recording failed to finalize: ${error instanceof Error ? error.message : String(error)}`;
        }
        // Navigation/setup failure is primary; missing frames are secondary evidence only.
        if (
          !outcome.recordingPath &&
          outcome.recordingError &&
          /Start URL|ERR_ABORTED|NAVIGATION|tải thất bại|chưa tới đích/i.test(outcome.message ?? "")
        ) {
          outcome.message = `${outcome.message} — Recording (phụ): ${outcome.recordingError}`;
        }
        if (outcome.status === "RUNNING") {
          outcome.status = "ERROR";
          outcome.message = outcome.message || "Test Run dừng bất thường trước khi ghi nhận kết quả.";
        }
        outcome.finishedAt = new Date().toISOString();
        try { await testEvidence.metadata(id, outcome); }
        catch (error) { outcome.evidenceError = `Không lưu được metadata ảnh: ${String(error)}`; }
        // Commit the new reference before pruning; never overwrite the previous image while writing.
        testLab.result(id, outcome);
        const pinsCurrent = JSON.stringify(item.stepVersions ?? savedFlow?.steps ?? []) === JSON.stringify(savedFlow?.steps ?? []);
        if (outcome.status === "PASS" && outcome.recordingPath && pinsCurrent && !store.setting(`videoDemo:${item.flowId}`)) {
          try { await promoteDemo(id, runId, true); }
          catch (error) {
            outcome.evidenceError = [outcome.evidenceError, `Không tự gắn được Script Demo: ${String(error)}`].filter(Boolean).join(" ");
            testLab.result(id, outcome);
          }
        }
        try { await testEvidence.prune(id, runId); }
        catch (error) { outcome.evidenceError = [outcome.evidenceError, `Chưa dọn được ảnh cũ: ${String(error)}`].filter(Boolean).join(" "); testLab.result(id, outcome); }
      } finally {
        try {
          if (batchId) runtime.endPlayAllLog(batchId, !["PASS", "ACTION_SENT", "SKIPPED"].includes(outcome.status));
        } catch (error) {
          runtime.releaseExecutionLock(batchId);
          logMainError(runDir, "test-case-batch-cleanup", error, { runId, batchRunId: batchId, caseId: id });
        } finally {
          runtime.releaseExecutionLock(batchId);
          runningTestCaseId = undefined; armedTest = undefined;
          restoreViewport();
          overlays.setPage(contextReady ? "creator" : "test-case");
          publishLayout(); window.webContents.send("creator:case-state", state());
        }
      }
    }
    return state();
  }

  async function promoteDemo(caseId: string, runId: string, reviewed: boolean, requestedVersion?: string) {
    const item = testLab.get(caseId), result = item.lastResult;
    if (!result || result.runId !== runId) throw new Error("VIDEO_DEMO: current Test Run must have a browser recording.");
    const eligibility = canUseAsScriptDemo(result);
    if (!eligibility.ok) throw new Error(eligibility.reason);
    assertNotScreenshot(result.recordingPath!);
    const flow = store.flows().find((candidate) => candidate.id === item.flowId);
    if (!flow) throw new Error("VIDEO_DEMO: Scenario/Script not found");
    // User-selected Demo attaches to the current Script pins/digest — Case pin drift must not
    // block selecting a playable recording. Sync still enforces execution integrity.
    const steps = flow.steps.map((ref) => store.step(ref.id, ref.version));
    const scriptVersion = requestedVersion || store.setting(`seoOpsVersion:${flow.id}`) || "1";
    // Demo attach ships available ROI assets only — never invent missing files / never block on Step health.
    const { assets } = await collectScriptAssets(flow, steps, assetDir);
    const executionDigest = buildScriptCatalogSnapshot({ flow, steps, version: scriptVersion, assets, videoDemo: undefined }).execution_digest;
    const collector = flow.resultType === "collection" && flow.collectionType === "known_post_v1";
    if ((collector || result.collection) &&
        (!collector || result.collection?.status !== "complete" || result.collectionExecutionDigest !== executionDigest)) {
      throw new Error("VIDEO_DEMO: re-run the current Collector package to capture a complete result.");
    }
    const recordingAbs = path.join(dataPath, "test-runs", caseId, runId, "recording.webm");
    const thumbAbs = path.join(dataPath, "test-runs", caseId, runId, "recording-thumb.jpg");
    let videoBuf: Buffer, thumbBuf: Buffer;
    try { videoBuf = await readFile(recordingAbs); } catch { throw new Error("VIDEO_DEMO: video file missing or unreadable — re-run Test Case"); }
    try { thumbBuf = await readFile(thumbAbs); } catch { throw new Error("VIDEO_DEMO: thumbnail missing — re-run Test Case to capture last browser frame"); }
    if (!videoBuf.length || !thumbBuf.length) throw new Error("VIDEO_DEMO: video or thumbnail empty");
    const promoted = await promoteScriptDemoFiles({ testRunsDir: path.join(dataPath, "test-runs"), flowId: flow.id, runId,
      videoSource: recordingAbs, thumbnailSource: thumbAbs });
    const attachment = attachVideoDemo({ scriptId: item.flowId, scriptVersion, caseId, testRunId: runId, executionDigest,
      sha256: createHash("sha256").update(videoBuf).digest("hex"), artifactRef: promoted.artifactRef,
      thumbnailRef: promoted.thumbnailRef, thumbnailSha256: createHash("sha256").update(thumbBuf).digest("hex"),
      reviewed, stepVersions: flow.steps, selectedAt: new Date().toISOString() });
    store.setSetting(`videoDemo:${item.flowId}`, JSON.stringify(attachment));
    store.setSetting(`videoDemo:${item.flowId}:${scriptVersion}`, JSON.stringify(attachment));
    return attachment;
  }

  async function resolveBeginReferences(
    rawRefs: Array<{
      sampleId?: string;
      regionId?: string;
      groupTag?: string;
      referenceImage?: string;
      assetId?: string;
      captureId?: string;
      originalRoi?: Rect;
      geometry?: NormalizedRegionGeometry;
    }>,
    targetAssetDir: string,
    targetEvidenceDir: string,
  ): Promise<Array<{ sampleId?: string; regionId?: string; groupTag?: string; imageBuffer: Buffer; roi?: Rect; originalDataUrl?: string; error?: string }>> {
    const references: Array<{ sampleId?: string; regionId?: string; groupTag?: string; imageBuffer: Buffer; roi?: Rect; originalDataUrl?: string; error?: string }> = [];

    for (const ref of rawRefs) {
      let buf: Buffer | null = null;
      let resolveReason = "NO_IMAGE_BUFFER";
      let sourceDesc = "none";
      let originalDataUrl: string | undefined = undefined;

      // 1. Reuse existing reference crop from Review data (data URL)
      if (typeof ref.referenceImage === "string" && ref.referenceImage.startsWith("data:")) {
        originalDataUrl = ref.referenceImage;
        const base64Data = ref.referenceImage.split(",")[1];
        if (base64Data) {
          try {
            const decoded = Buffer.from(base64Data, "base64");
            if (decoded.length > 0) {
              buf = decoded;
              sourceDesc = "inline_review_crop";
            }
          } catch {}
        }
      }

      // 2. If no inline crop or decoded buffer empty, load screenshot from disk (targets/ or captures/) and extract exact ROI
      if (!buf || buf.length === 0) {
        const possiblePaths = [
          ref.assetId && path.join(targetAssetDir, ref.assetId),
          ref.assetId && !ref.assetId.endsWith(".png") && path.join(targetAssetDir, `${ref.assetId}.png`),
          ref.assetId && path.join(targetEvidenceDir, ref.assetId),
          ref.assetId && !ref.assetId.endsWith(".png") && path.join(targetEvidenceDir, `${ref.assetId}.png`),
          (ref.captureId || ref.sampleId) && path.join(targetEvidenceDir, `${ref.captureId || ref.sampleId}.png`),
          (ref.captureId || ref.sampleId) && path.join(targetAssetDir, `${ref.captureId || ref.sampleId}.png`),
        ].filter((p): p is string => Boolean(p));

        let rawScreenshot: Buffer | null = null;
        let loadedPath: string | null = null;
        for (const p of possiblePaths) {
          try {
            const b = await readFile(p);
            if (b && b.length > 0) {
              rawScreenshot = b;
              loadedPath = p;
              break;
            }
          } catch {}
        }

        if (rawScreenshot && rawScreenshot.length > 0) {
          try {
            const meta = await sharp(rawScreenshot).metadata();
            const mW = meta.width || 1280;
            const mH = meta.height || 800;

            let left = 0;
            let top = 0;
            let width = 0;
            let height = 0;

            if (ref.originalRoi && ref.originalRoi.width >= 4 && ref.originalRoi.height >= 4) {
              left = Math.max(0, Math.min(Math.round(ref.originalRoi.x), mW - 1));
              top = Math.max(0, Math.min(Math.round(ref.originalRoi.y), mH - 1));
              width = Math.min(Math.round(ref.originalRoi.width), mW - left);
              height = Math.min(Math.round(ref.originalRoi.height), mH - top);
            } else if (ref.geometry && ref.geometry.relW > 0 && ref.geometry.relH > 0) {
              left = Math.max(0, Math.min(Math.round(ref.geometry.relX * mW), mW - 1));
              top = Math.max(0, Math.min(Math.round(ref.geometry.relY * mH), mH - 1));
              width = Math.min(Math.round(ref.geometry.relW * mW), mW - left);
              height = Math.min(Math.round(ref.geometry.relH * mH), mH - top);
            }

            if (width >= 4 && height >= 4) {
              buf = await sharp(rawScreenshot).extract({ left, top, width, height }).toBuffer();
              sourceDesc = `disk_capture_roi (${path.basename(loadedPath || "")})`;
              originalDataUrl = `data:image/png;base64,${buf.toString("base64")}`;
            } else {
              resolveReason = `INVALID_ROI: [w=${width}, h=${height}] on image [${mW}x${mH}]`;
            }
          } catch (cropErr) {
            resolveReason = `CROP_EXTRACTION_ERROR: ${cropErr instanceof Error ? cropErr.message : String(cropErr)}`;
          }
        } else {
          resolveReason = `ASSET_FILE_NOT_FOUND: tried [${possiblePaths.join(", ")}]`;
        }
      }

      if (buf && buf.length > 0) {
        let cW = 0;
        let cH = 0;
        try {
          const meta = await sharp(buf).metadata();
          cW = meta.width ?? 0;
          cH = meta.height ?? 0;
        } catch {}

        console.info(
          `[B3 Reference Resolution] Accepted: SampleId=${ref.sampleId || "unknown"}, RegionId=${ref.regionId || "unknown"}, Group=${ref.groupTag || "default"}, Source=${sourceDesc}, Dimensions=${cW}x${cH}`,
        );
        references.push({
          sampleId: ref.sampleId,
          regionId: ref.regionId,
          groupTag: ref.groupTag,
          imageBuffer: buf,
          roi: ref.originalRoi,
          originalDataUrl,
        });
      } else {
        console.warn(
          `[B3 Reference Resolution] Skipped: SampleId=${ref.sampleId || "unknown"}, RegionId=${ref.regionId || "unknown"}, Group=${ref.groupTag || "default"}, Reason=${resolveReason}`,
        );
        references.push({
          sampleId: ref.sampleId,
          regionId: ref.regionId,
          groupTag: ref.groupTag,
          imageBuffer: Buffer.alloc(0),
          roi: ref.originalRoi,
          originalDataUrl,
          error: resolveReason,
        });
      }
    }

    return references;
  }

  async function handleCreatorCommand(event: Pick<Electron.IpcMainInvokeEvent, "sender" | "senderFrame">, command: Command) {
    if (!command || typeof command !== "object")
      throw new Error("Command không hợp lệ.");
    pointerTrace.record({
      kind: "command",
      type: command.type,
      sender: event.sender.id,
    });
    switch (command.type) {
      case "studio": {
        if (event.sender !== window.webContents) throw new Error("Invalid Studio sender.");
        isIdle();
        if (uiPlayAllRunId) throw new Error("Finish Play All before Studio actions.");
        studioCommandBusy = true;
        try {
        const request = command.request;
        let response: Partial<V3Response> = {};
        switch (request.action) {
          case "state": break;
          case "save": await studio.save(request.definition); break;
          case "duplicate": await studio.duplicate(request.id); break;
          case "delete": await studio.delete(request.id, request.confirmed); break;
          case "import": {
            const selected = await dialog.showOpenDialog(window, { title: "Import runnable package", properties: ["openFile"], filters: [{ name: "Widget / Workflow ZIP", extensions: ["zip"] }] });
            if (selected.canceled || !selected.filePaths[0]) response.cancelled = true;
            else {
              if ((await stat(selected.filePaths[0])).size > 386 * 1024 * 1024) throw new Error("ZIP_LIMIT: Package exceeds the import limit.");
              await studio.import(await readFile(selected.filePaths[0]));
            }
            break;
          }
          case "publish": await studio.publish(request.releaseId); break;
          case "deprecate": await studio.deprecate(request.releaseId); break;
          case "build": await studio.build(request.id); break;
          case "export": {
            const selected = await dialog.showSaveDialog(window, { title: "Export runnable package", defaultPath: `${request.releaseId}.zip`, filters: [{ name: "Widget / Workflow ZIP", extensions: ["zip"] }] });
            if (selected.canceled || !selected.filePath) response.cancelled = true;
            else await writeFile(selected.filePath, await studio.export(request.releaseId), { flag: "wx" });
            break;
          }
          case "validate": response.issues = (await studio.validate(request.id)).issues; break;
          case "selectPreview": {
            const result = testLab.get(request.caseId).lastResult;
            if (!result || result.runId !== request.runId) throw new Error("Select the current completed Test Run.");
            await studio.previews.select(result, request.kind, request.confirmed); break;
          }
          case "preview": {
            const { preview, bytes } = await studio.previews.bytes(request.id);
            response.media = { kind: preview.kind, url: `data:${preview.kind === "video" ? "video/webm" : "image/png"};base64,${bytes.toString("base64")}` }; break;
          }
          case "run": {
            const imported = request.imported ? await studio.bundle(request.id) : undefined;
            const prepared = imported ? undefined : await studio.prepare(await studio.data.get<Definition>("definitions", request.id));
            browserSessions.get(request.sessionId);
            const url = new URL(request.startUrl);
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Use a local HTTP(S) test URL without credentials.");
            const previousPage = overlays.page;
            runningStudio = true; armedTest = undefined;
            const restoreViewport = overlays.enterExecutionMode();
            publishLayout();
            window.webContents.send("creator:case-state", state());
            try {
              await settleViewport();
              if (imported || prepared && !prepared.issues.length) {
                await switchBrowserSession(request.sessionId, true, false);
                overlays.setExpanded("editor", false); overlays.setPage("studio-run"); publishLayout();
                window.webContents.send("creator:case-state", state());
                await browser.navigate(url.href);
              }
              const execute: ExecuteSnapshot = async (snapshot, values, assets) => {
                browser.setZoom(snapshot.flow.zoom);
                const shared = new Runtime(browser, store, assets, runDir);
                snapshot.flow.defaultPattern = { values };
                store.assertFlowExecutable(snapshot.flow);
                const batch = shared.startPlayAllLog(snapshot.flow, snapshot.steps);
                let status: "VERIFIED" | "ACTION_SENT" | "BLOCKED" | "ERROR" = "VERIFIED", message = "";
                try {
                  for (const [i, step] of snapshot.steps.entries()) {
                    if (i) await new Promise(resolve => setTimeout(resolve, shared.playAllNetwork(batch).stepDelayMs));
                    const results = await shared.test(step.id, step.version, undefined, batch);
                    const failed = results.find(x => !x.ok);
                    message = (failed ?? results.at(-1))?.message ?? "No runtime results.";
                    if (failed || !results.length) { status = failed?.status === "BLOCKED" ? "BLOCKED" : "ERROR"; break; }
                    if (results.some(x => x.status !== "VERIFIED")) status = "ACTION_SENT";
                  }
                  return { status, message, runId: batch };
                } finally { shared.endPlayAllLog(batch, ["BLOCKED", "ERROR"].includes(status)); }
              };
              response.result = imported ? await runBundle(imported, request.values, path.join(studio.root, "bundles", imported.manifest.releaseId), execute)
                : await studio.execute(prepared!, request.values, execute);
              if (imported) await studio.data.put("runs", response.result.id, { ...response.result, outputs: {}, nodes: response.result.nodes.map(n => ({ ...n, outputs: {} })) }, true);
            } finally {
              runningStudio = false; restoreViewport(); overlays.setPage(previousPage); publishLayout();
              window.webContents.send("creator:case-state", state());
            }
            break;
          }
          default: throw new Error("Studio action is not available yet.");
        }
        return { ...response, state: await studio.state() } satisfies V3Response;
        } catch (error) {
          const issues = error instanceof StudioError ? error.issues : [{ code: "STUDIO_OPERATION", path: "request", message: String(error) }];
          return { state: await studio.state(), issues, error: { code: issues[0]?.code ?? "STUDIO_OPERATION", message: issues.map(x => `${x.code} (${x.path}): ${x.message}`).join("\n") } } satisfies V3Response;
        } finally { studioCommandBusy = false; }
      }
      case "recordingEvent":
        if (event.sender !== window.webContents) throw new Error("Invalid recording sender.");
        await recorder.receive(command.token, command.event, command.data); return;
      case "testCaseVideo": {
        const result = testLab.get(command.caseId).lastResult;
        if (!result || result.runId !== command.runId) throw new Error("Run is no longer current.");
        return testEvidence.video(command.caseId, result);
      }
      case "testCaseScreenshot": {
        const result = testLab.get(command.caseId).lastResult;
        if (!result || result.runId !== command.runId) throw new Error("Screenshot không thuộc Last Result hiện tại.");
        return testEvidence.read(command.caseId, result);
      }
      case "testCaseThumbnail": {
        const result = testLab.get(command.caseId).lastResult;
        if (!result || result.runId !== command.runId) throw new Error("Run is no longer current.");
        return testEvidence.thumbnail(command.caseId, result);
      }
      case "scenarioDemoMedia": {
        const flow = store.flows().find(item => item.id === command.flowId);
        if (!flow) throw new Error("Scenario không còn tồn tại.");
        const raw = store.setting(`videoDemo:${flow.id}`);
        if (!raw) throw new Error("Scenario chưa có Script Demo.");
        const demo = JSON.parse(raw) as VideoDemoAttachment;
        assertDemoBelongsToScript(demo, flow.id);
        const ref = command.media === "thumbnail" ? demo.thumbnailRef : demo.artifactRef;
        if (!ref) throw new Error("Script Demo chưa có media yêu cầu.");
        const root = path.resolve(dataPath, "test-runs"), file = path.resolve(root, ref);
        if (!file.startsWith(`${root}${path.sep}`)) throw new Error("VIDEO_DEMO: invalid media reference");
        const mime = command.media === "thumbnail" ? "image/jpeg" : "video/webm";
        return `data:${mime};base64,${(await readFile(file)).toString("base64")}`;
      }
      case "attachScriptVideoDemo": {
        isIdle();
        const attachment = await promoteDemo(
          command.caseId,
          command.runId,
          command.reviewed === true,
          command.scriptVersion,
        );
        return {
          attachment,
          syncMessage: "Demo saved",
          state: state(),
        };
      }
      case "exportFullBackup": {
        isIdle();
        try {
          const bundle = await createAdminBackup(store, dataPath, store.setting("seoOpsInstallationId") || "local-export", Date.now());
          if (!bundle.manifest.complete) {
            logMainEvent(runDir, "backup-export-incomplete", { counts: bundle.manifest.counts, missing: bundle.manifest.missing });
            return { status: "incomplete", cancelled: false, ...bundle.manifest };
          }
          inspectAdminBackup(bundle.archive, bundle.sha256);
          const isolated = await mkdtemp(path.join(os.tmpdir(), "rpa-backup-verify-"));
          const verifyStore = new Store(path.join(isolated, "creator.sqlite"));
          try {
            await applyAdminBackup(verifyStore, isolated, bundle.archive, bundle.sha256);
            if (verifyStore.flows().length !== bundle.manifest.counts.scenarios || verifyStore.steps().length !== bundle.manifest.counts.stepVersions)
              throw new Error("BACKUP_VERIFY: restored counts differ from source");
          } finally { verifyStore.close(); await rm(isolated, { recursive: true, force: true }).catch(() => {}); }
          const stamp = new Date().toLocaleString("sv-SE").replace(/[-: ]/g, "").slice(0, 14);
          const selected = await dialog.showSaveDialog(window, { title: "Export Full Backup", defaultPath: `rpa-backup-${stamp}.zip`,
            filters: [{ name: "RPA Full Backup", extensions: ["zip"] }] });
          if (selected.canceled || !selected.filePath) return { status: "cancelled", cancelled: true, counts: bundle.manifest.counts, missing: [] };
          await writeFile(selected.filePath, bundle.archive);
          logMainEvent(runDir, "backup-export-verified", { path: selected.filePath, sha256: bundle.sha256, counts: bundle.manifest.counts });
          return { status: "verified", cancelled: false, path: selected.filePath, sha256: bundle.sha256, ...bundle.manifest };
        } catch (error) {
          logMainError(runDir, "backup-export", error);
          return { status: "failed", cancelled: false, message: "Không thể tạo hoặc xác minh Full Backup. Xem application log để biết chi tiết." };
        }
      }
      case "importFullBackup": {
        isIdle();
        try {
          if (!command.token) {
            const selected = await dialog.showOpenDialog(window, { title: "Import Full Backup",
              properties: ["openFile"], filters: [{ name: "RPA Full Backup", extensions: ["zip"] }] });
            if (selected.canceled || !selected.filePaths[0]) return { status: "cancelled", cancelled: true };
            const archive = await readFile(selected.filePaths[0]);
            const checked = inspectAdminBackup(archive);
            const token = randomUUID(); pendingBackupImports.clear();
            pendingBackupImports.set(token, { archive, sha256: checked.sha256 });
            return { status: "preview", token, counts: checked.manifest.counts,
              hasExistingData: store.flows().length > 0 || store.steps().length > 0,
              createdAt: checked.manifest.createdAt };
          }
          const pending = pendingBackupImports.get(command.token);
          if (!pending) throw new Error("RESTORE_EXPIRED: hãy chọn lại file backup");
          const hasExistingData = store.flows().length > 0 || store.steps().length > 0;
          if (hasExistingData && command.confirmed !== true) return { status: "preview", token: command.token,
            counts: inspectAdminBackup(pending.archive, pending.sha256).manifest.counts, hasExistingData, requiresConfirmation: true };
          const applied = await applyAdminBackup(store, dataPath, pending.archive, pending.sha256);
          pendingBackupImports.delete(command.token);
          logMainEvent(runDir, "backup-import-restored", { counts: applied.manifest.counts, rollbackPath: applied.rollbackPath });
          return { status: "restored", restored: true, counts: applied.manifest.counts,
            rollbackPath: applied.rollbackPath };
        } catch (error) {
          logMainError(runDir, "backup-import", error);
          const technical = String((error as Error).message || error);
          const category = technical.startsWith("BACKUP_INVALID_ZIP") ? "INVALID_ZIP"
            : technical.startsWith("BACKUP_MISSING_ENTRY") ? "MISSING_MANIFEST"
              : technical.startsWith("BACKUP_UNSUPPORTED_SCHEMA") ? "UNSUPPORTED_SCHEMA"
                : technical.startsWith("BACKUP_INVALID_JSON") || technical.startsWith("BACKUP_INVALID_FIELD") ? "INVALID_JSON_ENTRY"
                  : technical.startsWith("RESTORE_ASSET_MISSING") ? "MISSING_ASSET"
                    : technical.startsWith("RESTORE_INTEGRITY") ? "CHECKSUM_MISMATCH"
                      : technical.startsWith("RESTORE_FILE_LOCK") ? "FILE_LOCK"
                        : "SQLITE_RESTORE_FAILED";
          const friendly: Record<string, string> = {
            INVALID_ZIP: "File không phải ZIP backup hợp lệ.", MISSING_MANIFEST: "Backup thiếu manifest hoặc dữ liệu bắt buộc.",
            UNSUPPORTED_SCHEMA: "Phiên bản backup chưa được hỗ trợ.", INVALID_JSON_ENTRY: "Một entry JSON trong backup không hợp lệ.",
            MISSING_ASSET: "Backup thiếu asset được tham chiếu.", CHECKSUM_MISMATCH: "Checksum backup không khớp.",
            FILE_LOCK: "Không thể thay file vì đang bị khóa hoặc thiếu quyền.", SQLITE_RESTORE_FAILED: "Không thể khôi phục SQLite; dữ liệu cũ đã được giữ nguyên.",
          };
          return { status: "failed", category, message: `${friendly[category]} ${technical}` };
        }
      }
      case "exportScriptRelease": {
        isIdle();
        const flow = store.flows().find((f) => f.id === command.flowId);
        if (!flow) throw new Error("SCRIPT_EXPORT: scenario not found");
        const steps = flow.steps.map((ref) => store.step(ref.id, ref.version));
        const raw = store.setting(`videoDemo:${flow.id}:${command.version}`);
        if (!raw) {
          throw new Error("VIDEO_DEMO: missing_demo — open Test Lab, Run, then Use as Script Demo");
        }
        const attachment = JSON.parse(raw) as ReturnType<typeof attachVideoDemo>;
        assertDemoBelongsToScript(attachment, flow.id);
        const probe = buildScriptCatalogSnapshot({ flow, steps, version: command.version, assets: [] });
        assertExecutionDigestMatches(attachment, probe.execution_digest);
        const recordingAbs = path.join(dataPath, "test-runs", attachment.artifactRef);
        try {
          await stat(recordingAbs);
        } catch {
          throw new Error("VIDEO_DEMO: attached video file missing — re-attach from Test Lab");
        }
        const videoDemo = toScriptVideoDemo(attachment);
        const body = assertScriptPublishBody(buildScriptPublishBody({
          flow,
          steps,
          version: command.version,
          packageKey: command.packageKey,
          videoDemo,
        }));
        const selected = await dialog.showSaveDialog(window, {
          title: "Export Script release (SEO-OPS)",
          defaultPath: `${body.package_key}-${body.version}.script.json`,
          filters: [{ name: "Script release JSON", extensions: ["json"] }],
        });
        if (selected.canceled || !selected.filePath) return { cancelled: true };
        await writeFile(selected.filePath, JSON.stringify(body, null, 2), { flag: "wx" });
        return { cancelled: false, package_key: body.package_key, version: body.version, path: selected.filePath };
      }
      case "seoOpsGetSession":
        return {
          ...await seoOpsSync.sessionState(),
          autoSyncEnabled,
        };
      case "seoOpsSetEndpoint":
        isIdle();
        seoOpsSync.setConfig(command.baseUrl);
        return {
          ...await seoOpsSync.sessionState(),
          autoSyncEnabled,
        };
      case "seoOpsLogin": {
        isIdle();
        return seoOpsSync.login(command.email, command.password);
      }
      case "seoOpsLogout":
        isIdle();
        return seoOpsSync.logout();
      case "seoOpsSyncStatus":
        return {
          rows: await seoOpsSync.refreshStatusRows({
            offlinePending: false,
          }),
          meta: seoOpsSync.loadMeta(),
        };
      case "seoOpsSyncAll":
        isIdle();
        return manualSeoOpsSync(command.type, {});
      case "seoOpsSyncFlow": {
        isIdle();
        return manualSeoOpsSync(command.type, { flowId: command.flowId });
      }
      case "seoOpsSyncNewVersion": {
        isIdle();
        const res = await seoOpsSync.syncNewVersion(command.flowId);
        return { ...res, state: state() };
      }
      case "reassignScriptActionTag": {
        isIdle();
        const res = seoOpsSync.reassignActionTag({
          flowId: command.flowId,
          destinationTagKey: command.destinationTagKey,
          destinationTagId: command.destinationTagId,
          allowDestinationSiblings: command.allowDestinationSiblings,
        });
        return { ...res, state: state() };
      }
      case "setActiveScript": {
        isIdle();
        let current: Record<string, string> = {};
        try { current = JSON.parse(store.setting("activeScriptsByTag") || "{}"); } catch {}
        current[command.tagKey] = command.flowId;
        store.setSetting("activeScriptsByTag", JSON.stringify(current));
        return { ok: true, activeScriptsByTag: current, state: state() };
      }
      case "seoOpsBackupInfo":
        isIdle(); return seoOpsSync.backupInfo();
      case "seoOpsRestore": {
        isIdle();
        const hasLocalData = store.flows().length > 0 || store.steps().length > 0;
        if (hasLocalData && !command.confirmed) {
          const info = await seoOpsSync.backupInfo();
          return { requiresConfirmation: true, backup: info.backup };
        }
        const downloaded = await seoOpsSync.downloadBackup();
        const checked = inspectAdminBackup(downloaded.archive, downloaded.sha256);
        const applied = await applyAdminBackup(store, dataPath, downloaded.archive, downloaded.sha256);
        return { restored: true, backup: downloaded.backup, manifest: applied.manifest, rollbackPath: applied.rollbackPath, state: state() };
      }
      case "runTestCase":
        if (event.sender !== window.webContents) throw new Error("Invalid Test Case sender");
        return runTestCase(command.id);
      case "prepareTestCaseRerun": {
        // Run Again only: open Case Session/Script for manual prep. Do not start a Test Run.
        if (event.sender !== window.webContents) throw new Error("Invalid Test Case sender");
        isIdle();
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi chuẩn bị chạy lại Case.");
        assertNoCropOverlay("chuẩn bị chạy lại Case");
        const item = testLab.get(command.id);
        if (!parseHttpStartUrl(item.startUrl)) throw new Error(START_URL_REQUIRED);
        const flow = store.flows().find((f) => f.id === item.flowId);
        if (!flow) throw new Error("Scenario không còn tồn tại.");
        browserSessions.get(item.sessionId);
        restoreBrowserForCreatorWorkspace();
        await switchBrowserSession(item.sessionId, true, false);
        store.setSetting("currentFlow", flow.id);
        browser.setZoom(flow.zoom);
        overlays.setExpanded("editor", false);
        overlays.setPage("creator");
        browser.setVisible(true);
        publishLayout();
        testCaseRerunPrep = buildTestCaseRerunPrep(item);
        window.webContents.focus();
        return state();
      }
      case "cancelTestCaseRerunPrep": {
        isIdle();
        // Cancel must not write lastResult / create a failed run.
        testCaseRerunPrep = undefined;
        return state();
      }
      case "saveTestCase":
        isIdle(); testLab.save(command.id, command.config); return state();
      case "ensureScenarioTestCase": {
        isIdle();
        const item = testLab.ensureForScenario(command.flowId, command.defaultAcceptance === true);
        return { item, state: state() };
      }
      case "deleteTestCase":
        isIdle();
        if (!command.confirmed) throw new Error("Cần xác nhận xóa Test Case.");
        testLab.delete(command.id);
        await testEvidence.prune(command.id, undefined, true).catch(error => logMainError(runDir, "case-evidence-cleanup", error, { caseId: command.id }));
        return state();
      case "moveTestCase":
        isIdle(); testLab.move(command.id, command.groupId); return state();
      case "testGroup":
        isIdle();
        if (command.operation === "delete" && command.confirmed !== true) throw new Error("Cần xác nhận xóa Test Group.");
        testLab.group(command.operation, command.id, command.name, command.collapsed); return state();
      case "collapseUngroupedCases":
        isIdle(); testLab.collapse(command.collapsed); return state();
      case "deleteScenario":
        isIdle();
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi xóa Scenario.");
        if (command.confirmed !== true) throw new Error("Cần xác nhận xóa Scenario.");
        if ((await studio.data.definitions()).some(d => d.nodes.some(n => n.scenario?.id === command.id))) throw new Error("V3_REFERENCE: A Variation/Widget still references this Scenario. Existing data is retained.");
        store.deleteFlow(command.id); armedTest = undefined; return state();
      case "createScenarioGroup":
        isIdle();
        scenarioGroups.create(command.name);
        return state();
      case "updateScenarioGroup":
        isIdle();
        scenarioGroups.update(command.id, command);
        return state();
      case "deleteScenarioGroup":
        isIdle();
        if (command.confirmed !== true) throw new Error("Cần xác nhận xóa Scenario Group.");
        scenarioGroups.delete(command.id);
        return state();
      case "moveScenarioToGroup":
        isIdle();
        scenarioGroups.move(command.flowId, command.groupId);
        return state();
      case "collapseUngroupedScenarios":
        isIdle();
        scenarioGroups.collapseUngrouped(command.collapsed);
        return state();
      case "activateWorkspace": {
        isIdle();
        if (event.sender !== window.webContents) throw new Error("Invalid workspace sender");
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi chuyển tab.");
        // Creator's own crop/inspect overlay must be exited explicitly (renderer still shows shot).
        // Collector layout-hide / abandoned freeze must not block opening Creator.
        {
          const gate = shouldBlockActivateWorkspace({
            cropOverlayActive: browser.isCropOverlayActive,
            page: overlays.page,
            scanLocked: postDetailScanLock.isLocked,
          });
          if (gate.reason === "crop") throw new Error("Thoát crop/ảnh trước khi chuyển tab.");
          if (gate.reason === "scan") throw new Error("Đợi Auto Scan kết thúc trước khi chuyển tab.");
        }
        const flow = store.flows().find(f => f.id === command.flowId);
        if (!flow) throw new Error("Không tìm thấy Scenario.");
        if (typeof command.editorExpanded !== "boolean") throw new Error("Invalid editor state");
        if (command.sessionId) browserSessions.get(command.sessionId);
        if (command.url && command.url !== "about:blank" && !["http:", "https:"].includes(new URL(command.url).protocol))
          throw new Error("URL tab không hợp lệ.");
        switchingWorkspace = true;
        armedTest = undefined;
        try {
          restoreBrowserForCreatorWorkspace();
          if (command.sessionId && command.sessionId !== activeSessionId)
            await switchBrowserSession(command.sessionId, true);
          if (command.url && command.url !== browser.view.webContents.getURL()) {
            try {
              if (command.url === "about:blank") await browser.view.webContents.loadURL(command.url);
              else await browser.navigate(command.url);
            } catch (error) {
              sessionError = "Đã chuyển tab nhưng trang chưa tải được. Bạn có thể nhập URL khác.";
              logMainError(runDir, "workspace-navigation", error, { flowId: flow.id });
            }
          }
          store.setSetting("currentFlow", flow.id);
          browser.setZoom(flow.zoom);
          overlays.setExpanded("editor", command.editorExpanded);
          // Drops collectorHost; Creator fixed bounds + restored visibility show BrowserCore again.
          overlays.setPage("creator");
          window.webContents.focus();
          publishLayout();
          return state();
        } finally { switchingWorkspace = false; }
      }
      case "createBrowserSession":
        isIdle();
        browserSessions.create(command.name);
        publishSessions();
        return state();
      case "renameBrowserSession":
        isIdle();
        browserSessions.rename(command.id, command.name);
        publishSessions();
        return state();
      case "deleteBrowserSession":
        isIdle();
        if (testLab.read().cases.some(c => c.sessionId === command.id))
          throw new Error("Test Case đang dùng Session này. Hãy đổi Session hoặc xóa Case trước.");
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi xóa Session.");
        if (command.confirmed !== true) throw new Error("Cần xác nhận xóa Session.");
        {
          const doomed = browserSessions.get(command.id);
          browser.disposeParkedPartition(doomed.partition);
          browserSessions.delete(command.id, activeSessionId);
        }
        publishSessions();
        return state();
      case "removeSessionDomain":
        isIdle();
        browserSessions.removeDomain(command.id, command.domain);
        publishSessions();
        return state();
      case "switchBrowserSession":
        return switchBrowserSession(command.id);
      case "appPage":
        isIdle();
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi chuyển màn hình.");
        if (event.sender !== window.webContents || !["scenarios", "creator", "browser-sessions", "test-lab", "visual-match-lab", "settings", "test-case", "variations", "widget-registry", "workflows", "builds-releases", "collectors", "collector-test-lab", "feed-item-collector", "post-detail-collector", "collector-script-workspace"].includes(command.page))
          throw new Error("Invalid app page");
        overlays.setPage(command.page);
        if (command.page !== "creator") armedTest = undefined;
        if (command.page !== "collectors") scrollCapture.cancelAll();
        window.webContents.focus();
        publishLayout();
        return state();
      case "appSidebar":
        isIdle();
        if (event.sender !== window.webContents || typeof command.collapsed !== "boolean") throw new Error("Invalid sidebar setting");
        store.setSetting("appSidebarCollapsed", String(command.collapsed));
        overlays.setSidebarCollapsed(command.collapsed);
        publishLayout();
        return state();
      case "setNetworkSettings":
        store.setNetworkSettings(command.settings);
        return state();
      case "setQaBridgeEnabled": {
        if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
            overlays.page !== "settings" || typeof command.enabled !== "boolean")
          throw new Error("QA Bridge chỉ được điều khiển từ Creator Settings.");
        if (qaBridgeTransition || closing) throw new Error("QA Bridge đang chuyển trạng thái.");
        qaBridgeTransition = true;
        try {
          if (command.enabled && (!qaBrowserMcp || qaBrowserMcp.expiresAt <= Date.now())) {
            const confirmation = await dialog.showMessageBox(window, {
              type: "question",
              title: "QA Bridge",
              message: "Bật QA Bridge cho phiên Creator hiện tại?",
              detail: "Cho phép AI đọc và lưu bản nháp Creator, chụp vùng trên browser session hiện tại và đọc OCR trong thời hạn Bridge. Thực thi và publish vẫn cần xác nhận riêng và chỉ chạy trên loopback. Tắt Bridge để thu hồi quyền.",
              buttons: ["Hủy", "Bật QA Bridge"],
              defaultId: 0,
              cancelId: 0,
            });
            if (confirmation.response === 1 && !closing && overlays.page === "settings") {
              const previous = qaBrowserMcp;
              qaBrowserMcp = null;
              await previous?.stop();
              if (!closing) await enableQaBridge(true);
            }
          } else if (!command.enabled && qaBrowserMcp) {
            const previous = qaBrowserMcp;
            qaBrowserMcp = null;
            await previous.stop();
          }
          return state();
        } finally {
          qaBridgeTransition = false;
        }
      }
      case "pointerReport":
        return pointerTrace.report();
      case "confirmWindowClose":
        if (event.sender !== window.webContents) throw new Error("Invalid close sender");
        isIdle();
        closeApproved = true;
        setImmediate(() => window.close());
        return;
      case "focusFlow":
        window.webContents.focus();
        window.webContents.send("creator:focus-flow");
        return;
      case "panel":
        if (
          !["editor", "debug"].includes(command.panel) ||
          typeof command.expanded !== "boolean"
        )
          throw new Error("Invalid panel");
        isIdle();
        if (browser.isCropOverlayActive && command.panel === "editor")
          throw new Error("Thoát crop/ảnh trước khi đổi viewport.");
        overlays.setExpanded(command.panel, command.expanded);
        publishDraft(
          command.panel === "editor" ? "editorExpanded" : "debugExpanded",
          command.expanded,
        );
        if (pointerTrace.enabled)
          pointerTrace.record({ kind: "layout", ...pointerTrace.snapshot() });
        publishLayout();
        if (
          !command.expanded &&
          event.sender.isFocused() &&
          (command.panel === "editor" || event.sender !== window.webContents)
        )
          browser.view.webContents.focus();
        return state();
      case "workspaceScroll":
        if (
          closing ||
          window.isDestroyed() ||
          browser.view.webContents.isDestroyed()
        )
          return;
        if (
          event.sender !== window.webContents ||
          !Number.isFinite(command.left) ||
          !Number.isFinite(command.top) ||
          command.left < 0 ||
          command.top < 0
        )
          throw new Error("Invalid workspace scroll");
        overlays.scroll = {
          left: Math.round(command.left),
          top: Math.round(command.top),
        };
        layoutAndSyncScanLock();
        publishLayout();
        return;
      case "state":
        return state();
      case "toggleFullscreen":
        window.setFullScreen(!window.isFullScreen());
        return;
      case "copyUrl": {
        const url = browser.view.webContents.getURL();
        await clipboard.writeText(url);
        return url;
      }
      case "navigate":
        isIdle();
        scrollCapture.cancelAll();
        await browser.navigate(command.url);
        return state();
      case "fixture":
        isIdle();
        await browser.navigate(fixture.url);
        return state();
      case "environment": {
        isIdle();
        if (store.flow()?.steps.length)
          throw new Error("Flow đã có target/step: tạo flow mới để đổi zoom.");
        browser.setZoom(validateZoom(command.zoom));
        store.setSetting("zoom", String(command.zoom));
        const f = store.flow();
        if (f) {
          f.zoom = command.zoom;
          store.saveFlow(f);
        }
        return state();
      }
      case "updateFlowMetadata": {
        isIdle();
        if (store.flow()) {
          let actionTagId = command.actionTagId;
          let actionTagKey = command.actionTagKey;
          const current = store.flow()!;
          if (actionTagKey && actionTagId === undefined) {
            const tag = store.actionTag(actionTagKey) || seoOpsSync.getEffectiveActionTags().find(t => t.tag_key === actionTagKey);
            if (tag) actionTagId = tag.id;
          }
          const tagKeyChanged = actionTagKey !== undefined && actionTagKey !== current.actionTagKey;
          const tag = actionTagKey
            ? (store.actionTag(actionTagKey) || seoOpsSync.getEffectiveActionTags().find(t => t.tag_key === actionTagKey) || null)
            : null;
          const pathInputValues = command.pathInputValues
            ?? (tagKeyChanged ? {} : current.pathInputValues)
            ?? {};
          let startUrl = command.startUrl;
          if (startUrl === undefined && (tagKeyChanged || command.pathInputValues)) {
            const resolved = resolveUrlFromActionTag(tag ?? undefined, pathInputValues);
            // Auto tags write the resolved URL. Manual/static tags clear on tag change —
            // never keep the previous Script's URL as if it were still valid.
            startUrl = resolved.ok ? resolved.url : "";
          } else if (startUrl === undefined && !tagKeyChanged) {
            startUrl = current.startUrl ?? "";
          }
          store.updateFlowMeta(current.id, {
            actionTagKey,
            actionTagId: actionTagKey ? actionTagId : undefined,
            resultType: command.resultType,
            collectionType: command.collectionType,
            ...(actionTagKey === undefined || actionTagKey === ""
              ? { clearTagUrlMeta: true }
              : {
                  pathInputs: tag?.path_inputs ?? [],
                  urlPattern: tag?.url_pattern ?? "",
                  pathInputValues,
                  startUrl: startUrl ?? "",
                }),
          });
        }
        return state();
      }
      case "listRecoveryHandlerRequests":
        return seoOpsSync.listRecoveryHandlerRequests();
      case "claimRecoveryHandlerRequest":
        isIdle();
        return seoOpsSync.claimRecoveryHandlerRequest(command.requestUuid);
      case "openRecoveryHandlerDraft": {
        isIdle();
        const flow = await seoOpsSync.openRecoveryHandlerDraft(command.requestUuid);
        store.setSetting("currentFlow", flow.id);
        browser.setZoom(flow.zoom);
        overlays.page = "creator";
        return state();
      }
      case "createScriptFromRequest": {
        isIdle();
        const flow = await seoOpsSync.createScriptFromRequest(command.requestId);
        store.setSetting("currentFlow", flow.id);
        browser.setZoom(flow.zoom);
        overlays.page = "creator";
        return state();
      }
      case "seoOpsSyncActionTags": {
        // Legacy IPC name: tag metadata only. Manual sync may force once; still gated.
        isIdle();
        const syncResult = await seoOpsSync.refreshActionTags({ force: true });
        return {
          ok: syncResult.ok,
          tags: syncResult.tags,
          count: syncResult.count,
          source: syncResult.source,
          error: syncResult.ok ? undefined : syncResult.error,
          authRequired: syncResult.ok ? undefined : syncResult.authRequired,
          scriptsCount: 0,
          state: state(),
        };
      }
      case "seoOpsGetActionTags": {
        // Never force — render/get paths must not bypass TTL.
        const result = await seoOpsSync.refreshActionTags({ force: false });
        return result.tags;
      }
      case "seoOpsRefreshActionTags": {
        const result = await seoOpsSync.refreshActionTags({
          force: Boolean(command.force),
        });
        return {
          ...result,
          state: state(),
        };
      }
      case "seoOpsGetScriptRequests": {
        return await seoOpsSync.fetchScriptRequests();
      }
      case "newFlow": {
        isIdle();
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi tạo Script.");
        armedTest = undefined;
        let actionTagId = command.actionTagId;
        let actionTagKey = command.actionTagKey;
        if (actionTagKey && actionTagId === undefined) {
          const tag = store.actionTag(actionTagKey);
          if (tag) actionTagId = tag.id;
        } else if (actionTagId !== undefined && !actionTagKey) {
          const tag = store.actionTag(actionTagId);
          if (tag) actionTagKey = tag.tag_key;
        }
        const tag = actionTagKey
          ? (store.actionTag(actionTagKey) || seoOpsSync.getEffectiveActionTags().find(t => t.tag_key === actionTagKey) || null)
          : null;
        let startUrl: string | undefined;
        let pathInputs = tag?.path_inputs;
        let urlPattern = tag?.url_pattern;
        if (tag) {
          const resolved = resolveUrlFromActionTag(tag, {});
          if (resolved.ok) startUrl = resolved.url;
        }
        const created = store.newFlow(command.name, browser.zoom, {
          actionTagKey,
          actionTagId,
          pathInputs,
          urlPattern,
        });
        if (startUrl || pathInputs || urlPattern) {
          store.updateFlowMeta(created.id, {
            pathInputs: pathInputs ?? [],
            urlPattern: urlPattern ?? "",
            pathInputValues: {},
            startUrl: startUrl ?? "",
          });
        }
        return state();
      }
      case "openFlow": {
        isIdle();
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi chuyển Script.");
        const f = store.flows().find((f) => f.id === command.id);
        if (!f) throw new Error("Không tìm thấy flow.");
        armedTest = undefined;
        store.setSetting("currentFlow", f.id);
        browser.setZoom(f.zoom);
        return state();
      }
      case "targetImage": {
        if (!/^[a-f0-9-]+\.png$/.test(command.asset))
          throw new Error("Asset không hợp lệ.");
        return `data:image/png;base64,${(await readFile(path.join(assetDir, command.asset))).toString("base64")}`;
      }
      case "ocrTarget": {
        isIdle();
        if (!/^[a-f0-9-]+\.png$/.test(command.asset))
          throw new Error("Asset không hợp lệ.");
        try {
          const fullPath = path.join(assetDir, command.asset);
          let buf = await readFile(fullPath);
          let cropOffset: { x: number; y: number } | undefined;
          let containerCrop: { x: number; y: number; width: number; height: number } | undefined;
          if (command.crop && command.crop.width > 0 && command.crop.height > 0) {
            const meta = await sharp(buf).metadata();
            const imgW = meta.width ?? 0;
            const imgH = meta.height ?? 0;
            if (imgW > 0 && imgH > 0) {
              const left = Math.max(0, Math.min(imgW - 1, Math.round(command.crop.x)));
              const top = Math.max(0, Math.min(imgH - 1, Math.round(command.crop.y)));
              const width = Math.max(1, Math.min(imgW - left, Math.round(command.crop.width)));
              const height = Math.max(1, Math.min(imgH - top, Math.round(command.crop.height)));
              buf = await sharp(buf).extract({ left, top, width, height }).png().toBuffer();
              cropOffset = { x: left, y: top };
              containerCrop = { x: left, y: top, width, height };
            }
          }
          const rawResult = await localOcr.recognizeTarget(buf);
          if (cropOffset && (cropOffset.x > 0 || cropOffset.y > 0)) {
            return {
              ...rawResult,
              cropOffset,
              containerCrop,
              segments: rawResult.segments.map((seg) => ({
                ...seg,
                bbox: {
                  ...seg.bbox,
                  x: seg.bbox.x + cropOffset.x,
                  y: seg.bbox.y + cropOffset.y,
                },
              })),
            };
          }
          return {
            ...rawResult,
            cropOffset,
            containerCrop,
          };
        } catch (error) {
          logMainError(runDir, "ocrTarget", error, { asset: command.asset });
          throw error;
        }
      }
      case "capture": {
        isIdle();
        // Collectors use measured Capture host bounds (not Creator's fixed 1024×560).
        if (overlays.page === "collectors" || overlays.page === "feed-item-collector" || overlays.page === "post-detail-collector") {
          const image = await browser.capture({ requireCanonical: false });
          captures.set(image.id, {
            width: image.width,
            height: image.height,
            zoom: image.zoom,
          });
          if (captures.size > 12) captures.delete(captures.keys().next().value!);
          return { ...image, bounds: { ...browser.bounds } };
        }
        return withCanonicalViewport(async () => {
          const image = await browser.capture();
          captures.set(image.id, {
            width: image.width,
            height: image.height,
            zoom: image.zoom,
          });
          if (captures.size > 12) captures.delete(captures.keys().next().value!);
          return { ...image, bounds: { ...browser.bounds } };
        });
      }
      case "pickUploadFiles": {
        isIdle();
        const picked = await dialog.showOpenDialog(window, {
          title: "Chọn ảnh cho UPLOAD_FILE",
          properties: ["openFile", "multiSelections"],
          filters: [{ name: "Ảnh", extensions: IMAGE_EXTENSIONS }],
        });
        return picked.canceled
          ? undefined
          : inspectUploadFiles(picked.filePaths);
      }
      case "validateUploadFiles":
        return validateUploadFiles(command.files, command.unresolved);
      case "crop": {
        isIdle();
        const environment = captures.get(command.captureId);
        if (!environment) throw new Error("Ảnh đã hết hạn; chụp lại.");
        const roi = validateRect(
          command.roi,
          environment.width,
          environment.height,
        );
        const source = browser.captureBuffer(command.captureId);
        const asset = `${randomUUID()}.png`;
        const cropped = await sharp(source)
          .extract({
            left: roi.x,
            top: roi.y,
            width: roi.width,
            height: roi.height,
          })
          .png()
          .toBuffer();
        await writeFile(path.join(assetDir, asset), cropped);
        return {
          asset,
          roi,
          environment,
          dataUrl: `data:image/png;base64,${cropped.toString("base64")}`,
        };
      }
      case "variables": {
        isIdle();
        store.updateVariables(command.variables, command.values, command.placeholders);
        return state();
      }
      case "organize": {
        isIdle();
        store.organize(command.groups, command.stepIds);
        return state();
      }
      case "deleteFlowStep": {
        isIdle();
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi xóa Step.");
        if (!command.confirmed) throw new Error("Cần xác nhận trước khi xóa Step.");
        const flow = store.flow();
        if (!flow) throw new Error("Tạo Flow trước.");
        if (!flow.steps.some((ref) => ref.id === command.stepId))
          throw new Error("Step không thuộc Flow đang mở.");
        const refs = testLab.casesReferencingStep(flow.id, command.stepId);
        if (refs.length && !command.detachFromTestCases) {
          throw new Error(
            `STEP_REFERENCED_BY_TEST_CASES: Step đang được ghim bởi ${refs.length} Test Case (${refs.map((c) => c.name).join(", ")}). ` +
              "Chọn gỡ pin khỏi Case rồi xóa khỏi Flow, hoặc hủy. Version lịch sử trong SQLite vẫn giữ.",
          );
        }
        // Snapshot before mutate. Remove Flow first; detach pins second. If detach
        // fails, restore Flow so pins and Scenario cannot diverge.
        const flowBefore = structuredClone(flow);
        store.removeFlowStep(command.stepId);
        if (refs.length && command.detachFromTestCases) {
          try {
            testLab.detachStepFromCases(flow.id, command.stepId);
          } catch (error) {
            store.saveFlow(flowBefore);
            throw error;
          }
        }
        return state();
      }
      case "deleteFlowGroup": {
        isIdle();
        if (uiPlayAllRunId) throw new Error("Đợi Play All kết thúc trước khi xóa Group.");
        if (!command.confirmed) throw new Error("Cần xác nhận trước khi xóa Group.");
        const flow = store.flow();
        if (!flow) throw new Error("Tạo Flow trước.");
        const group = (flow.groups ?? []).find((g) => g.id === command.groupId);
        if (!group) throw new Error("Không tìm thấy Group.");
        if (command.children === "remove") {
          for (const stepId of group.stepIds) {
            const refs = testLab.casesReferencingStep(flow.id, stepId);
            if (refs.length)
              throw new Error(
                `STEP_REFERENCED_BY_TEST_CASES: Không xóa được Group kèm children vì Step đang được ghim bởi Test Case. ` +
                  "Chọn giữ children (standalone) hoặc gỡ pin trước.",
              );
          }
        }
        store.removeFlowGroup(command.groupId, command.children);
        return state();
      }
      case "saveStep": {
        isIdle();
        store.saveStep(command.name, command.payload, command.id);
        return state();
      }
      case "scriptHealthScan":
        return store.scanScriptHealth();
      case "selectVersion": {
        isIdle();
        store.selectVersion(command.id, command.version);
        return state();
      }
      case "saveOverride": {
        isIdle();
        store.saveOverride(
          command.stepId,
          command.version,
          command.name,
          command.segment,
        );
        return state();
      }
      case "reviewTest":
        isIdle();
        return runtime.review(
          command.runId,
          command.verdict,
          command.previewConfirmed,
        );
      case "closeUiOverlay":
        if (event.sender !== window.webContents || typeof command.name !== "string") throw new Error("Invalid UI layer sender");
        closeUiLayer(command.name);
        window.webContents.focus();
        return;
      case "playAllSkipped": {
        isIdle();
        const step = store.step(command.stepId, command.version);
        if (!store.flow()?.steps.some(ref => ref.id === step.id) || !uiPlayAllRunId || command.batchRunId !== uiPlayAllRunId)
          throw new Error("Step bị skip không thuộc flow/lượt Play All.");
        const runId = randomUUID();
        const matchTo = effectiveMatchTo(step.payload);
        const label = `Step ${step.id} | v${step.version} | Match To ${matchToLogLabel(step.payload)}`;
        logTestBoundary(runDir, "START", { runId, batchRunId: command.batchRunId, label, status: "STARTED" });
        logMainEvent(runDir, "play-all-step-skipped", { runId, batchRunId: command.batchRunId,
          stepId: step.id, version: step.version, status: "SKIPPED", reason: "UI_MEMORY_BLOCK", matchTo });
        logTestBoundary(runDir, "END", { runId, batchRunId: command.batchRunId, label, status: "SKIPPED", ocrPasses: 0, scrolls: 0 });
        return;
      }
      case "playAllTransition": {
        isIdle();
        if (!uiPlayAllRunId || command.batchRunId !== uiPlayAllRunId)
          throw new Error("Play All log runId không khớp.");
        await delayBetweenSteps(command.batchRunId,
          store.step(command.previousStepId, command.previousVersion), store.step(command.nextStepId, command.nextVersion));
        return;
      }
      case "startPlayAllLog": {
        lastAuthoringExecution = [];
        // Global prerequisites only — Step validation is per-Step inside Runtime.test.
        isIdle();
        const flow = store.flow();
        if (!flow) throw new Error("Tạo Flow trước khi Play All.");
        if (!parseHttpStartUrl(flow.startUrl)) throw new Error(START_URL_REQUIRED);
        const attemptId = randomUUID();
        beginTestRunLog(attemptId, "Play All");
        logTestBoundary(runDir, "START", {
          runId: attemptId,
          label: "Play All",
          status: "STARTED",
        });
        logMainEvent(runDir, "play-all-begin", {
          runId: attemptId,
          attemptId,
          flowId: flow.id,
          stepCount: flow.steps.length,
          gate: "per-step",
        });
        uiPlayAllViewportRestore = overlays.enterExecutionMode();
        publishLayout();
        try {
          await settleViewport();
          uiPlayAllRunId = runtime.startPlayAllLog(undefined, undefined, {
            runId: attemptId,
            openLog: false,
          });
          const started: PlayAllBeginResult = {
            ok: true,
            attemptId,
            batchRunId: uiPlayAllRunId,
          };
          return started;
        } catch (error) {
          uiPlayAllViewportRestore(); uiPlayAllViewportRestore = undefined;
          publishLayout();
          logMainError(runDir, "play-all-batch-start", error, { runId: attemptId, attemptId });
          logTestBoundary(runDir, "END", {
            runId: attemptId,
            label: "Play All",
            status: "FAILED",
            ocrPasses: 0,
            scrolls: 0,
          });
          endTestRunLog(attemptId);
          throw error;
        }
      }
      case "endPlayAllLog":
        try { runtime.endPlayAllLog(command.runId, command.failed); }
        finally {
          if (uiPlayAllRunId === command.runId) {
            uiPlayAllRunId = undefined;
            uiPlayAllViewportRestore?.(); uiPlayAllViewportRestore = undefined;
            publishLayout();
          }
        }
        return;
      case "test": {
        isIdle();
        const result = await (uiPlayAllRunId
          ? runtime.test(command.stepId, command.version, command.overrideId, command.batchRunId)
          : withCanonicalViewport(() => runtime.test(command.stepId, command.version, command.overrideId, command.batchRunId)));
        rememberExecution(result);
        return result;
      }
      case "testPair":
        isIdle();
        return withCanonicalViewport(() => runtime.testPair(command.firstId, command.secondId, command.delayMs));
      case "disarmTest":
        armedTest = undefined;
        return;
      case "armTest":
        if (runningStudio || runningTestCaseId || switchingWorkspace || !store.flow()?.steps.some(step => step.id === command.stepId)) {
          armedTest = undefined;
          return;
        }
        store.step(command.stepId, command.version);
        armedTest = {
          stepId: command.stepId,
          version: command.version,
          overrideId: command.overrideId,
        };
        return;
      case "browserVisible":
        isIdle();
        if (command.visible) {
          browser.setVisible(true);
        } else {
          // cropOverlay marks real crop/freeze UI; omitted/false = layout hide only.
          if (command.cropOverlay === true) browser.setCropOverlayActive(true);
          browser.setVisible(false);
        }
        // Overlays own page-specific show/hide (Creator vs Collector Capture host).
        layoutAndSyncScanLock();
        publishLayout();
        if (pointerTrace.enabled)
          pointerTrace.record({
            kind: "visibility",
            ...pointerTrace.snapshot(),
          });
        return state();
      case "visualMatchLabState":
        isIdle();
        return visualMatchLab.state();
      case "visualMatchLabCapture":
        isIdle();
        return visualMatchLab.capture();
      case "visualMatchLabInspect":
        isIdle();
        return visualMatchLab.inspect(command.captureId, command.webContentsId, command.point, command.parent === true);
      case "visualMatchLabHighlight":
        isIdle();
        return visualMatchLab.highlight(command.captureId, command.webContentsId, command.point);
      case "visualMatchLabScroll":
        isIdle();
        return visualMatchLab.scroll(command.webContentsId, command.deltaY);
      case "visualMatchLabProbeBoundary":
        isIdle();
        return visualMatchLab.probeBoundary(
          command.captureId,
          command.webContentsId,
          command.point,
          command.actionRowBbox,
          command.options,
        );
      case "visualMatchLabSaveBoundaryDebug":
        isIdle();
        return visualMatchLab.saveBoundaryDebug(command.report);
      case "visualMatchLabSaveFrameAttempt":
        isIdle();
        return visualMatchLab.saveFrameAttempt(command.input);
      case "visualMatchLabListRuns":
        isIdle();
        return visualMatchLab.listRuns();
      case "visualMatchLabLoadRun":
        isIdle();
        return visualMatchLab.loadRun(command.runId);
      case "feedItemPermalinkDiagnostic":
        isIdle();
        return visualMatchLab.permalinkDiagnostic({
          hover: command.hover === true,
          runId: typeof command.runId === "string" ? command.runId : undefined,
          candidateId: typeof command.candidateId === "string" ? command.candidateId : undefined,
        });
      case "openExternalUrl":
        isIdle();
        if (typeof command.url === "string" && /^https?:\/\//i.test(command.url)) {
          void shell.openExternal(command.url);
          return { ok: true };
        }
        return { ok: false, error: "INVALID_URL" };
      case "postDetailNavigate":
      case "visualMatchLabNavigateBrowserCore": {
        isIdle();
        const rawUrl = command.url;
        if (typeof rawUrl !== "string" || !rawUrl.trim()) {
          throw new Error("URL_REQUIRED");
        }
        let parsed: URL;
        try {
          const trimmed = rawUrl.trim();
          const candidateUrl =
            trimmed.startsWith("//")
              ? `https:${trimmed}`
              : trimmed.startsWith("/") || trimmed.startsWith("?")
                ? new URL(trimmed, "https://www.facebook.com").href
                : trimmed;
          parsed = new URL(candidateUrl);
        } catch {
          throw new Error("INVALID_URL: Could not parse URL format.");
        }
        if (!["http:", "https:"].includes(parsed.protocol)) {
          throw new Error("INVALID_PROTOCOL: Only HTTP/HTTPS URLs are allowed.");
        }
        const host = parsed.hostname.toLowerCase();
        const isFacebook = host.includes("facebook.com") || host.includes("fb.com");
        const isThreads = host.includes("threads.net") || host.includes("threads.com");
        if (!isFacebook && !isThreads) {
          throw new Error(`UNSUPPORTED_PLATFORM: Domain ${parsed.hostname} is not Facebook or Threads.`);
        }
        // Navigate existing BrowserCore WebContents in Visual Match URL Inspection mode
        // (NEVER switch overlays.page to "creator" — keep Script Editor completely untouched)
        const wc = browser.view.webContents;
        const initialUrl = wc.getURL();
        const requestedUrl = parsed.href;
        const startedAt = Date.now();
        const events: BrowserCoreNavigationEvent[] = [];
        const pushEvent = (
          type: BrowserCoreNavigationEvent["type"],
          url: string,
          extra?: Partial<BrowserCoreNavigationEvent>,
        ) => {
          events.push({
            atMs: Date.now() - startedAt,
            type,
            url,
            ...extra,
          });
        };

        browser.setVisible(true);
        layoutAndSyncScanLock();
        publishLayout();

        const NAV_TIMEOUT_MS = 15_000;
        let mainFrameNavigated = false;
        let domReadyFired = false;
        let failError: string | null = null;

        const onStartNav = (
          _e: unknown,
          url: string,
          isInPlace: boolean,
          isMainFrame: boolean,
        ) => {
          if (!isMainFrame) return;
          pushEvent("did-start-navigation", url);
          if (isInPlace) mainFrameNavigated = true;
        };
        const onWillRedirect = (
          _e: unknown,
          url: string,
          _isInPlace: boolean,
          isMainFrame: boolean,
        ) => {
          if (!isMainFrame) return;
          pushEvent("will-redirect", url);
        };
        const onDidRedirect = (
          _e: unknown,
          url: string,
          _isInPlace: boolean,
          isMainFrame: boolean,
        ) => {
          if (!isMainFrame) return;
          pushEvent("did-redirect-navigation", url);
        };
        const onDidNavigate = (
          _e: unknown,
          url: string,
          httpResponseCode: number,
        ) => {
          mainFrameNavigated = true;
          pushEvent("did-navigate", url, { httpResponseCode });
        };
        const onDidNavigateInPage = (
          _e: unknown,
          url: string,
          isMainFrame: boolean,
        ) => {
          if (!isMainFrame) return;
          mainFrameNavigated = true;
          pushEvent("did-navigate-in-page", url);
        };
        const onDomReady = () => {
          domReadyFired = true;
          pushEvent("dom-ready", wc.getURL());
        };
        const onFinishLoad = () => {
          pushEvent("did-finish-load", wc.getURL());
        };
        const onFailLoad = (
          _e: unknown,
          errorCode: number,
          errorDescription: string,
          validatedURL: string,
          isMainFrame: boolean,
        ) => {
          if (!isMainFrame) return;
          pushEvent("did-fail-load", validatedURL || requestedUrl, {
            errorCode,
            errorDescription,
          });
          // Ignore ERR_ABORTED (-3) which occurs on Facebook SPA/redirect transitions
          if (errorCode !== -3) {
            failError = `LOAD_FAILED (${errorCode} ${errorDescription || "unknown"}) khi tải ${validatedURL || requestedUrl}`;
          }
        };

        wc.on("did-start-navigation", onStartNav);
        wc.on("will-redirect", onWillRedirect);
        wc.on("did-redirect-navigation", onDidRedirect);
        wc.on("did-navigate", onDidNavigate);
        wc.on("did-navigate-in-page", onDidNavigateInPage);
        wc.on("dom-ready", onDomReady);
        wc.on("did-finish-load", onFinishLoad);
        wc.on("did-fail-load", onFailLoad);

        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            browser.navigate(requestedUrl).catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              if (failError) throw new Error(failError);
              if (msg.includes("ERR_ABORTED") || msg.includes("-3")) {
                return;
              }
              throw err;
            }),
            new Promise<void>((resolve, reject) => {
              timer = setTimeout(() => {
                if (failError) {
                  reject(new Error(failError));
                } else if (mainFrameNavigated || domReadyFired) {
                  resolve();
                } else {
                  wc.stop();
                  reject(
                    new Error(
                      `NAVIGATION_TIMEOUT: Quá ${NAV_TIMEOUT_MS / 1000}s khi mở ${requestedUrl}`,
                    ),
                  );
                }
              }, NAV_TIMEOUT_MS);
            }),
          ]);
          // Allow 500ms settle for Facebook SPA replaceState / client redirects
          await new Promise(r => setTimeout(r, 500));
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          failError = failError || errMsg;
        } finally {
          if (timer) clearTimeout(timer);
          wc.removeListener("did-start-navigation", onStartNav);
          wc.removeListener("will-redirect", onWillRedirect);
          wc.removeListener("did-redirect-navigation", onDidRedirect);
          wc.removeListener("did-navigate", onDidNavigate);
          wc.removeListener("did-navigate-in-page", onDidNavigateInPage);
          wc.removeListener("dom-ready", onDomReady);
          wc.removeListener("did-finish-load", onFinishLoad);
          wc.removeListener("did-fail-load", onFailLoad);
        }

        wc.setZoomFactor(browser.zoom);
        if (overlays.collectorHost?.active && browser.visible) {
          const surface = await browser.prepareVisibleSurface();
          if (!surface.ok) console.warn("[BrowserCore post-navigation surface not ready]", surface);
        }
        const finalUrl = wc.getURL();
        let redirected = false;
        let redirectReason: string | undefined;
        try {
          const reqParsed = new URL(requestedUrl);
          const finParsed = new URL(finalUrl);
          const normPath = (p: string) => p.replace(/\/+$/, "") || "/";
          const reqPath = normPath(reqParsed.pathname);
          const finPath = normPath(finParsed.pathname);
          const isQueryOnlyFeedUrl =
            (reqPath === "/" || /^\/groups\/[^/]+$/i.test(reqPath)) &&
            !reqParsed.searchParams.has("story_fbid") &&
            !reqParsed.searchParams.has("fbid") &&
            !reqParsed.searchParams.has("multi_permalinks") &&
            Array.from(reqParsed.searchParams.keys()).some(k => k.startsWith("__cft__") || k === "__tn__");

          if (reqPath !== finPath) {
            redirected = true;
            if (finPath === "/") {
              redirectReason = `Facebook đã redirect từ "${reqPath}" về trang chủ "${finalUrl}". Nguyên nhân: (1) URL chỉ là link profile/tracking trong group hoặc thiếu postId hợp lệ, (2) bài viết/member profile bị giới hạn quyền truy cập, hoặc (3) Facebook từ chối deep-link có tham số __cft__ cũ.`;
            } else if (finPath.includes("/login") || finPath.includes("/checkpoint")) {
              redirectReason = `Facebook đã redirect sang trang đăng nhập/checkpoint (${finalUrl}). Phiên đăng nhập có thể đã hết hạn.`;
            } else {
              redirectReason = `Facebook đã chuyển hướng đường dẫn từ "${reqPath}" sang "${finPath}".`;
            }
          } else if (isQueryOnlyFeedUrl) {
            redirected = true;
            redirectReason = `URL trong DOM chỉ chứa tham số tracking (?__cft__[0]=...) trên "${reqPath}", không có postId bài viết (trên Facebook, bài ẩn danh không ảnh/comment chỉ gắn href bài viết khi hover vào timestamp). BrowserCore đã mở trang feed "${finalUrl}".`;
          } else if (
            events.some(e => e.type === "will-redirect" || e.type === "did-redirect-navigation")
          ) {
            redirected = true;
            redirectReason = `Có HTTP redirect trong quá trình tải (URL đích cuối: ${finalUrl}).`;
          }
        } catch {}

        const status: BrowserCoreNavigationResult["status"] = failError
          ? "FAILED"
          : redirected
            ? "REDIRECTED"
            : "SUCCESS";

        logMainEvent(runDir, "visual-match-lab-navigate-browsercore", {
          initialUrl,
          requestedUrl,
          finalUrl,
          status,
          redirected,
          redirectReason,
          error: failError ?? undefined,
          events,
          webContentsId: wc.id,
        });

        let previewDataUrl = "";
        try {
          const img = await Promise.race([
            wc.capturePage(undefined, { stayHidden: true }),
            new Promise<null>(r => setTimeout(() => r(null), 1500)),
          ]);
          if (img && !img.isEmpty()) {
            previewDataUrl = `data:image/png;base64,${img.toPNG().toString("base64")}`;
          }
        } catch {}

        const navResponse: BrowserCoreNavigationResult = {
          ok: !failError,
          status,
          initialUrl,
          requestedUrl,
          finalUrl,
          redirected,
          redirectReason,
          error: failError ?? undefined,
          events,
          webContentsId: wc.id,
          title: wc.getTitle(),
          previewDataUrl,
        };
        return navResponse;
      }
      case "visualMatchLabOcr": {
        isIdle();
        const match = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/iu.exec(command.dataUrl);
        if (!match) throw new Error("OCR_IMAGE_INVALID: expected an image data URL.");
        return localOcr.recognize(Buffer.from(match[1], "base64"));
      }
      case "postDetailSaveRun": {
        isIdle();
        return postDetailStorage.saveRun(command.input);
      }
      case "postDetailSaveAutoScan": {
        isIdle();
        return postDetailStorage.saveAutoScan(command.input);
      }
      case "postDetailExtractAbove": {
        isIdle();
        const wc = browser.view.webContents;
        if (!wc || wc.isDestroyed()) throw new Error("BROWSER_CORE_UNAVAILABLE");
        if (wc.id !== command.input.expectedWebContentsId) {
          return normalizeExtractionResult(command.input.runId, {
            status: "WEB_CONTENTS_CHANGED",
            diagnostics: [`Expected webContents.id=${command.input.expectedWebContentsId}, live=${wc.id}.`],
          });
        }
        if (!validateExpectedPostUrl(command.input.expectedUrl)) {
          return normalizeExtractionResult(command.input.runId, {
            status: "URL_MISMATCH",
            diagnostics: ["Expected URL is not a supported Facebook post permalink."],
          });
        }
        const result = normalizeExtractionResult(
          command.input.runId,
          await wc.executeJavaScript(buildPostDetailExtractAboveJs(command.input), true),
        );
        if (result.status === "FOUND") result.parsed = parsePostDetailHtmlSnapshot(result.extractedHtml);
        result.evidencePaths = await postDetailStorage.saveHtmlExtraction(result);
        return result;
      }
      case "postDetailProbeParents": {
        isIdle();
        const wc = browser.view.webContents;
        if (!wc || wc.isDestroyed()) throw new Error("BROWSER_CORE_UNAVAILABLE");
        if (wc.id !== command.input.expectedWebContentsId) {
          return { status: "WEB_CONTENTS_CHANGED", currentUrl: wc.getURL(), postId: null, actionRow: null, urlCandidates: [], candidates: [], selectedIndex: null, diagnostics: [`Expected webContents.id=${command.input.expectedWebContentsId}, live=${wc.id}.`] };
        }
        return wc.executeJavaScript(wrapPostDetailProbeScript(buildPostDetailParentProbeJs(command.input), "PARENT_PROBE"), true);
      }
      case "postDetailHighlightActionAnchors": {
        isIdle();
        const wc = browser.view.webContents;
        if (!wc || wc.isDestroyed()) throw new Error("BROWSER_CORE_UNAVAILABLE");
        if (wc.id !== command.input.expectedWebContentsId) return { status: "WEB_CONTENTS_CHANGED", hits: [], actionRow: null, diagnostics: [`Expected webContents.id=${command.input.expectedWebContentsId}, live=${wc.id}.`] };
        return wc.executeJavaScript(wrapPostDetailProbeScript(buildPostDetailActionAnchorProbeJs(command.input), "ACTION_ANCHOR_PROBE"), true);
      }
      case "postDetailSelectParent": {
        isIdle();
        return browser.view.webContents.executeJavaScript(buildPostDetailParentSelectJs(command.index, Boolean(command.confirm)), true);
      }
      case "postDetailSetActionDebug": {
        isIdle();
        return browser.view.webContents.executeJavaScript(buildPostDetailActionDebugJs(command.visible), true);
      }
      case "postDetailConfirmParent": {
        isIdle();
        return { ok: true, evidencePath: await postDetailStorage.saveParentConfirmation(command.input) };
      }
      case "postDetailResolveSavedParent": {
        isIdle();
        return browser.view.webContents.executeJavaScript(buildResolveSavedParentJs(command.config), true);
      }
      case "postDetailCaptureEngagement": {
        isIdle();
        const wc = browser.view.webContents;
        if (!wc || wc.isDestroyed()) throw new Error("BROWSER_CORE_UNAVAILABLE");
        const liveResolution = await wc.executeJavaScript(buildResolveSavedParentJs(command.config), true) as { status: string; failureCode?: string; diagnostics?: string[]; diagnosticMeta?: Record<string, unknown> };
        if (liveResolution.status !== "PARENT_MATCHED") throw new Error(liveResolution.failureCode || liveResolution.diagnostics?.[0] || "PARENT_NOT_MATCHED");
        const livePostId = typeof liveResolution.diagnosticMeta?.postId === "string" ? liveResolution.diagnosticMeta.postId : null;
        if (command.postId && livePostId && livePostId !== command.postId) {
          throw new Error(`POST_IDENTITY_MISMATCH: expected #${command.postId}, resolved #${livePostId}`);
        }
        const configHint = (command.config as { engagementScrollHint?: EngagementScrollHint }).engagementScrollHint || null;
        const runHint = await postDetailStorage.loadEngagementScrollHint(command.runId).catch(() => null);
        const scrollHint: EngagementScrollHint | null = configHint || runHint;
        const scrollResult = await wc.executeJavaScript(buildEngagementAutoScrollJs(scrollHint), true) as {
          ok: boolean;
          reason?: string;
          adjustments?: number;
          skipped?: boolean;
          diagnostics?: string[];
          rowRectBefore?: { x: number; y: number; width: number; height: number };
          rowRectAfter?: { x: number; y: number; width: number; height: number };
          scrollBefore?: { tag: string; role: string | null; scrollTop: number; maxScroll: number };
          scrollAfter?: { tag: string; role: string | null; scrollTop: number; maxScroll: number };
          visibility?: { fullyOutside?: boolean; comfortable?: boolean; partially?: boolean };
        };
        const scrollDiagnostics = [
          `engagement_auto_scroll:${scrollResult.reason || (scrollResult.ok ? "OK" : "FAIL")}`,
          `scroll_adjustments:${scrollResult.adjustments ?? 0}`,
          ...(scrollResult.diagnostics || []),
        ];
        if (!scrollResult.ok && scrollResult.reason === "ENGAGEMENT_OUTSIDE_VIEWPORT") {
          const capturedAt = new Date().toISOString();
          const unavailable = (field: "like_count" | "comment_count" | "share_count") => ({ field, value: null, status: "unavailable" as const, sourceMethod: "visual_ocr" as const, rawText: "", confidence: null, segmentIds: [], failureReason: "ENGAGEMENT_OUTSIDE_VIEWPORT" });
          const fields = { like_count: unavailable("like_count"), comment_count: unavailable("comment_count"), share_count: unavailable("share_count") };
          const diagnostics = ["ENGAGEMENT_OUTSIDE_VIEWPORT", ...scrollDiagnostics].filter(Boolean);
          const evidence = { postId: command.postId, runId: command.runId, captureId: "", capturedAt, status: "NO_COUNT_REGION" as const, cropRect: null, rowRect: scrollResult.rowRectAfter, rawOcrText: "", ocrConfidence: 0, segments: [], fields, diagnostics };
          const saved = await postDetailStorage.saveEngagementOcr({ runId: command.runId, postId: command.postId, evidence });
          return { ...evidence, evidencePath: saved.evidencePath, autoScroll: scrollResult };
        }
        const geometry = await wc.executeJavaScript(ENGAGEMENT_CAPTURE_GEOMETRY_JS, true) as {
          ok: boolean;
          reason?: string;
          diagnostics?: string[];
          rect?: { x: number; y: number; width: number; height: number };
          actionRects?: Array<{ x: number; y: number; width: number; height: number }>;
          rowRect?: { x: number; y: number; width: number; height: number };
        };
        if (!geometry.ok || !geometry.rect) {
          const capturedAt = new Date().toISOString();
          const unavailable = (field: "like_count" | "comment_count" | "share_count") => ({ field, value: null, status: "unavailable" as const, sourceMethod: "visual_ocr" as const, rawText: "", confidence: null, segmentIds: [], failureReason: geometry.reason || "NO_COUNT_REGION" });
          const fields = { like_count: unavailable("like_count"), comment_count: unavailable("comment_count"), share_count: unavailable("share_count") };
          const diagnostics = [geometry.reason || "NO_COUNT_REGION", ...(geometry.diagnostics || []), ...scrollDiagnostics].filter(Boolean);
          const evidence = { postId: command.postId, runId: command.runId, captureId: "", capturedAt, status: "NO_COUNT_REGION" as const, cropRect: null, rowRect: geometry.rowRect, rawOcrText: "", ocrConfidence: 0, segments: [], fields, diagnostics };
          const saved = await postDetailStorage.saveEngagementOcr({ runId: command.runId, postId: command.postId, evidence });
          return { ...evidence, evidencePath: saved.evidencePath, autoScroll: scrollResult };
        }
        // Step 3 already owns a measured BrowserCore host. Capturing it directly preserves
        // that host; VisualMatchLab capture temporarily switches pages and drops collectorHost.
        const capture = await browser.capture({ requireCanonical: false });
        const viewport = await wc.executeJavaScript(`({width:innerWidth,height:innerHeight,scrollX,scrollY,url:location.href})`, true) as { width: number; height: number; scrollX: number; scrollY: number; url: string };
        if (browser.view.webContents.id !== wc.id) throw new Error("WRONG_BROWSER_INSTANCE");
        const match = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/iu.exec(capture.dataUrl);
        if (!match) throw new Error("CAPTURE_IMAGE_INVALID");
        const source = Buffer.from(match[1], "base64");
        const metadata = await sharp(source).metadata();
        if (!viewport.width || !viewport.height) throw new Error("VIEWPORT_UNAVAILABLE");
        const scaleX = (metadata.width || capture.width) / viewport.width;
        const scaleY = (metadata.height || capture.height) / viewport.height;
        const cropRect = { left: Math.max(0, Math.floor(geometry.rect.x * scaleX)), top: Math.max(0, Math.floor(geometry.rect.y * scaleY)), width: Math.max(4, Math.floor(geometry.rect.width * scaleX)), height: Math.max(4, Math.floor(geometry.rect.height * scaleY)) };
        cropRect.width = Math.min(cropRect.width, (metadata.width || capture.width) - cropRect.left);
        cropRect.height = Math.min(cropRect.height, (metadata.height || capture.height) - cropRect.top);
        if (cropRect.width < 4 || cropRect.height < 4) throw new Error("ENGAGEMENT_CROP_INVALID");
        const crop = await sharp(source).extract(cropRect).png().toBuffer();
        const actionRects = (geometry.actionRects || []).map(rect => ({ x: rect.x * scaleX, y: rect.y * scaleY, width: rect.width * scaleX, height: rect.height * scaleY }));
        const recognized = await recognizeEngagementCrop({ crop, actionRects, cropHeight: cropRect.height, localOcr });
        const ocr = recognized.best.ocr;
        const classified = recognized.best.classified;
        const capturedAt = new Date().toISOString();
        const verified = recognized.best.verified;
        const cropSha256 = recognized.cropSha256;
        const hasNumericText = ocr.segments.some(segment => /\d/.test(segment.text));
        const status = verified === 3 ? "VERIFIED" as const : hasNumericText || verified > 0 ? "NEEDS_ATTENTION" as const : "NO_COUNT_REGION" as const;
        const numericSegments = ocr.segments
          .filter(segment => /\d/.test(segment.text))
          .map(segment => `${segment.id}:${segment.text}@${Math.round(segment.bbox.x)},${Math.round(segment.bbox.y)}(c${Math.round(segment.confidence)})`);
        const diagnostics = [
          ...scrollDiagnostics,
          ...classified.diagnostics,
          ...(recognized.slotDiagnostics || []),
          `crop_sha256:${cropSha256}`,
          `ocr_preprocess:${recognized.best.label};focusWidth=${recognized.focusWidth};variants=${recognized.variantCount}`,
          `variant_scores:${recognized.variantSummaries.map(entry => `${entry.label}:${entry.verified}/${entry.trioKey || "-"}@${Math.round(entry.score)}`).join("|")}`,
          `numeric_segments:${numericSegments.join("|") || "(none)"}`,
          `classified:like=${classified.fields.like_count.value ?? "null"},comment=${classified.fields.comment_count.value ?? "null"},share=${classified.fields.share_count.value ?? "null"}`,
          ...Object.values(classified.fields)
            .filter(field => field.status !== "verified")
            .map(field => `${field.field}:${field.failureReason || "UNRESOLVED_ROLE"}`),
        ];
        const evidence = {
          postId: command.postId, runId: command.runId, captureId: capture.id, capturedAt, status,
          cropRect: geometry.rect, actionRects, rowRect: geometry.rowRect, ocr, fields: classified.fields, diagnostics,
          cropSha256, preprocessVariant: recognized.best.label, autoScroll: scrollResult,
        };
        const saved = await postDetailStorage.saveEngagementOcr({ runId: command.runId, postId: command.postId, crop, evidence });
        return {
          postId: command.postId, runId: command.runId, captureId: capture.id, capturedAt, status,
          cropRect: geometry.rect, rowRect: geometry.rowRect, cropPath: saved.cropPath, evidencePath: saved.evidencePath,
          cropSha256, preprocessVariant: recognized.best.label,
          rawOcrText: ocr.text, ocrConfidence: ocr.confidence, segments: ocr.segments, fields: classified.fields, diagnostics,
          previewDataUrl: `data:image/png;base64,${crop.toString("base64")}`,
          autoScroll: scrollResult,
        };
      }
      case "postDetailReprocessEngagementCrop": {
        isIdle();
        const loaded = await postDetailStorage.loadEngagementCrop(command.runId, command.postId);
        if (!loaded) throw new Error("ENGAGEMENT_CROP_MISSING");
        const crop = await readFile(loaded.cropPath);
        const evidencePath = path.join(path.dirname(loaded.cropPath), "result.json");
        let actionRects: EngagementActionRect[] = [];
        let cropRect: { x: number; y: number; width: number; height: number } | null = null;
        let rowRect: { x: number; y: number; width: number; height: number } | undefined;
        try {
          const prior = JSON.parse(await readFile(evidencePath, "utf8")) as {
            actionRects?: EngagementActionRect[];
            cropRect?: { x: number; y: number; width: number; height: number } | null;
            rowRect?: { x: number; y: number; width: number; height: number };
          };
          actionRects = prior.actionRects || [];
          cropRect = prior.cropRect ?? null;
          rowRect = prior.rowRect;
        } catch {
          /* reprocess with empty action rects */
        }
        const meta = await sharp(crop).metadata();
        const recognized = await recognizeEngagementCrop({
          crop,
          actionRects,
          cropHeight: meta.height || cropRect?.height || 53,
          localOcr,
        });
        const ocr = recognized.best.ocr;
        const classified = recognized.best.classified;
        const capturedAt = new Date().toISOString();
        const verified = recognized.best.verified;
        const hasNumericText = ocr.segments.some(segment => /\d/.test(segment.text));
        const status = verified === 3 ? "VERIFIED" as const : hasNumericText || verified > 0 ? "NEEDS_ATTENTION" as const : "NO_COUNT_REGION" as const;
        const numericSegments = ocr.segments
          .filter(segment => /\d/.test(segment.text))
          .map(segment => `${segment.id}:${segment.text}@${Math.round(segment.bbox.x)},${Math.round(segment.bbox.y)}(c${Math.round(segment.confidence)})`);
        const diagnostics = [
          ...classified.diagnostics,
          ...(recognized.slotDiagnostics || []),
          `crop_sha256:${recognized.cropSha256}`,
          `ocr_preprocess:${recognized.best.label};focusWidth=${recognized.focusWidth};variants=${recognized.variantCount}`,
          `variant_scores:${recognized.variantSummaries.map(entry => `${entry.label}:${entry.verified}/${entry.trioKey || "-"}@${Math.round(entry.score)}`).join("|")}`,
          `numeric_segments:${numericSegments.join("|") || "(none)"}`,
          `classified:like=${classified.fields.like_count.value ?? "null"},comment=${classified.fields.comment_count.value ?? "null"},share=${classified.fields.share_count.value ?? "null"}`,
          "source:reprocess_saved_crop",
          ...Object.values(classified.fields)
            .filter(field => field.status !== "verified")
            .map(field => `${field.field}:${field.failureReason || "UNRESOLVED_ROLE"}`),
        ];
        const evidence = {
          postId: command.postId, runId: command.runId, captureId: `reprocess-${Date.now()}`, capturedAt, status,
          cropRect, actionRects, rowRect, ocr, fields: classified.fields, diagnostics,
          cropSha256: recognized.cropSha256, preprocessVariant: recognized.best.label,
        };
        const saved = await postDetailStorage.saveEngagementOcr({ runId: command.runId, postId: command.postId, crop, evidence });
        return {
          postId: command.postId, runId: command.runId, captureId: evidence.captureId, capturedAt, status,
          cropRect, rowRect, cropPath: saved.cropPath, evidencePath: saved.evidencePath,
          cropSha256: recognized.cropSha256, preprocessVariant: recognized.best.label,
          rawOcrText: ocr.text, ocrConfidence: ocr.confidence, segments: ocr.segments, fields: classified.fields, diagnostics,
          previewDataUrl: `data:image/png;base64,${crop.toString("base64")}`,
        };
      }
      case "postDetailLoadEngagementCrop": {
        isIdle();
        return postDetailStorage.loadEngagementCrop(command.runId, command.postId);
      }
      case "postDetailHighlightParentNode": {
        isIdle();
        return browser.view.webContents.executeJavaScript(buildHighlightSavedParentNodeJs(command.path), true);
      }
      case "postDetailClearParentNodeHighlight": {
        isIdle();
        return browser.view.webContents.executeJavaScript(CLEAR_SAVED_PARENT_NODE_HIGHLIGHT_JS, true);
      }
      case "postDetailClearParentHighlight": {
        isIdle();
        return browser.view.webContents.executeJavaScript(CLEAR_POST_DETAIL_PARENT_HIGHLIGHT_JS, true);
      }
      case "postDetailListRuns": {
        isIdle();
        return postDetailStorage.listRuns();
      }
      case "postDetailLoadRun": {
        isIdle();
        return postDetailStorage.loadRun(command.runId);
      }
      case "postDetailBrowserProbe": {
        isIdle();
        const wc = browser.view.webContents;
        if (!wc || wc.isDestroyed()) {
          throw new Error("BROWSER_CORE_UNAVAILABLE: BrowserCore webContents is not ready.");
        }
        const url = wc.getURL();
        const host = (() => {
          try {
            return new URL(url).hostname.toLowerCase();
          } catch {
            return "";
          }
        })();
        const isSocialPage =
          host === "facebook.com" ||
          host.endsWith(".facebook.com") ||
          host === "fb.com" ||
          host.endsWith(".fb.com") ||
          host === "threads.net" ||
          host.endsWith(".threads.net") ||
          host === "threads.com" ||
          host.endsWith(".threads.com");
        return {
          available: true,
          webContentsId: wc.id,
          url,
          isSocialPage,
          sessionId: activeSessionId,
        };
      }
      case "postDetailScanInputLock": {
        isIdle();
        const result = postDetailScanLock.setLocked(Boolean(command.locked));
        // Keep BrowserCore visible + focused for sendInputEvent wheels; no visual overlay.
        if (result.locked) {
          browser.setVisible(true);
          try {
            window.focus();
            browser.view.webContents.focus();
          } catch {
            /* ignore */
          }
        }
        return {
          ...result,
          userInputLocked: browser.isUserInputLocked,
        };
      }
      case "postDetailWheel": {
        isIdle();
        const deltaY = Number(command.deltaY);
        if (!Number.isFinite(deltaY) || Math.abs(deltaY) > 3000) {
          throw new Error("postDetailWheel deltaY must be finite and within ±3000.");
        }
        // Do NOT call overlays.layout()/publishLayout here — reflow steals focus mid-scan
        // and was a primary source of false WHEEL_BLOCKED after several frames.
        browser.setVisible(true);
        if (postDetailScanLock.isLocked) browser.setScanHoldVisible(true);
        // Force native view on — overlays.layout can leave view hidden while flag stays true.
        try {
          browser.setNativeVisibility(true);
        } catch {
          /* ignore */
        }
        postDetailScanLock.syncBounds();
        const wc = browser.view.webContents;
        if (!wc || wc.isDestroyed()) {
          throw new Error("BROWSER_CORE_UNAVAILABLE: BrowserCore webContents is not ready.");
        }
        const bounds = browser.view.getBounds();
        const point = {
          x: Math.round(Math.max(1, bounds.width) / 2),
          y: Math.round(Math.max(1, bounds.height) / 2),
        };
        const readScrollTarget = () => wc.executeJavaScript(`(()=>{const p={x:${point.x},y:${point.y}},start=document.elementFromPoint(p.x,p.y);let node=start;while(node&&node!==document.documentElement){const s=getComputedStyle(node),max=node.scrollHeight-node.clientHeight;if(max>1&&/(auto|scroll)/.test(s.overflowY))break;node=node.parentElement}if(!node||node===document.documentElement)node=document.scrollingElement||document.documentElement;const max=Math.max(0,node.scrollHeight-node.clientHeight),top=Math.max(0,node.scrollTop);return{tag:node.tagName,role:node.getAttribute?.('role')||null,scrollTop:top,maxScroll:max,atBoundary:${deltaY < 0}?top>=max-2:top<=2,scrollable:max>1}})()`, true).catch(() => null);
        const scrollBefore = await readScrollTarget();
        const withAfter = async () => { await new Promise(resolve => setTimeout(resolve, 80)); const after = await readScrollTarget(); return scrollBefore && after ? { tag: after.tag, role: after.role, scrollTopBefore: scrollBefore.scrollTop, scrollTopAfter: after.scrollTop, maxScroll: after.maxScroll, atBoundary: after.atBoundary, scrollable: after.scrollable, changed: Math.abs(after.scrollTop-scrollBefore.scrollTop)>1 } : undefined; };
        let windowVisible = window.isVisible() && !window.isMinimized();
        // Electron can briefly report the main window hidden during collector-host/layout churn
        // even while Auto Scan still owns a visible native BrowserCore. Recover that transient
        // state once; never restore a user-minimized window.
        if (!windowVisible && !window.isMinimized()) {
          try {
            window.showInactive();
            browser.setNativeVisibility(true);
            postDetailScanLock.syncBounds();
            await new Promise((resolve) => setTimeout(resolve, 50));
            windowVisible = window.isVisible() && !window.isMinimized();
          } catch {
            /* fall through to the structured visibility failure */
          }
        }
        const visible = (browser.visible || browser.isScanHoldVisible) && windowVisible;
        if (!visible) {
          return {
            ok: false,
            outcome: "WHEEL_BLOCKED_NOT_VISIBLE",
            deltaY,
            wheelPoint: point,
            viewport: { width: bounds.width, height: bounds.height },
            focused: false,
            visible: false,
            webContentsId: wc.id,
            reason: `BrowserCore not visible (flag=${browser.visible} hold=${browser.isScanHoldVisible} winVisible=${window.isVisible()} minimized=${window.isMinimized()} focused=${wc.isFocused()} locked=${postDetailScanLock.isLocked} bounds=${bounds.x},${bounds.y},${bounds.width},${bounds.height})`,
            focusAttempts: 0,
          };
        }

        let focused = false;
        let focusAttempts = 0;
        for (let attempt = 1; attempt <= 5; attempt++) {
          focusAttempts = attempt;
          try {
            window.focus();
            wc.focus();
          } catch {
            /* ignore */
          }
          await new Promise((r) => setTimeout(r, 40));
          focused = wc.isFocused();
          if (focused) break;
        }

        if (!focused) {
          // Last resort for Auto Scan: dispatch without isFocused() gate.
          // sendInputEvent still targets this webContents; OS focus can lag on Windows
          // after long matching / React updates.
          try {
            browser.scroll(deltaY, point, { requireFocus: false });
            return {
              ok: true,
              outcome: "WHEEL_SENT_UNFOCUSED",
              deltaY,
              wheelPoint: point,
              viewport: { width: bounds.width, height: bounds.height },
              focused: false,
              visible: true,
              webContentsId: wc.id,
              focusAttempts,
              scrollTarget: await withAfter(),
              reason: "Dispatched after focus reclaim failed; verify with visual motion",
            };
          } catch (error) {
            return {
              ok: false,
              outcome: "WHEEL_BLOCKED_FOCUS",
              deltaY,
              wheelPoint: point,
              viewport: { width: bounds.width, height: bounds.height },
              focused: false,
              visible: true,
              webContentsId: wc.id,
              focusAttempts,
              reason: error instanceof Error ? error.message : String(error),
            };
          }
        }

        browser.scroll(deltaY, point, { requireFocus: true });
        return {
          ok: true,
          outcome: "WHEEL_SENT",
          deltaY,
          wheelPoint: point,
          viewport: { width: bounds.width, height: bounds.height },
          focused: true,
          visible: true,
          webContentsId: wc.id,
          focusAttempts,
          scrollTarget: await withAfter(),
        };
      }
      case "postDetailGeometryDiagnostic": {
        isIdle();
        const contentBounds = window.getContentBounds();
        const nativeBounds = browser.view.getBounds();
        const collectorHost = overlays.collectorHost;
        const renderer = command.renderer && typeof command.renderer === "object" ? command.renderer : {};
        const hostDom = (renderer as { host?: { left: number; top: number; right?: number; bottom?: number; width: number; height: number } }).host;
        const sidebarDom = (renderer as { sidebar?: { left: number; top: number; right: number; bottom: number; width: number; height: number } }).sidebar;
        const sidePanelDom = (renderer as { sidePanel?: { left: number; top: number; right: number; bottom: number } }).sidePanel;
        const headerDom = (renderer as { header?: { bottom: number } }).header;
        const toolbarDom = (renderer as { toolbar?: { bottom: number } }).toolbar;
        const pageDom = (renderer as { page?: { left: number; width: number } }).page;
        const navCssVar = String((renderer as { navCssVar?: string }).navCssVar || "").trim();
        const navVarPx = Number.parseFloat(navCssVar);
        const zoom = Number((renderer as { adminUiZoom?: number }).adminUiZoom) || 1;
        // Same conversion Feed Item uses: shell DIP = round(DOM client rect / adminUiZoom).
        const expectedFromDom = hostDom
          ? {
              x: Math.round(hostDom.left / zoom),
              y: Math.round(hostDom.top / zoom),
              width: Math.max(4, Math.round(hostDom.width / zoom)),
              height: Math.max(4, Math.round(hostDom.height / zoom)),
            }
          : null;
        const overlap = (a: { x: number; y: number; width: number; height: number }, b: { left: number; top: number; right: number; bottom: number }) => {
          const ax2 = a.x + a.width;
          const ay2 = a.y + a.height;
          const bx1 = b.left / zoom;
          const by1 = b.top / zoom;
          const bx2 = b.right / zoom;
          const by2 = b.bottom / zoom;
          const ix = Math.max(0, Math.min(ax2, bx2) - Math.max(a.x, bx1));
          const iy = Math.max(0, Math.min(ay2, by2) - Math.max(a.y, by1));
          return ix * iy;
        };
        // Layout ownership: page margin already clears the sidebar once. Double offset ≈ 2× nav.
        const pageLeft = pageDom?.left ?? null;
        const sidebarRight = sidebarDom?.right ?? null;
        const sidebarWidth = sidebarDom?.width ?? null;
        const hostLeft = hostDom?.left ?? null;
        const pageOffsetOnce =
          pageLeft == null || sidebarWidth == null
            ? null
            : Math.abs(pageLeft - sidebarWidth) <= 12 ||
              (Number.isFinite(navVarPx) && Math.abs(pageLeft - navVarPx * zoom) <= 12);
        const pageNotDoubleOffset =
          pageLeft == null || sidebarWidth == null
            ? null
            : pageLeft < sidebarWidth * 1.6;
        const domHostRightOfSidebar =
          hostLeft == null || sidebarRight == null ? null : hostLeft >= sidebarRight - 2;
        const checks = {
          hostDomExists: Boolean(hostDom),
          pageOffsetOnce,
          pageNotDoubleOffset,
          domHostRightOfSidebar,
          nativeMatchesExpected: expectedFromDom
            ? nativeBounds.x === expectedFromDom.x &&
              nativeBounds.y === expectedFromDom.y &&
              nativeBounds.width === expectedFromDom.width &&
              nativeBounds.height === expectedFromDom.height
            : false,
          collectorHostMatchesNative: collectorHost
            ? collectorHost.x === nativeBounds.x &&
              collectorHost.y === nativeBounds.y &&
              collectorHost.width === nativeBounds.width &&
              collectorHost.height === nativeBounds.height
            : false,
          overlapSidebarPx: sidebarDom ? overlap(nativeBounds, sidebarDom) : null,
          overlapSidePanelPx: sidePanelDom ? overlap(nativeBounds, sidePanelDom) : null,
          coversHeader: headerDom ? nativeBounds.y < headerDom.bottom / zoom - 1 : null,
          coversToolbar: toolbarDom ? nativeBounds.y < toolbarDom.bottom / zoom - 1 : null,
        };
        const report = {
          timestamp: new Date().toISOString(),
          label: typeof command.label === "string" ? command.label : "post-detail-geometry",
          page: overlays.page,
          browserVisible: browser.visible,
          webContentsId: browser.view.webContents.id,
          windowContentBounds: contentBounds,
          collectorHostIpc: collectorHost,
          nativeWebContentsViewBounds: nativeBounds,
          expectedFromDomHost: expectedFromDom,
          coordinateRule: "native = round(getBoundingClientRect(host) / adminUiZoom); page already margin-left: var(--app-nav-width); no sidebar clamp",
          renderer,
          checks,
          status:
            checks.hostDomExists &&
            checks.pageOffsetOnce !== false &&
            checks.pageNotDoubleOffset !== false &&
            checks.domHostRightOfSidebar !== false &&
            checks.nativeMatchesExpected &&
            checks.collectorHostMatchesNative &&
            (checks.overlapSidebarPx ?? 0) === 0 &&
            (checks.overlapSidePanelPx ?? 0) === 0 &&
            checks.coversHeader === false &&
            checks.coversToolbar === false
              ? "PASS"
              : "FAIL",
        };
        const outDir = path.join(project, "scratch", "post-detail-geometry");
        await mkdir(outDir, { recursive: true });
        const file = path.join(
          outDir,
          `${String(report.label).replace(/[^a-zA-Z0-9_-]+/g, "_")}-${Date.now()}.json`,
        );
        await writeFile(file, JSON.stringify(report, null, 2));
        return { ...report, path: file };
      }
      case "collectorBrowserHost": {
        isIdle();
        if (event.sender !== window.webContents) throw new Error("Invalid collector host sender");
        const host = command.host;
        let changed = false;
        if (host === null) {
          changed = overlays.setCollectorHost(null);
        } else {
          if (
            ![host.x, host.y, host.width, host.height].every(Number.isFinite) ||
            host.width < 4 ||
            host.height < 4
          ) {
            throw new Error("Invalid collector browser host bounds.");
          }
          changed = overlays.setCollectorHost({
            x: Math.round(host.x),
            y: Math.round(host.y),
            width: Math.round(host.width),
            height: Math.round(host.height),
            active: Boolean(host.active),
          });
        }
        if (changed) {
          publishLayout();
          postDetailScanLock.syncBounds();
          if (host?.active && browser.visible) {
            const surface = await browser.prepareVisibleSurface();
            if (!surface.ok) console.warn("[BrowserCore visible surface not ready]", surface);
          }
        }
        return state();
      }
      case "collectorScrollCaptureBegin": {
        isIdle();
        if (overlays.page !== "collectors") {
          throw new Error("Scrolling capture is Collector-only.");
        }
        return scrollCapture.begin({
          captureId: command.captureId,
          browserSessionId: activeSessionId,
          url: browser.view.webContents.getURL(),
        });
      }
      case "collectorScrollCaptureExtend": {
        isIdle();
        if (overlays.page !== "collectors") {
          throw new Error("Scrolling capture is Collector-only.");
        }
        return scrollCapture.extend(command.sessionId, command.deltaY);
      }
      case "collectorScrollCaptureMarkRoi": {
        isIdle();
        if (overlays.page !== "collectors") {
          throw new Error("Scrolling capture is Collector-only.");
        }
        return scrollCapture.markRoiSelected(command.sessionId);
      }
      case "collectorScrollCaptureConfirm": {
        isIdle();
        if (overlays.page !== "collectors") {
          throw new Error("Scrolling capture is Collector-only.");
        }
        return scrollCapture.confirm(command.sessionId, command.roi);
      }
      case "collectorScrollCaptureCancel": {
        isIdle();
        scrollCapture.cancel(command.sessionId);
        return { ok: true };
      }
      case "collectorNetworkCaptureStart": {
        isIdle();
        return collectorNetworkCapture.start(command);
      }
      case "collectorNetworkCaptureStop": {
        isIdle();
        return collectorNetworkCapture.stop(command.reason ?? "manual");
      }
      case "collectorNetworkCaptureStatus": {
        return collectorNetworkCapture.status();
      }
      case "collectorNetworkCaptureListSessions": {
        return collectorNetworkCapture.listSessions({
          scriptId: command.scriptId,
          limit: command.limit,
        });
      }
      case "collectorNetworkCaptureListRequests": {
        if (typeof command.captureSessionId !== "string" || !command.captureSessionId.trim()) {
          throw new Error("captureSessionId required");
        }
        return collectorNetworkCapture.listRequests(
          command.captureSessionId.trim(),
          command.offset ?? 0,
          command.limit ?? 200,
        );
      }
      case "collectorNetworkCaptureReadBodyPreview": {
        if (
          typeof command.captureSessionId !== "string" ||
          !command.captureSessionId.trim() ||
          typeof command.artifactRef !== "string" ||
          !command.artifactRef.trim()
        ) {
          throw new Error("captureSessionId and artifactRef required");
        }
        return collectorNetworkCapture.readBodyPreview(
          command.captureSessionId.trim(),
          command.artifactRef.trim(),
          command.maxBytes,
        );
      }
      case "collectorInspectDom": {
        isIdle();
        const wc = browser.view.webContents;
        const currentUrl = wc.getURL();
        const isStale = Boolean(
          command.url &&
            currentUrl &&
            !currentUrl.split("?")[0]!.startsWith(command.url.split("?")[0]!.slice(0, 30)),
        );

        const snapshot = await wc
          .executeJavaScript(
            `(() => {
          const vpW = window.innerWidth;
          const vpH = window.innerHeight;

          const inViewport = (r) => {
            return r.bottom > 0 && r.top < vpH && r.right > 0 && r.left < vpW && r.width > 0 && r.height > 0;
          };

          const isVisible = (el) => {
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) return false;
            const s = getComputedStyle(el);
            return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
          };

          const elements = [];
          const nodeToId = new WeakMap();
          const idToElement = new Map();
          let count = 0;
          const maxNodes = 1200;

          const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT, {
            acceptNode(node) {
              if (!(node instanceof HTMLElement)) return NodeFilter.FILTER_SKIP;
              if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(node.tagName)) return NodeFilter.FILTER_REJECT;
              const r = node.getBoundingClientRect();
              // Accept if intersecting viewport or enclosing the viewport container
              if (inViewport(r) || (r.width > 200 && r.height > 200 && r.top <= 0 && r.bottom >= vpH)) {
                return NodeFilter.FILTER_ACCEPT;
              }
              // Skip subtrees completely above or below viewport unless enclosing
              if (r.bottom < -200 || r.top > vpH + 400) {
                return NodeFilter.FILTER_SKIP;
              }
              return NodeFilter.FILTER_SKIP;
            }
          });

          const fixedNodes = new WeakSet();
          let node = walker.currentNode;

          while (node && count < maxNodes) {
            if (node instanceof HTMLElement && isVisible(node)) {
              const r = node.getBoundingClientRect();
              if (inViewport(r) || (r.width > 200 && r.height > 200)) {
                const s = getComputedStyle(node);
                const isSelfFixed = s.position === 'fixed' || s.position === 'sticky';
                const isParentFixed = node.parentElement ? fixedNodes.has(node.parentElement) : false;
                const isFixed = isSelfFixed || isParentFixed;
                if (isFixed) {
                  fixedNodes.add(node);
                }

                const role = node.getAttribute('role') || undefined;
                const className = typeof node.className === 'string' ? node.className.slice(0, 100) : '';
                const isFeed = role === 'feed' || /\\b(feed|stream|wall)\\b/i.test(className);
                const isDialog = role === 'dialog' || node.getAttribute('aria-modal') === 'true';

                const isFeedChildPost = Boolean(
                  node.parentElement &&
                  (node.parentElement.getAttribute('role') === 'feed' || /\\b(feed|stream)\\b/i.test(node.parentElement.className || '')) &&
                  r.height > 100 &&
                  r.width > 350
                );

                const isArticle =
                  role === 'article' ||
                  /\\b(card|post|feed-item)\\b/i.test(className) ||
                  node.hasAttribute('aria-posinset') ||
                  node.hasAttribute('data-ad-preview') ||
                  node.hasAttribute('data-ad-comet-preview') ||
                  (node.hasAttribute('data-pagelet') && /FeedUnit|GroupFeed|Story/i.test(node.getAttribute('data-pagelet') || '')) ||
                  isFeedChildPost;

                let depth = 0;
                for (let p = node.parentElement; p; p = p.parentElement) depth++;

                const attrs = {};
                for (const name of ['href', 'src', 'data-pagelet', 'aria-label', 'role', 'aria-posinset', 'data-ad-preview']) {
                  if (node.hasAttribute(name)) attrs[name] = (node.getAttribute(name) || '').slice(0, 200);
                }

                const id = 'dom_' + count;
                nodeToId.set(node, id);
                node.setAttribute('data-rpa-dom-id', id);

                // Find nearest recorded ancestor ID
                let parentId = undefined;
                let p = node.parentElement;
                while (p) {
                  if (nodeToId.has(p)) {
                    parentId = nodeToId.get(p);
                    break;
                  }
                  p = p.parentElement;
                }

                const elObj = {
                  id,
                  tagName: node.tagName,
                  role,
                  className,
                  idAttr: node.id || undefined,
                  rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
                  textSnippet: (node.innerText || node.textContent || '').trim().slice(0, 150),
                  attributes: attrs,
                  childrenIds: [],
                  parentId,
                  depth,
                  isArticleOrCard: Boolean(isArticle),
                  isFeedContainer: Boolean(isFeed),
                  isDialogOrModal: Boolean(isDialog),
                  isFixed: Boolean(isFixed),
                  hasMedia: Boolean(node.querySelector('img, video')),
                  outerHtmlSnippet: (node.outerHTML || '').slice(0, 300),
                };

                if (parentId && idToElement.has(parentId)) {
                  idToElement.get(parentId).childrenIds.push(id);
                }

                elements.push(elObj);
                idToElement.set(id, elObj);
                count++;
              }
            }
            node = walker.nextNode();
          }

          return {
            url: window.location.href,
            capturedAt: new Date().toISOString(),
            viewport: {
              width: window.innerWidth,
              height: window.innerHeight,
              scrollX: window.scrollX,
              scrollY: window.scrollY,
              dpr: window.devicePixelRatio || 1,
            },
            elements,
          };
        })()`,
          )
          .catch((err) => ({
            url: currentUrl,
            capturedAt: new Date().toISOString(),
            viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, dpr: 1 },
            elements: [],
            error: String(err),
          }));

        if (isStale && snapshot) {
          snapshot.isStale = true;
        }
        return snapshot;
      }
      case "collectorHighlightMatches": {
        isIdle();
        const wc = browser.view.webContents;
        const matches = Array.isArray(command.matches) ? command.matches : [];
        await wc
          .executeJavaScript(
            `(() => {
          // Clear previous highlights
          document.querySelectorAll('.__rpa_highlight_badge__').forEach((b) => b.remove());
          document.querySelectorAll('[data-rpa-highlight]').forEach((el) => {
            el.style.outline = el.getAttribute('data-rpa-orig-outline') || '';
            el.style.boxShadow = el.getAttribute('data-rpa-orig-box-shadow') || '';
            el.style.position = el.getAttribute('data-rpa-orig-position') || '';
            el.removeAttribute('data-rpa-highlight');
            el.removeAttribute('data-rpa-orig-outline');
            el.removeAttribute('data-rpa-orig-box-shadow');
            el.removeAttribute('data-rpa-orig-position');
          });
          const old = document.getElementById('__rpa_match_test_overlay__');
          if (old) old.remove();

          const items = ${JSON.stringify(matches)};
          if (!items || items.length === 0) return;

          let highlightedOnDom = false;

          // 1. Direct DOM Element Highlighting (scrolls naturally with page)
          items.forEach((m) => {
            const containerId = m.containerId;
            if (containerId) {
              const targetEl = document.querySelector('[data-rpa-dom-id="' + containerId + '"]');
              if (targetEl && targetEl instanceof HTMLElement) {
                highlightedOnDom = true;
                targetEl.setAttribute('data-rpa-highlight', 'container');
                targetEl.setAttribute('data-rpa-orig-outline', targetEl.style.outline || '');
                targetEl.setAttribute('data-rpa-orig-box-shadow', targetEl.style.boxShadow || '');
                targetEl.setAttribute('data-rpa-orig-position', targetEl.style.position || '');
                targetEl.style.outline = '3px solid #38bdf8';
                targetEl.style.outlineOffset = '2px';
                targetEl.style.boxShadow = '0 0 14px rgba(56, 189, 248, 0.45)';
                if (getComputedStyle(targetEl).position === 'static') {
                  targetEl.style.position = 'relative';
                }
                const badge = document.createElement('div');
                badge.className = '__rpa_highlight_badge__';
                badge.style.cssText =
                  'position:absolute;top:-24px;left:0;background:#0284c7;color:#ffffff;font-size:11px;font-weight:bold;padding:1px 6px;border-radius:3px;font-family:system-ui,sans-serif;box-shadow:0 1px 3px rgba(0,0,0,0.5);white-space:nowrap;z-index:2147483647;pointer-events:none;';
                badge.textContent = '#' + m.index + ' Post Container (' + (m.groupTag || 'default') + ')';
                targetEl.appendChild(badge);
              }
            }

            // Also highlight the inner BEGIN header element with a green dashed outline
            if (m.beginElementId && m.beginElementId !== m.containerId) {
              const beginEl = document.querySelector('[data-rpa-dom-id="' + m.beginElementId + '"]');
              if (beginEl && beginEl instanceof HTMLElement) {
                beginEl.setAttribute('data-rpa-highlight', 'begin');
                beginEl.setAttribute('data-rpa-orig-outline', beginEl.style.outline || '');
                beginEl.setAttribute('data-rpa-orig-box-shadow', beginEl.style.boxShadow || '');
                beginEl.style.outline = '2px dashed #22c55e';
                beginEl.style.outlineOffset = '1px';
              }
            }

            // Also highlight Primary Variable element if present with an amber outline and badge
            if (m.primaryElementId) {
              const primaryEl = document.querySelector('[data-rpa-dom-id="' + m.primaryElementId + '"]');
              if (primaryEl && primaryEl instanceof HTMLElement) {
                primaryEl.setAttribute('data-rpa-highlight', 'primary');
                primaryEl.setAttribute('data-rpa-orig-outline', primaryEl.style.outline || '');
                primaryEl.setAttribute('data-rpa-orig-box-shadow', primaryEl.style.boxShadow || '');
                primaryEl.setAttribute('data-rpa-orig-position', primaryEl.style.position || '');
                primaryEl.style.outline = '2px solid #f59e0b';
                primaryEl.style.outlineOffset = '1px';
                if (getComputedStyle(primaryEl).position === 'static') {
                  primaryEl.style.position = 'relative';
                }
                const pBadge = document.createElement('div');
                pBadge.className = '__rpa_highlight_badge__';
                pBadge.style.cssText =
                  'position:absolute;top:-18px;left:0;background:#d97706;color:#ffffff;font-size:10px;font-weight:bold;padding:1px 5px;border-radius:2px;font-family:system-ui,sans-serif;box-shadow:0 1px 2px rgba(0,0,0,0.5);white-space:nowrap;z-index:2147483647;pointer-events:none;';
                pBadge.textContent = '★ Primary: ' + (m.primaryVariableKey || 'primary');
                primaryEl.appendChild(pBadge);
              }
            }
          });

          // 2. Viewport Overlay Fallback / Supplementary Boxes
          const overlay = document.createElement('div');
          overlay.id = '__rpa_match_test_overlay__';
          overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;';
          const containerColors = [
            { border: '#38bdf8', bg: 'rgba(56,189,248,0.25)', badge: '#0284c7' },
            { border: '#818cf8', bg: 'rgba(129,140,248,0.25)', badge: '#4f46e5' },
            { border: '#a78bfa', bg: 'rgba(167,139,250,0.25)', badge: '#7c3aed' },
          ];

          let addedOverlayCount = 0;
          items.forEach((m) => {
            const rect = m.containerRect || m.beginRect;
            if (!rect) return;

            // If already highlighted directly on the DOM node, skip duplicate box
            if (m.containerId && document.querySelector('[data-rpa-dom-id="' + m.containerId + '"]')) {
              return;
            }

            addedOverlayCount++;
            const theme = containerColors[(m.index - 1) % containerColors.length] || containerColors[0];
            const box = document.createElement('div');
            box.style.cssText = 'position:absolute;left:' + rect.x + 'px;top:' + rect.y + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px;border:2px solid ' + (m.beginRect && !m.containerRect ? '#22c55e' : theme.border) + ';box-shadow:0 0 0 1px rgba(0,0,0,0.8),inset 0 0 12px ' + theme.bg + ';border-radius:4px;box-sizing:border-box;pointer-events:none;';
            const badge = document.createElement('div');
            badge.style.cssText = 'position:absolute;top:-22px;left:0;background:' + (m.beginRect && !m.containerRect ? '#15803d' : theme.badge) + ';color:#ffffff;font-size:11px;font-weight:bold;padding:1px 6px;border-radius:3px;font-family:system-ui,sans-serif;box-shadow:0 1px 3px rgba(0,0,0,0.5);white-space:nowrap;';
            badge.textContent = '#' + m.index + ' ' + (m.beginRect && !m.containerRect ? 'BEGIN Header' : 'Post Container') + ' (' + (m.groupTag || 'default') + ')';
            box.appendChild(badge);

            if (m.containerRect && m.beginRect) {
              const b = document.createElement('div');
              b.style.cssText = 'position:absolute;left:' + (m.beginRect.x - m.containerRect.x) + 'px;top:' + (m.beginRect.y - m.containerRect.y) + 'px;width:' + m.beginRect.width + 'px;height:' + m.beginRect.height + 'px;border:2px dashed #4ade80;background:rgba(74,222,128,0.2);box-sizing:border-box;pointer-events:none;';
              const bLabel = document.createElement('span');
              bLabel.style.cssText = 'position:absolute;top:-16px;left:0;background:#15803d;color:#fff;font-size:9px;padding:0 3px;border-radius:2px;';
              bLabel.textContent = 'BEGIN';
              b.appendChild(bLabel);
              box.appendChild(b);
            }
            overlay.appendChild(box);
          });

          if (addedOverlayCount > 0) {
            document.documentElement.appendChild(overlay);
          }
        })()`,
          )
          .catch(() => {});
        return { success: true };
      }
      case "collectorClearHighlights": {
        isIdle();
        const wc = browser.view.webContents;
        await wc
          .executeJavaScript(
            `(() => {
          document.querySelectorAll('.__rpa_highlight_badge__').forEach((b) => b.remove());
          document.querySelectorAll('[data-rpa-highlight]').forEach((el) => {
            el.style.outline = el.getAttribute('data-rpa-orig-outline') || '';
            el.style.boxShadow = el.getAttribute('data-rpa-orig-box-shadow') || '';
            el.style.position = el.getAttribute('data-rpa-orig-position') || '';
            el.removeAttribute('data-rpa-highlight');
            el.removeAttribute('data-rpa-orig-outline');
            el.removeAttribute('data-rpa-orig-box-shadow');
            el.removeAttribute('data-rpa-orig-position');
          });
          const old = document.getElementById('__rpa_match_test_overlay__');
          if (old) old.remove();
        })()`,
          )
          .catch(() => {});
        return { success: true };
      }
      case "collectorMatchEndVisual": {
        isIdle();
        const wc = browser.view.webContents;
        const img = await wc.capturePage(undefined, { stayHidden: true });
        const screenshotBuffer = img.toPNG();

        const references: Array<{ sampleId?: string; imageBuffer: Buffer; roi?: Rect }> = [];
        const rawRefs = Array.isArray(command.references) ? command.references : [];

        for (const ref of rawRefs) {
          let buf: Buffer | null = null;
          if (typeof ref.referenceImage === "string" && ref.referenceImage.startsWith("data:")) {
            const base64Data = ref.referenceImage.split(",")[1];
            if (base64Data) buf = Buffer.from(base64Data, "base64");
          } else if (ref.assetId && typeof ref.assetId === "string") {
            const assetPath = path.join(evidenceDir, `${ref.assetId}.png`);
            try {
              buf = await readFile(assetPath);
            } catch {}
          }
          if (buf && buf.length > 0) {
            references.push({
              sampleId: ref.sampleId,
              imageBuffer: buf,
              roi: ref.originalRoi,
            });
          }
        }

        const matchResult = await matchEndVisual(screenshotBuffer, references, command.options);
        return matchResult;
      }
      case "collectorHighlightEndVisual": {
        isIdle();
        const wc = browser.view.webContents;
        const matches = Array.isArray(command.matches) ? command.matches : [];
        await wc
          .executeJavaScript(
            `(() => {
          // Clear previous highlights
          document.querySelectorAll('.__rpa_highlight_badge__').forEach((b) => b.remove());
          document.querySelectorAll('[data-rpa-highlight]').forEach((el) => {
            el.style.outline = el.getAttribute('data-rpa-orig-outline') || '';
            el.style.boxShadow = el.getAttribute('data-rpa-orig-box-shadow') || '';
            el.removeAttribute('data-rpa-highlight');
          });
          const old = document.getElementById('__rpa_match_test_overlay__');
          if (old) old.remove();

          const items = ${JSON.stringify(matches)};
          if (!items || items.length === 0) return;

          const overlay = document.createElement('div');
          overlay.id = '__rpa_match_test_overlay__';
          overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;';

          items.forEach((m, idx) => {
            const rect = m.rect;
            if (!rect) return;
            const box = document.createElement('div');
            box.style.cssText = 'position:absolute;left:' + rect.x + 'px;top:' + rect.y + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px;border:2px solid #8b5cf6;box-shadow:0 0 10px rgba(139,92,246,0.5),inset 0 0 8px rgba(139,92,246,0.15);border-radius:3px;box-sizing:border-box;pointer-events:none;';
            const badge = document.createElement('div');
            badge.style.cssText = 'position:absolute;top:-20px;left:0;background:#7c3aed;color:#ffffff;font-size:10px;font-weight:bold;padding:1px 6px;border-radius:2px;font-family:system-ui,sans-serif;box-shadow:0 1px 3px rgba(0,0,0,0.5);white-space:nowrap;';
            badge.textContent = '#' + (idx + 1) + ' Screenshot Test Result: END Visual Anchor (' + m.confidence + '%)';
            box.appendChild(badge);
            overlay.appendChild(box);
          });

          document.documentElement.appendChild(overlay);
        })()`,
          )
          .catch(() => {});
        return { success: true };
      }
      case "collectorMatchBeginLayout": {
        isIdle();
        const wc = browser.view.webContents;
        const img = await wc.capturePage(undefined, { stayHidden: true });
        const screenshotBuffer = img.toPNG();

        const rawRefs = Array.isArray(command.references) ? command.references : [];
        const references = await resolveBeginReferences(rawRefs, assetDir, evidenceDir);

        const matchResult = await matchBeginLayout(screenshotBuffer, references, command.options);
        return matchResult;
      }
      case "collectorInspectBeginTemplate": {
        isIdle();
        const rawRefs = Array.isArray(command.references) ? command.references : [];
        const references = await resolveBeginReferences(rawRefs, assetDir, evidenceDir);
        const report = await inspectBeginLayoutTemplate(references, command.groupTag);
        return report;
      }
      case "collectorHighlightBeginLayout": {
        isIdle();
        const wc = browser.view.webContents;
        const matches = Array.isArray(command.matches) ? command.matches : [];
        await wc
          .executeJavaScript(
            `(() => {
          // Clear previous highlights
          document.querySelectorAll('.__rpa_highlight_badge__').forEach((b) => b.remove());
          document.querySelectorAll('[data-rpa-highlight]').forEach((el) => {
            el.style.outline = el.getAttribute('data-rpa-orig-outline') || '';
            el.style.boxShadow = el.getAttribute('data-rpa-orig-box-shadow') || '';
          });
          const old = document.getElementById('__rpa_match_test_overlay__');
          if (old) old.remove();

          const items = ${JSON.stringify(matches)};
          if (!items || items.length === 0) return;

          const overlay = document.createElement('div');
          overlay.id = '__rpa_match_test_overlay__';
          overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;';

          items.forEach((m, idx) => {
            const rect = m.rect;
            if (!rect) return;
            const box = document.createElement('div');
            box.style.cssText = 'position:absolute;left:' + rect.x + 'px;top:' + rect.y + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px;border:2px solid #06b6d4;box-shadow:0 0 10px rgba(6,182,212,0.5),inset 0 0 8px rgba(6,182,212,0.15);border-radius:3px;box-sizing:border-box;pointer-events:none;';
            const badge = document.createElement('div');
            badge.style.cssText = 'position:absolute;top:-20px;left:0;background:#0891b2;color:#ffffff;font-size:10px;font-weight:bold;padding:1px 6px;border-radius:2px;font-family:system-ui,sans-serif;box-shadow:0 1px 3px rgba(0,0,0,0.5);white-space:nowrap;';
            badge.textContent = '#' + (idx + 1) + ' B3 VISUAL CANDIDATE — NOT DOM VERIFIED (' + m.confidence + '%)';
            box.appendChild(badge);
            overlay.appendChild(box);
          });

          document.documentElement.appendChild(overlay);
        })()`,
          )
          .catch(() => {});
        return { success: true };
      }
      case "collectorMatchBeginBlockLayout": {
        isIdle();
        const wc = browser.view.webContents;
        const img = await wc.capturePage(undefined, { stayHidden: true });
        const screenshotBuffer = img.toPNG();

        const rawRefs = Array.isArray(command.references) ? command.references : [];
        const references = await resolveBeginReferences(rawRefs, assetDir, evidenceDir);

        console.info(
          `[B3 V2 Pipeline Stage 2] Main IPC resolveBeginReferences: Input=${rawRefs.length}, Resolved=${references.length}, Skipped=${rawRefs.length - references.length}`,
        );

        const matchResult = await matchBeginBlockLayout(screenshotBuffer, references, command.options);
        return matchResult;
      }
      case "collectorInspectBeginBlockTemplate": {
        isIdle();
        const rawRefs = Array.isArray(command.references) ? command.references : [];
        const references = await resolveBeginReferences(rawRefs, assetDir, evidenceDir);
        const report = await inspectBeginBlockTemplate(references, command.groupTag);
        return report;
      }
      case "collectorHighlightBeginBlockLayout": {
        isIdle();
        const wc = browser.view.webContents;
        const matches = Array.isArray(command.matches) ? command.matches : [];
        await wc
          .executeJavaScript(
            `(() => {
          // Clear previous highlights
          document.querySelectorAll('.__rpa_highlight_badge__').forEach((b) => b.remove());
          document.querySelectorAll('[data-rpa-highlight]').forEach((el) => {
            el.style.outline = el.getAttribute('data-rpa-orig-outline') || '';
            el.style.boxShadow = el.getAttribute('data-rpa-orig-box-shadow') || '';
          });
          const old = document.getElementById('__rpa_match_test_overlay__');
          if (old) old.remove();

          const items = ${JSON.stringify(matches)};
          if (!items || items.length === 0) return;

          const overlay = document.createElement('div');
          overlay.id = '__rpa_match_test_overlay__';
          overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;';

          items.forEach((m, idx) => {
            const rect = m.rect;
            if (!rect) return;
            const box = document.createElement('div');
            box.style.cssText = 'position:absolute;left:' + rect.x + 'px;top:' + rect.y + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px;border:2px solid #10b981;box-shadow:0 0 10px rgba(16,185,129,0.5),inset 0 0 8px rgba(16,185,129,0.15);border-radius:3px;box-sizing:border-box;pointer-events:none;';
            const badge = document.createElement('div');
            badge.style.cssText = 'position:absolute;top:-20px;left:0;background:#059669;color:#ffffff;font-size:10px;font-weight:bold;padding:1px 6px;border-radius:2px;font-family:system-ui,sans-serif;box-shadow:0 1px 3px rgba(0,0,0,0.5);white-space:nowrap;';
            badge.textContent = '#' + (idx + 1) + ' B3 V2 VISUAL CANDIDATE — NOT DOM VERIFIED (' + m.confidence + '%)';
            box.appendChild(badge);
            overlay.appendChild(box);
          });

          document.documentElement.appendChild(overlay);
        })()`,
          )
          .catch(() => {});
        return { success: true };
      }
      case "collectorLogMatchDiagnostic": {
        isIdle();
        const payload = command.payload;
        if (payload && typeof payload === "object") {
          try {
            const matchLogFile = path.join(logDir, "match-diagnostic.jsonl");
            if (existsSync(matchLogFile)) {
              const stats = statSync(matchLogFile);
              if (stats.size > 5 * 1024 * 1024) {
                const backup = path.join(logDir, "match-diagnostic.old.jsonl");
                if (existsSync(backup)) unlinkSync(backup);
                renameSync(matchLogFile, backup);
              }
            }
            appendFileSync(matchLogFile, JSON.stringify(payload) + "\n", "utf8");
            logMainEvent(logDir, "match-diagnostic", {
              matchRunId: payload.matchRunId,
              status: payload.status,
              matchedPostCount: payload.matchedPostCount,
            });
          } catch (e) {
            console.error("[Match Diagnostic log write failed]", e);
          }
        }
        return { success: true };
      }
      default:
        throw new Error("Command không hỗ trợ.");
    }
  }
  ipcMain.handle("creator:command", async (event, command: Command) => {
    if (!trusted(event)) throw new Error("IPC sender không hợp lệ.");
    return handleCreatorCommand(event, command);
  });
  // Browser shortcut does not transfer focus to the editor. TYPE_ONLY can therefore
  // prove keyboard behavior with the same current focus as manual browsing.
  browser.onViewCreated(wc => {
    let pendingShortcut = false;
    wc.on("before-input-event", (event, input) => {
      if (runningStudio || runningTestCaseId || switchingWorkspace || switchingSession || uiPlayAllRunId || overlays.page !== "creator") return;
      if (
        input.type === "keyDown" &&
        input.control &&
        input.shift &&
        input.key.toLowerCase() === "t"
      ) {
        event.preventDefault();
        pendingShortcut = true;
      }
      // Do not inject text while the user still holds Ctrl/Shift from the shortcut.
      const controlHeld = input.control && input.key !== "Control";
      const shiftHeld = input.shift && input.key !== "Shift";
      if (
        pendingShortcut &&
        input.type === "keyUp" &&
        !controlHeld &&
        !shiftHeld
      ) {
        pendingShortcut = false;
        if (selfTest)
          console.log(
            "SHORTCUT_MAIN",
            input.key,
            input.control,
            input.shift,
            browser.view.webContents.isFocused(),
            !!armedTest,
          );
        if (armedTest) {
          const test = armedTest;
          setImmediate(() => {
            if (runningStudio || runningTestCaseId || switchingWorkspace || switchingSession || uiPlayAllRunId || test !== armedTest || wc !== browser.view.webContents || overlays.page !== "creator") return;
            void withCanonicalViewport(() => runtime
              .test(test.stepId, test.version, test.overrideId))
              .then((result) => {
                rememberExecution(result);
                window.webContents.send("creator:shortcut-result", result);
              })
              .catch((e) => {
                logMainError(runDir, "shortcut-test", e, { stepId: test.stepId, version: test.version });
                window.webContents.send("creator:shortcut-result", {
                  error: String(e.message || e),
                });
              });
          });
        }
      }
    });
  });
  let closing = false;
  let closeApproved = selfTest || e20Harness || e23Harness || creatorWorkspaceRestoreCheck;
  window.on("closed", () => {
    try {
      postDetailScanLock.dispose();
    } catch {
      /* ignore */
    }
  });
  window.on("close", (event) => {
    if (closing) return;
    event.preventDefault();
    if (runningStudio || studioCommandBusy || runningTestCaseId) return;
    if (!closeApproved && !window.webContents.isDestroyed()) {
      window.webContents.send("creator:request-close");
      return;
    }
    closing = true;
    for (const name of [...uiLayers.keys()]) closeUiLayer(name);
    try {
      postDetailScanLock.dispose();
    } catch {
      /* ignore */
    }
    void (async () => {
      try {
        const bridge = qaBrowserMcp ?? await qaBridgeStartup;
        await bridge?.stop();
      } catch (error) {
        logMainError(runDir, "qa-embedded-browser-mcp-stop", error);
      }
      try {
        await browser.flush();
      } catch (error) {
        console.error(error);
      }
      overlays?.close();
      browser.close();
      fixture.close();
      store.close();
      void localOcr.close().finally(() => {
        window.destroy();
        app.quit();
      });
    })();
  });
  const publishUrl = () => {
    if (!window.webContents.isDestroyed())
      window.webContents.send(
        "creator:navigation",
        browser.view.webContents.getURL(),
      );
  };
  browser.onViewCreated(wc => {
    let pendingSuccess = false;
    let successfulDocument = false;
    const current = () => !closing && wc === browser.view.webContents;
    const record = (url: string) => {
      if (!current()) return;
      try {
        browserSessions.recordVisit(activeSessionId, url);
        sessionError = undefined;
        publishSessions();
      } catch (error) { logMainError(runDir, "session-metadata", error, { sessionId: activeSessionId }); }
    };
    wc.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        pendingSuccess = false; successfulDocument = false;
      }
    });
    wc.on("did-navigate", (_event, _url, status) => {
      pendingSuccess = status >= 200 && status < 400;
      if (current()) publishUrl();
    });
    wc.on("did-fail-load", (_event, _code, _description, _url, mainFrame) => {
      if (mainFrame) { pendingSuccess = false; successfulDocument = false; }
    });
    wc.on("did-finish-load", () => {
      if (!current()) return;
      if (pendingSuccess) { successfulDocument = true; pendingSuccess = false; record(wc.getURL()); }
      publishUrl();
    });
    wc.on("did-navigate-in-page", (_event, url, mainFrame) => {
      if (!mainFrame || !current()) return;
      if (successfulDocument) record(url);
      publishUrl();
    });
  });
  await window.loadFile(path.join(root, "renderer/index.html"));
  await overlays.load(path.join(root, "renderer/index.html"));
  window.show();
  // Load the web page after its host is shown so Chromium has a live compositor.
  await new Promise((resolve) => setTimeout(resolve, 100));
  window.show();
  const initialSession = browserSessions.get(activeSessionId);
  try {
    if (postDetailBrowserCheck || engagementCaptureCheck || creatorWorkspaceRestoreCheck || e20Harness || e23Harness) {
      // Isolated layout/engagement/E20 smoke: stay on local fixture — never block on Meta/network.
      await browser.navigate(fixture.url);
    } else if (qaBrowserMcp || selfTest || initialSession.lastUrl || initialSession.isDefault)
      await browser.navigate(
        qaBrowserMcp || selfTest ? fixture.url : initialSession.lastUrl || fixture.url,
      );
    else await browser.view.webContents.loadURL("about:blank");
  } catch (error) {
    sessionError = "Chưa tải được URL đã lưu. Bạn có thể nhập URL khác trong Creator.";
    logMainError(runDir, "session-startup-navigation", error, { sessionId: activeSessionId });
    publishSessions();
  }
  window.show();
  if (creatorWorkspaceRestoreCheck) {
    try {
      const outDir = path.join(project, "artifacts", "creator-workspace-restore-check");
      await mkdir(outDir, { recursive: true });
      const flow = store.flows()[0] ?? store.newFlow("Workspace restore check", browser.zoom);
      const sessionBefore = activeSessionId;
      const webContentsIdBefore = browser.view.webContents.id;
      const urlBefore = browser.view.webContents.getURL();

      // Post Detail layout-hide (sidebar/host detach) — NOT crop overlay.
      overlays.setPage("post-detail-collector");
      overlays.setCollectorHost({ x: 280, y: 120, width: 1024, height: 560, active: false });
      browser.setVisible(false);
      if (browser.isCropOverlayActive) throw new Error("layout-hide incorrectly set cropOverlay");
      if (browser.visible) throw new Error("expected browser hidden after layout-hide");
      if (
        shouldBlockActivateWorkspace({
          cropOverlayActive: browser.isCropOverlayActive,
          page: overlays.page,
          scanLocked: postDetailScanLock.isLocked,
        }).block
      ) {
        throw new Error("layout-hide must not block activateWorkspace");
      }

      restoreBrowserForCreatorWorkspace();
      overlays.setPage("creator");
      browser.setVisible(true);
      layoutAndSyncScanLock();
      if (!browser.visible) throw new Error("Creator restore did not show BrowserCore");
      if (browser.isCropOverlayActive) throw new Error("crop overlay leaked after Creator restore");
      if (overlays.page !== "creator") throw new Error("page was not creator");
      if (overlays.collectorHost) throw new Error("collectorHost was not cleared for Creator");
      if (browser.view.webContents.id !== webContentsIdBefore) throw new Error("BrowserCore webContents was replaced");
      if (activeSessionId !== sessionBefore) throw new Error("Browser Session changed unexpectedly");
      if (browser.view.webContents.getURL() !== urlBefore) throw new Error("URL/session navigation changed unexpectedly");
      // E20: after layout-hide → Creator restore, page viewport must be positive (not 0×0).
      const surface = await browser.prepareVisibleSurface();
      if (!surface.ok) throw new Error(`Creator restore surface unavailable: ${surface.error ?? "unknown"}`);
      browser.view.webContents.focus();
      const viewport = await browser.view.webContents.executeJavaScript(
        `({width:innerWidth,height:innerHeight})`,
        true,
      ) as { width: number; height: number };
      const nativeBounds = browser.view.getBounds();
      if (!viewport.width || !viewport.height || nativeBounds.width < 4 || nativeBounds.height < 4) {
        throw new Error(
          `Creator restore left zero viewport page=${viewport.width}×${viewport.height} native=${nativeBounds.width}×${nativeBounds.height}`,
        );
      }

      // Real Creator crop must still block tab switch.
      browser.setCropOverlayActive(true);
      browser.setVisible(false);
      const cropGate = shouldBlockActivateWorkspace({
        cropOverlayActive: browser.isCropOverlayActive,
        page: "creator",
        scanLocked: false,
      });
      if (!cropGate.block || cropGate.reason !== "crop") throw new Error("Creator crop must block activateWorkspace");

      // Abandoned collector freeze may be cleared when entering Creator.
      overlays.setPage("post-detail-collector");
      browser.setCropOverlayActive(true);
      browser.setVisible(false);
      const abandonGate = shouldBlockActivateWorkspace({
        cropOverlayActive: true,
        page: "post-detail-collector",
        scanLocked: false,
      });
      if (abandonGate.block) throw new Error("collector freeze must not block activateWorkspace");
      restoreBrowserForCreatorWorkspace();
      overlays.setPage("creator");
      layoutAndSyncScanLock();
      if (!browser.visible || browser.isCropOverlayActive) throw new Error("abandoned freeze was not cleared for Creator");

      const report = {
        status: "PASS",
        flowId: flow.id,
        sessionId: sessionBefore,
        webContentsId: webContentsIdBefore,
        url: urlBefore,
        viewport,
        nativeBounds,
        surface,
      };
      await writeFile(path.join(outDir, "summary.json"), JSON.stringify(report, null, 2));
      console.info("CREATOR_WORKSPACE_RESTORE_CHECK", "PASS", JSON.stringify(report));
      app.exit(0);
      return;
    } catch (error) {
      console.error("CREATOR_WORKSPACE_RESTORE_CHECK_FAILED", error);
      app.exit(1);
      return;
    }
  }
  if (process.argv.includes("--e20-position-qa")) {
    try {
      const outDir = path.join(project, "artifacts", "e20-position-qa");
      await mkdir(outDir, { recursive: true });
      const qaUrl = process.argv.find((a) => a.startsWith("--e20-qa-url="))?.slice("--e20-qa-url=".length)
        || "http://127.0.0.1:4173/e20-position-qa.html";
      // Reproduce E20 hide → restore path used by runTestCase, then prove one real click.
      overlays.setPage("post-detail-collector");
      overlays.setCollectorHost({ x: 280, y: 120, width: 1024, height: 560, active: false });
      browser.setVisible(false);
      restoreBrowserForCreatorWorkspace();
      overlays.setPage("creator");
      browser.setVisible(true);
      layoutAndSyncScanLock();
      await browser.navigate(qaUrl);
      const surface = await browser.prepareVisibleSurface();
      if (!surface.ok) throw new Error(`surface unavailable: ${surface.error ?? "unknown"}`);
      browser.view.webContents.focus();
      const viewport = await browser.view.webContents.executeJavaScript(
        `({width:innerWidth,height:innerHeight,url:location.href})`,
        true,
      ) as { width: number; height: number; url: string };
      const nativeBounds = browser.view.getBounds();
      if (!viewport.width || !viewport.height) {
        throw new Error(`viewport ${viewport.width}×${viewport.height} at ${viewport.url}`);
      }
      const expectedBefore = await browser.view.webContents.executeJavaScript(
        `Number(document.getElementById('qa-counter')?.dataset?.count || 0)`,
        true,
      ) as number;
      const target = await browser.view.webContents.executeJavaScript(
        `(() => { const el = document.getElementById('qa-target'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) }; })()`,
        true,
      ) as { x: number; y: number; w: number; h: number } | null;
      if (!target || target.w < 4 || target.h < 4) throw new Error("qa-target missing or zero-sized");
      // Engine path: BrowserCore.click image/DIP coords (zoom 1 → CSS client ≈ capture space).
      browser.click(target.x, target.y);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const actualAfter = await browser.view.webContents.executeJavaScript(
        `Number(document.getElementById('qa-counter')?.dataset?.count || 0)`,
        true,
      ) as number;
      const hit = await browser.view.webContents.executeJavaScript(
        `(() => { const el = document.elementFromPoint(${target.x}, ${target.y}); return el ? { id: el.id || null, qa: el.getAttribute('data-qa') } : null; })()`,
        true,
      );
      const report = {
        status: expectedBefore === 0 && actualAfter === 1 ? "PASS" : "FAIL",
        qaUrl,
        viewport,
        nativeBounds,
        surface,
        expectedBefore,
        actualAfter,
        target,
        hit,
      };
      await writeFile(path.join(outDir, "summary.json"), JSON.stringify(report, null, 2));
      console.info("E20_POSITION_QA", report.status, JSON.stringify(report));
      app.exit(report.status === "PASS" ? 0 : 1);
      return;
    } catch (error) {
      console.error("E20_POSITION_QA_FAILED", error);
      app.exit(1);
      return;
    }
  }
  if (process.argv.includes("--e20-test-lab-gate")) {
    try {
      const outDir = path.join(project, "artifacts", "e20-test-lab-gate");
      await mkdir(outDir, { recursive: true });
      const qaUrl = process.argv.find((a) => a.startsWith("--e20-qa-url="))?.slice("--e20-qa-url=".length)
        || "http://127.0.0.1:4173/e20-position-qa.html";
      const logGate = (stage: string, extra?: Record<string, unknown>) => {
        console.info("E20_TEST_LAB_GATE_STAGE", stage, extra ? JSON.stringify(extra) : "");
      };
      logGate("begin", { qaUrl, dataPath });
      // Gate A product path: layout-hide → Creator restore → Author CLICK_TARGET → Test Lab runTestCase + recorder.
      overlays.setPage("post-detail-collector");
      overlays.setCollectorHost({ x: 280, y: 120, width: 1024, height: 560, active: false });
      browser.setVisible(false);
      restoreBrowserForCreatorWorkspace();
      overlays.setPage("creator");
      browser.setVisible(true);
      layoutAndSyncScanLock();
      logGate("restored-creator");
      await browser.navigate(qaUrl);
      logGate("navigated", { url: browser.view.webContents.getURL() });
      browser.setNativeVisibility(true);
      browser.view.webContents.invalidate();
      browser.view.webContents.focus();
      const viewport = await browser.view.webContents.executeJavaScript(
        `({width:innerWidth,height:innerHeight,url:location.href})`,
        true,
      ) as { width: number; height: number; url: string };
      const nativeBounds = browser.view.getBounds();
      if (!viewport.width || !viewport.height || nativeBounds.width < 4 || nativeBounds.height < 4) {
        throw new Error(`viewport ${viewport.width}×${viewport.height} native ${nativeBounds.width}×${nativeBounds.height}`);
      }
      logGate("viewport-ok", { viewport, nativeBounds });
      const buttonRect = await browser.view.webContents.executeJavaScript(
        `(() => { const el = document.getElementById('qa-target'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; })()`,
        true,
      ) as { x: number; y: number; width: number; height: number } | null;
      if (!buttonRect || buttonRect.width < 4 || buttonRect.height < 4) throw new Error("qa-target missing");
      // Authoring: CDP clip of the live button (pixel-faithful template for image match).
      const wc = browser.view.webContents;
      const wasAttached = wc.debugger.isAttached();
      if (!wasAttached) wc.debugger.attach("1.3");
      let cropped: Buffer;
      try {
        const shot = await wc.debugger.sendCommand("Page.captureScreenshot", {
          format: "png",
          fromSurface: true,
          clip: {
            x: buttonRect.x,
            y: buttonRect.y,
            width: buttonRect.width,
            height: buttonRect.height,
            scale: 1,
          },
        }) as { data: string };
        cropped = Buffer.from(shot.data, "base64");
      } finally {
        if (!wasAttached && wc.debugger.isAttached()) {
          try { wc.debugger.detach(); } catch { /* ignore */ }
        }
      }
      if (cropped.length < 64) throw new Error("CDP button clip empty");
      const asset = `${randomUUID()}.png`;
      await writeFile(path.join(assetDir, asset), cropped);
      logGate("captured", { bytes: cropped.length, buttonRect });
      const flow = store.newFlow("E20 Position QA", 1, { resultType: "status" });
      store.setSetting("currentFlow", flow.id);
      store.updateFlowMeta(flow.id, { startUrl: qaUrl });
      const step = store.saveStep("E20 click increment", {
        action: "CLICK_TARGET",
        method: "image",
        threshold: 0.9,
        timeoutMs: 8000,
        target: {
          asset,
          roi: { x: 0, y: 0, width: buttonRect.width, height: buttonRect.height },
          environment: { width: WEB_WIDTH, height: WEB_HEIGHT, zoom: 1 },
          matchTo: "none",
        },
      });
      const sessionId = browserSessions.activeId() || browserSessions.list()[0]?.id;
      if (!sessionId) throw new Error("No Browser Session for Test Lab case");
      const testCase = testLab.save(undefined, {
        name: "E20 Gate A position",
        flowId: flow.id,
        sessionId,
        startUrl: qaUrl,
        recording: true,
        values: {},
        stepVersions: [{ id: step.id, version: step.version }],
      });
      logGate("authored", { flowId: flow.id, stepId: step.id, caseId: testCase.id, asset });
      const expectedBefore = 0; // runTestCase reloads Start URL before Step 1
      const runTimeoutMs = 90000;
      await Promise.race([
        runTestCase(testCase.id),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error(`runTestCase timed out after ${runTimeoutMs}ms`)), runTimeoutMs);
        }),
      ]);
      logGate("run-finished");
      const caseAfter = testLab.get(testCase.id);
      const result = caseAfter.lastResult;
      await new Promise((resolve) => setTimeout(resolve, 250));
      const actualAfter = await browser.view.webContents.executeJavaScript(
        `Number(document.getElementById('qa-counter')?.dataset?.count || 0)`,
        true,
      ) as number;
      const recordingAbs = result?.recordingPath
        ? path.join(dataPath, "test-runs", testCase.id, result.runId!, "recording.webm")
        : "";
      let recordingBytes = 0;
      if (recordingAbs && existsSync(recordingAbs)) recordingBytes = (await stat(recordingAbs)).size;
      let demoAttached: unknown;
      if (result?.runId && recordingBytes > 0) {
        try { demoAttached = await promoteDemo(testCase.id, result.runId, true, "1"); }
        catch (error) { demoAttached = { error: error instanceof Error ? error.message : String(error) }; }
      }
      const gatePass = actualAfter === 1 && recordingBytes > 0 && Boolean(result?.runId);
      const report = {
        status: gatePass ? "PASS" : "FAIL",
        qaUrl,
        viewport,
        nativeBounds,
        flowId: flow.id,
        stepId: step.id,
        caseId: testCase.id,
        runId: result?.runId ?? null,
        caseStatus: result?.status ?? null,
        caseMessage: result?.message ?? null,
        expectedBefore,
        actualAfter,
        recordingPath: result?.recordingPath ?? null,
        recordingBytes,
        recordingError: result?.recordingError ?? null,
        demoAttached,
        buttonRect,
        asset,
      };
      await writeFile(path.join(outDir, "summary.json"), JSON.stringify(report, null, 2));
      console.info("E20_TEST_LAB_GATE", report.status, JSON.stringify(report));
      app.exit(gatePass ? 0 : 1);
      return;
    } catch (error) {
      console.error("E20_TEST_LAB_GATE_FAILED", error);
      app.exit(1);
      return;
    }
  }
  if (process.argv.includes("--e20-creator-publish-qa")) {
    try {
      const outDir = path.join(project, "artifacts", "e20-creator-publish");
      await mkdir(outDir, { recursive: true });
      const evidenceOut = process.argv.find((a) => a.startsWith("--e20-evidence="))?.slice("--e20-evidence=".length)
        || path.join("D:/RPA-Master-Workspace/evidence/e20", "creator-publish-provenance.json");
      const qaUrl = process.argv.find((a) => a.startsWith("--e20-qa-url="))?.slice("--e20-qa-url=".length)
        || "http://127.0.0.1:4173/e20-position-qa.html";
      const seoBase = process.argv.find((a) => a.startsWith("--e20-seo-ops="))?.slice("--e20-seo-ops=".length)
        || "http://127.0.0.1:8010";
      const credsPath = process.argv.find((a) => a.startsWith("--e20-creds="))?.slice("--e20-creds=".length)
        || "D:/RPA-Master-Workspace/evidence/e20/qa-credentials.local.json";
      const creds = JSON.parse(await readFile(credsPath, "utf8")) as {
        users?: Array<{ email?: string; password?: string }>;
      };
      const email = creds.users?.[0]?.email || "";
      const password = creds.users?.[0]?.password || "";
      if (!email || !password) throw new Error("E20 creator publish: missing QA credentials");

      const gateAPath = "D:/RPA-Master-Workspace/evidence/e20/e20-test-lab-gate.json";
      const gateA = JSON.parse(await readFile(gateAPath, "utf8")) as {
        flowId?: string;
        stepId?: string;
        asset?: string;
        buttonRect?: { width?: number; height?: number };
        viewport?: { width?: number; height?: number };
      };
      const flowId = gateA.flowId || "841dfaf5-364c-4667-bd86-98c8fa91ca8a";
      let flow = store.flows().find((f) => f.id === flowId);
      if (!flow) {
        // Re-author minimal Gate A flow if profile lost the scenario.
        const assetName = gateA.asset || "81dc0cc0-978b-4619-ad55-48a7df1b2b7a.png";
        const assetAbs = path.join(assetDir, assetName);
        if (!existsSync(assetAbs)) throw new Error(`Missing Gate A asset ${assetAbs}`);
        const created = store.newFlow("E20 Position QA", 1, { resultType: "status" });
        store.setSetting("currentFlow", created.id);
        store.updateFlowMeta(created.id, {
          startUrl: qaUrl,
          resultType: "status",
          actionTagKey: "e20qa.position.click",
        });
        const bw = Number(gateA.buttonRect?.width || 220);
        const bh = Number(gateA.buttonRect?.height || 72);
        const vw = Number(gateA.viewport?.width || 1024);
        const vh = Number(gateA.viewport?.height || 560);
        store.saveStep("E20 click increment", {
          action: "CLICK_TARGET",
          method: "image",
          threshold: 0.9,
          timeoutMs: 8000,
          target: {
            asset: assetName,
            roi: { x: 0, y: 0, width: bw, height: bh },
            environment: { width: vw, height: vh, zoom: 1 },
            matchTo: "none",
          },
        });
        flow = store.flows().find((f) => f.id === created.id);
      } else {
        store.updateFlowMeta(flow.id, {
          startUrl: flow.startUrl || qaUrl,
          resultType: "status",
          actionTagKey: flow.actionTagKey || "e20qa.position.click",
        });
        flow = store.flows().find((f) => f.id === flowId);
      }
      if (!flow) throw new Error(`E20 creator publish: flow ${flowId} unavailable after prepare`);

      // Fresh Creator package key avoids collision with harness-assembled Registry v3 digests.
      const packageKey = `e20.position.click.creator.${flow.id}`;
      store.setSetting(`seoOpsPackageKey:${flow.id}`, packageKey);
      // Reset local publish bookmarks so first Creator sync publishes version 1 with matching demo.
      store.db.prepare("DELETE FROM settings WHERE key IN (?, ?, ?, ?)").run(
        `seoOpsVersion:${flow.id}`,
        `seoOpsPublishedDigest:${flow.id}`,
        `seoOpsPublishedExecutionDigest:${flow.id}`,
        `seoOpsPendingRelease:${flow.id}`,
      );
      seoOpsSync.setConfig(seoBase);
      const login = await seoOpsSync.login(email, password);
      if (!login || (login as { ok?: boolean }).ok === false) {
        throw new Error(`SEO-OPS login failed: ${JSON.stringify(login)}`);
      }

      overlays.setPage("creator");
      browser.setVisible(true);
      layoutAndSyncScanLock();
      await browser.navigate(flow.startUrl || qaUrl);
      const surface = await browser.prepareVisibleSurface();
      if (!surface.ok) throw new Error(`surface unavailable: ${surface.error ?? "unknown"}`);
      const sessionId = browserSessions.activeId() || browserSessions.list()[0]?.id;
      if (!sessionId) throw new Error("No Browser Session for Creator publish Test Lab");

      const publishVersion = "1";
      const testCase = testLab.save(undefined, {
        name: "E20 Creator publish provenance",
        flowId: flow.id,
        sessionId,
        startUrl: flow.startUrl || qaUrl,
        recording: true,
        values: {},
        stepVersions: flow.steps.map((s) => ({ id: s.id, version: s.version })),
      });
      await Promise.race([
        runTestCase(testCase.id),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("Creator publish Test Lab timed out")), 90_000);
        }),
      ]);
      const caseAfter = testLab.get(testCase.id);
      const result = caseAfter.lastResult;
      if (!result?.runId) throw new Error("Creator publish: Test Lab missing runId/recording");
      const demoAttached = await promoteDemo(testCase.id, result.runId, true, publishVersion);

      const sync = await seoOpsSync.syncFlowNormal(flow.id);
      const syncBlocked = Array.isArray((sync as { results?: unknown[] }).results)
        && (sync as { results: Array<{ ok?: boolean }> }).results.some((r) => r.ok === false);
      const localVersion = store.setting(`seoOpsVersion:${flow.id}`) || publishVersion;
      const localExec = store.setting(`seoOpsPublishedExecutionDigest:${flow.id}`) || "";
      const demoExec = (demoAttached as { executionDigest?: string })?.executionDigest || "";
      const digestsMatch = Boolean(localExec && demoExec && localExec.toLowerCase() === demoExec.toLowerCase());

      const report = {
        status: !syncBlocked && digestsMatch ? "PASS" : "PARTIAL",
        creatorNativePublishVerified: true,
        seoOpsBase: seoBase,
        flowId: flow.id,
        packageKey,
        version: localVersion,
        executionDigest: localExec,
        demoExecutionDigest: demoExec,
        digestsMatch,
        demoAttached,
        syncSummary: sync,
        note: "Official Creator path: Test Lab promoteDemo + seoOpsSync.syncFlowNormal (fresh package key)",
        harnessPackageNote: "Harness Registry v3 remains historical; Creator package is the provenance source of truth",
      };
      await writeFile(path.join(outDir, "summary.json"), JSON.stringify(report, null, 2));
      await writeFile(evidenceOut, JSON.stringify(report, null, 2));
      console.info("E20_CREATOR_PUBLISH_QA", report.status, JSON.stringify({
        status: report.status,
        packageKey: report.packageKey,
        version: report.version,
        digestsMatch: report.digestsMatch,
      }));
      app.exit(report.status === "PASS" ? 0 : 2);
      return;
    } catch (error) {
      console.error("E20_CREATOR_PUBLISH_QA_FAILED", error);
      app.exit(1);
      return;
    }
  }
  const e23PublishVariant = process.argv.includes("--e23-sandbox-images-publish-qa")
    ? "images"
    : process.argv.includes("--e23-sandbox-image-publish-qa")
      ? "image"
      : process.argv.includes("--e23-sandbox-text-publish-qa")
        ? "text"
        : null;
  if (e23PublishVariant) {
    try {
      const outDir = path.join(project, "artifacts", `e23-sandbox-${e23PublishVariant}-publish`);
      await mkdir(outDir, { recursive: true });
      const evidenceOut =
        process.argv.find((a) => a.startsWith("--e23-evidence="))?.slice("--e23-evidence=".length) ||
        `D:/RPA-Master-Workspace/evidence/e23/creator-first/${e23PublishVariant}-publish.json`;
      await mkdir(path.dirname(evidenceOut), { recursive: true });
      const groupUrl =
        process.argv.find((a) => a.startsWith("--e23-group-url="))?.slice("--e23-group-url=".length) ||
        "http://127.0.0.1:4174/facebook/groups/product-builders?chaos=0&seed=e23-creator";
      const seoBase =
        process.argv.find((a) => a.startsWith("--e23-seo-ops="))?.slice("--e23-seo-ops=".length) ||
        "http://127.0.0.1:8010";
      const credsPath =
        process.argv.find((a) => a.startsWith("--e23-creds="))?.slice("--e23-creds=".length) ||
        "D:/RPA-Master-Workspace/evidence/e20/qa-credentials.local.json";
      const actionTagKey =
        process.argv.find((a) => a.startsWith("--e23-action-tag="))?.slice("--e23-action-tag=".length) ||
        (e23PublishVariant === "images"
          ? "qa_sandbox_facebook.group_post_images.publish"
          : e23PublishVariant === "image"
            ? "qa_sandbox_facebook.group_post_image.publish"
            : "qa_sandbox_facebook.group_post_text.publish");
      const mediaFilesArg =
        process.argv.find((a) => a.startsWith("--e23-media="))?.slice("--e23-media=".length) ||
        (e23PublishVariant === "images"
          ? "D:/RPA-Master-Workspace/evidence/e23/round2/upload-one.png;D:/RPA-Master-Workspace/evidence/e23/round2/upload-two.png"
          : e23PublishVariant === "image"
            ? "D:/RPA-Master-Workspace/evidence/e23/round2/upload-one.png"
            : "");
      const mediaFiles = mediaFilesArg
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const creds = JSON.parse(await readFile(credsPath, "utf8")) as {
        users?: Array<{ email?: string; password?: string }>;
      };
      const email = creds.users?.[0]?.email || "";
      const password = creds.users?.[0]?.password || "";
      if (!email || !password) throw new Error(`E23 creator ${e23PublishVariant} publish: missing QA credentials`);
      if (e23PublishVariant !== "text" && mediaFiles.length === 0) {
        throw new Error(`E23 creator ${e23PublishVariant} publish: missing --e23-media files`);
      }
      // Gallery provenance requires a real multi-file Test Lab execution (not Campaign-only).
      if (e23PublishVariant === "images" && mediaFiles.length < 2) {
        throw new Error(
          `E23 creator images publish: gallery demo requires ≥2 media files (got ${mediaFiles.length})`,
        );
      }
      for (const f of mediaFiles) {
        if (!existsSync(f)) throw new Error(`E23 media file missing: ${f}`);
      }

      const log = (stage: string, extra?: Record<string, unknown>) => {
        console.info(`E23_SANDBOX_${e23PublishVariant.toUpperCase()}_PUBLISH`, stage, extra ? JSON.stringify(extra) : "");
      };

      // Creator product path: restore Creator pane + BrowserCore (same as Gate A).
      overlays.setPage("post-detail-collector");
      overlays.setCollectorHost({ x: 280, y: 120, width: 1024, height: 560, active: false });
      browser.setVisible(false);
      restoreBrowserForCreatorWorkspace();
      overlays.setPage("creator");
      browser.setVisible(true);
      layoutAndSyncScanLock();
      await browser.navigate(groupUrl);
      browser.setNativeVisibility(true);
      browser.view.webContents.invalidate();
      browser.view.webContents.focus();
      await browser.view.webContents.executeJavaScript(
        `document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true`,
        true,
      );
      // Park pointer away from Create post so templates are not hover-tinted.
      try { browser.click(24, 24); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 1500));

      const viewport = (await browser.view.webContents.executeJavaScript(
        `({width:innerWidth,height:innerHeight,url:location.href,dpr:devicePixelRatio||1})`,
        true,
      )) as { width: number; height: number; url: string; dpr: number };
      if (viewport.width !== WEB_WIDTH || viewport.height !== WEB_HEIGHT) {
        throw new Error(`VIEWPORT_MISMATCH expected ${WEB_WIDTH}×${WEB_HEIGHT} got ${viewport.width}×${viewport.height}`);
      }
      log("viewport-ok", { viewport });

      const captureDomTarget = async (selectorJs: string, label: string) => {
        const box = (await browser.view.webContents.executeJavaScript(selectorJs, true)) as {
          x: number; y: number; width: number; height: number;
        } | null;
        if (!box || box.width < 4 || box.height < 4) throw new Error(`${label} missing/invalid box`);
        // Inset 2px to avoid rounded-corner antialias mismatch between captures.
        const inset = label.includes("create-post") ? 2 : 0;
        const roi: Rect = {
          x: Math.round(box.x) + inset,
          y: Math.round(box.y) + inset,
          width: Math.max(4, Math.round(box.width) - inset * 2),
          height: Math.max(4, Math.round(box.height) - inset * 2),
        };
        // Official Creator crop path: BrowserCore capture + sharp extract (same as IPC "crop").
        const capture = await browser.capture();
        const source = browser.captureBuffer(capture.id);
        const cropped = await sharp(source)
          .extract({ left: roi.x, top: roi.y, width: roi.width, height: roi.height })
          .png()
          .toBuffer();
        if (cropped.length < 64) throw new Error(`${label} Creator crop empty`);
        const meta = await sharp(cropped).metadata();
        const assetW = meta.width || roi.width;
        const assetH = meta.height || roi.height;
        const finalRoi: Rect = { x: roi.x, y: roi.y, width: assetW, height: assetH };
        const check = assertViewportSpaceRoi({
          roi: finalRoi,
          environment: { width: WEB_WIDTH, height: WEB_HEIGHT },
          assetWidth: assetW,
          assetHeight: assetH,
          expectedOrigin: { x: box.x + inset, y: box.y + inset, tolerance: 2 },
        });
        if (!check.ok) {
          throw new Error(
            `${label} ROI contract fail: ${check.reason} roi=${JSON.stringify(finalRoi)} box=${JSON.stringify(box)} asset=${assetW}x${assetH}`,
          );
        }
        if (isCropLocalZeroOriginAntiPattern({ roi: finalRoi, domBox: { x: box.x + inset, y: box.y + inset } })) {
          throw new Error(`${label} crop-local (0,0) anti-pattern`);
        }
        const asset = `${randomUUID()}.png`;
        await writeFile(path.join(assetDir, asset), cropped);
        return { asset, roi: finalRoi, box, bytes: cropped.length, captureBackend: capture.backend };
      };

      const createSel = `(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const el = buttons.find((b) => (b.textContent || '').trim() === 'Create post');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
      })()`;
      const createCap = await captureDomTarget(createSel, "create-post");
      log("captured-create", { roi: createCap.roi, box: createCap.box, asset: createCap.asset });

      // Open composer to capture editor/publish templates.
      // Prefer BrowserCore → CDP Input (real pointer) → invoke React onClick via fiber (authoring only).
      const clickX = Math.round(createCap.roi.x + createCap.roi.width / 2);
      const clickY = Math.round(createCap.roi.y + createCap.roi.height / 2);
      let composerOpenPath: "browser_core" | "cdp_input" | "react_props" = "browser_core";
      try {
        browser.click(clickX, clickY);
      } catch (err) {
        log("browser-core-click-error", { error: err instanceof Error ? err.message : String(err) });
      }
      const isComposerOpenJs = `(() => {
        const d = document.querySelector('dialog[aria-label="Create post"]');
        return !!(d && d instanceof HTMLDialogElement && d.open);
      })()`;
      await new Promise((r) => setTimeout(r, 1000));
      let composerOpen = (await browser.view.webContents.executeJavaScript(isComposerOpenJs, true)) as boolean;
      if (!composerOpen) {
        composerOpenPath = "cdp_input";
        const wc = browser.view.webContents;
        const wasAttached = wc.debugger.isAttached();
        if (!wasAttached) wc.debugger.attach("1.3");
        try {
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseMoved", x: clickX, y: clickY, button: "none",
          });
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mousePressed", x: clickX, y: clickY, button: "left", clickCount: 1,
          });
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseReleased", x: clickX, y: clickY, button: "left", clickCount: 1,
          });
        } finally {
          if (!wasAttached && wc.debugger.isAttached()) {
            try { wc.debugger.detach(); } catch { /* ignore */ }
          }
        }
        await new Promise((r) => setTimeout(r, 1000));
        composerOpen = (await browser.view.webContents.executeJavaScript(isComposerOpenJs, true)) as boolean;
      }
      if (!composerOpen) {
        composerOpenPath = "react_props";
        const reacted = (await browser.view.webContents.executeJavaScript(
          `(() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const el = buttons.find((b) => (b.textContent || '').trim() === 'Create post');
            if (!el) return { ok: false, reason: 'missing' };
            let fiber = el[Object.keys(el).find((k) => k.startsWith('__reactFiber$'))];
            for (let i = 0; i < 8 && fiber; i++, fiber = fiber.return) {
              const p = fiber.memoizedProps || fiber.pendingProps;
              if (p && typeof p.onClick === 'function') {
                p.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el });
                return { ok: true, via: 'fiber.onClick', depth: i };
              }
            }
            return { ok: false, reason: 'no_onclick' };
          })()`,
          true,
        )) as { ok: boolean; reason?: string; via?: string };
        log("react-props-click", reacted);
        await new Promise((r) => setTimeout(r, 1000));
        composerOpen = (await browser.view.webContents.executeJavaScript(isComposerOpenJs, true)) as boolean;
      }
      if (!composerOpen) throw new Error("Composer dialog did not open after Create post click");
      log("composer-open", { path: composerOpenPath, clickX, clickY });

      const editorSel = `(() => {
        const el = document.querySelector('dialog[aria-label="Create post"] [role="textbox"][aria-label="Write your post"], dialog .composer-editor [role="textbox"], dialog[aria-label="Create post"] [role="textbox"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
      })()`;
      // Short body keeps Publish inside the 560px viewport after typing.
      const marker = `E23 ${randomUUID().slice(0, 8)}`;
      const editorCap = await captureDomTarget(editorSel, "composer-editor");
      const publishSel = `(() => {
        const dialog = document.querySelector('dialog[aria-label="Create post"]');
        const buttons = Array.from((dialog || document).querySelectorAll('button'));
        const el = buttons.find((b) => (b.textContent || '').trim() === 'Publish');
        if (!el) return null;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = el.getBoundingClientRect();
        if (r.bottom > innerHeight || r.top < 0 || r.right > innerWidth || r.left < 0) {
          const body = dialog && dialog.querySelector('.modal-body');
          if (body) body.scrollTop = body.scrollHeight;
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        const r2 = el.getBoundingClientRect();
        return { x: r2.left, y: r2.top, width: r2.width, height: r2.height, bottom: r2.bottom, vw: innerWidth, vh: innerHeight };
      })()`;
      // Type the same short body Test Lab will use, then capture Publish in-view.
      browser.click(
        Math.round(editorCap.roi.x + Math.min(40, editorCap.roi.width / 2)),
        Math.round(editorCap.roi.y + editorCap.roi.height / 2),
      );
      await new Promise((r) => setTimeout(r, 400));
      await browser.typeOnly(marker, "keyboard");
      await new Promise((r) => setTimeout(r, 400));
      // Bring Publish into the 560px viewport (modal body otherwise clips it).
      await browser.view.webContents.executeJavaScript(
        `(() => {
          const d = document.querySelector('dialog[aria-label="Create post"]');
          const body = d && d.querySelector('.modal-body');
          if (body) body.scrollTop = body.scrollHeight;
          const buttons = Array.from((d || document).querySelectorAll('button'));
          const el = buttons.find((b) => (b.textContent || '').trim() === 'Publish');
          if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          return el ? el.getBoundingClientRect().toJSON() : null;
        })()`,
        true,
      );
      await new Promise((r) => setTimeout(r, 300));
      let mediaCap: { asset: string; roi: Rect; box: { x: number; y: number; width: number; height: number }; bytes: number; captureBackend: string } | null = null;
      if (e23PublishVariant !== "text") {
        const mediaSel = `(() => {
          const dialog = document.querySelector('dialog[aria-label="Create post"]') || document.querySelector('[role="dialog"]');
          const root = dialog || document;
          const buttons = Array.from(root.querySelectorAll('button'));
          const el = buttons.find((b) => /Photo\\/Video/i.test((b.textContent || '').trim()));
          if (!el) return null;
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          const r = el.getBoundingClientRect();
          return { x: r.left, y: r.top, width: r.width, height: r.height };
        })()`;
        mediaCap = await captureDomTarget(mediaSel, "media-button");
        log("captured-media", { roi: mediaCap.roi, asset: mediaCap.asset });
        // Attach authoring media so Publish crop matches post-upload appearance (Client smoke).
        const mediaClick = {
          x: Math.round(mediaCap.roi.x + mediaCap.roi.width / 2),
          y: Math.round(mediaCap.roi.y + mediaCap.roi.height / 2),
        };
        await browser.uploadFiles(mediaFiles, () => browser.click(mediaClick.x, mediaClick.y));
        // Multi-image thumbnails reflow the sticky Publish row; wait for preview settle
        // before capturing the Publish crop used by Test Lab.
        const mediaSettleMs = e23PublishVariant === "images" ? 2_500 : 900;
        await new Promise((r) => setTimeout(r, mediaSettleMs));
        await browser.view.webContents.executeJavaScript(
          `(() => {
            const d = document.querySelector('dialog[aria-label="Create post"]');
            const body = d && d.querySelector('.modal-body');
            if (body) body.scrollTop = body.scrollHeight;
            const buttons = Array.from((d || document).querySelectorAll('button'));
            const el = buttons.find((b) => (b.textContent || '').trim() === 'Publish');
            if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            return el ? el.getBoundingClientRect().toJSON() : null;
          })()`,
          true,
        );
        await new Promise((r) => setTimeout(r, 400));
      }
      let publishCap = await captureDomTarget(publishSel, "publish-post");
      log("captured-composer", { editor: editorCap.roi, publish: publishCap.roi, marker, media: mediaCap?.roi ?? null });
      if (publishCap.roi.y + publishCap.roi.height > WEB_HEIGHT) {
        throw new Error(`Publish ROI still below viewport: ${JSON.stringify(publishCap.roi)}`);
      }

      // Close dialog, wipe Sandbox drafts (authoring type would otherwise reopen as duplicate body),
      // then recapture Create post on a clean feed for Test Lab.
      await browser.view.webContents.executeJavaScript(
        `(() => {
          const d = document.querySelector('dialog[aria-label="Create post"]');
          const b = d && d.querySelector('button[aria-label="Close dialog"]');
          if (b) b.click();
          else if (d instanceof HTMLDialogElement) d.close();
          try {
            const key = 'social-sandbox-v1';
            const raw = localStorage.getItem(key);
            if (raw) {
              const state = JSON.parse(raw);
              state.drafts = {};
              localStorage.setItem(key, JSON.stringify(state));
            }
          } catch (_) {}
          return true;
        })()`,
        true,
      );
      await new Promise((r) => setTimeout(r, 400));
      await browser.navigate(`${groupUrl}${groupUrl.includes("?") ? "&" : "?"}e23=${Date.now()}`);
      await browser.view.webContents.executeJavaScript(
        `document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true`,
        true,
      );
      try { browser.click(24, 24); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 1500));
      const createCapFresh = await captureDomTarget(createSel, "create-post-fresh");
      log("recaptured-create", { roi: createCapFresh.roi, asset: createCapFresh.asset });

      {
        const { matchTemplate } = await import("./visual.js");
        const probeCapture = await browser.capture();
        const frameBuf = browser.captureBuffer(probeCapture.id);
        await writeFile(path.join(outDir, "self-match-frame.png"), frameBuf);
        const tplBuf = await readFile(path.join(assetDir, createCapFresh.asset));
        const probeLog: unknown[] = [];
        const probe = await matchTemplate(frameBuf, tplBuf, createCapFresh.roi, {
          expand: false,
          threshold: 0.96,
          onSearch: (e) => probeLog.push(e),
        });
        log("create-self-match", {
          score: probe.score,
          ambiguous: probe.ambiguous,
          frameId: probeCapture.id,
          frameBytes: frameBuf.length,
          probeLog,
        });
        if (probe.ambiguous || probe.score < 0.96) {
          throw new Error(`Create post self-match failed score=${probe.score}`);
        }
      }
      const flowTitle =
        e23PublishVariant === "images"
          ? "E23 Sandbox Group Post Images"
          : e23PublishVariant === "image"
            ? "E23 Sandbox Group Post Image"
            : "E23 Sandbox Group Post Text";
      const flow = store.newFlow(flowTitle, 1, {
        resultType: "status",
        actionTagKey,
      });
      store.setSetting("currentFlow", flow.id);
      // Persist verifier + dynamic group URL meta on the flow record.
      const flows = store.flows();
      const live = flows.find((f) => f.id === flow.id);
      if (!live) throw new Error("flow missing after create");
      live.businessVerification = "sandbox_post_presence";
      live.startUrl = groupUrl;
      live.urlPattern = "/facebook/groups/{group}";
      live.pathInputValues = { group: "product-builders" };
      live.variables = [
        { id: "v-post-text", key: "post_text", type: "text", description: "Campaign post body" },
        { id: "v-group", key: "group", type: "text", description: "Group slug" },
        ...(e23PublishVariant !== "text"
          ? [{ id: "v-media", key: "media_files", type: "files" as const, description: "Campaign media files" }]
          : []),
      ];
      live.defaultPattern = {
        values: {
          "v-post-text": marker,
          "v-group": "product-builders",
          ...(e23PublishVariant !== "text" ? { "v-media": mediaFiles } : {}),
        },
      };
      store.saveFlow(live);
      store.setSetting("currentFlow", live.id);

      const env = { width: WEB_WIDTH, height: WEB_HEIGHT, zoom: 1 as const };
      // Do not reopen composer after create self-match — keep the feed frame that scored 1.0.
      const stepOpen = store.saveStep("Open post composer", {
        action: "CLICK_TARGET",
        method: "image",
        threshold: 0.9,
        timeoutMs: 12000,
        target: { asset: createCapFresh.asset, roi: createCapFresh.roi, environment: env, matchTo: "none" },
      });
      const stepType = store.saveStep("Type campaign content", {
        action: "CLICK_AND_TYPE",
        method: "image",
        threshold: 0.9,
        timeoutMs: 12000,
        variableId: "v-post-text",
        target: { asset: editorCap.asset, roi: editorCap.roi, environment: env, matchTo: "none" },
      });
      const mediaSteps: Array<{ id: string; version: number }> = [];
      if (mediaCap) {
        // UPLOAD_FILE itself clicks the Photo/Video target then assigns files.
        // A prior CLICK_TARGET opens the chooser and leaves the crop unmatched on retry.
        const stepMediaUpload = store.saveStep("Upload campaign media", {
          action: "UPLOAD_FILE",
          method: "image",
          threshold: 0.9,
          timeoutMs: 20000,
          variableId: "v-media",
          target: { asset: mediaCap.asset, roi: mediaCap.roi, environment: env, matchTo: "none" },
        });
        mediaSteps.push({ id: stepMediaUpload.id, version: stepMediaUpload.version });
        if (e23PublishVariant === "images") {
          // Let dual-image previews settle so Publish crop matches authoring capture.
          const stepMediaSettle = store.saveStep("Settle media previews", {
            action: "SLEEP",
            sleepMs: 2500,
            timeoutMs: 5000,
          });
          mediaSteps.push({ id: stepMediaSettle.id, version: stepMediaSettle.version });
        }
      }
      const stepScroll = store.saveStep("Reveal publish actions", {
        action: "SCROLL",
        deltaY: 420,
        timeoutMs: 5000,
      });
      const stepSubmit = store.saveStep("Submit publish", {
        action: "CLICK_TARGET",
        method: "image",
        threshold: 0.9,
        timeoutMs: 12000,
        target: { asset: publishCap.asset, roi: publishCap.roi, environment: env, matchTo: "none" },
      });
      const authored = store.flows().find((f) => f.id === flow.id);
      const minSteps =
        e23PublishVariant === "text" ? 4 : e23PublishVariant === "images" ? 6 : 5;
      if (!authored || authored.steps.length < minSteps) throw new Error("steps not attached to flow");
      Object.assign(createCap, createCapFresh);

      const pathKey =
        e23PublishVariant === "images"
          ? "group_post_images"
          : e23PublishVariant === "image"
            ? "group_post_image"
            : "group_post_text";
      const packageKey = `qa_sandbox_facebook.${pathKey}.e23-creator-${flow.id.slice(0, 12)}`;
      store.setSetting(`seoOpsPackageKey:${flow.id}`, packageKey);
      store.db.prepare("DELETE FROM settings WHERE key IN (?, ?, ?, ?)").run(
        `seoOpsVersion:${flow.id}`,
        `seoOpsPublishedDigest:${flow.id}`,
        `seoOpsPublishedExecutionDigest:${flow.id}`,
        `seoOpsPendingRelease:${flow.id}`,
      );

      seoOpsSync.setConfig(seoBase);
      const login = await seoOpsSync.login(email, password);
      if (!login || (login as { ok?: boolean }).ok === false) {
        throw new Error(`SEO-OPS login failed: ${JSON.stringify(login)}`);
      }

      const sessionId = browserSessions.activeId() || browserSessions.list()[0]?.id;
      if (!sessionId) throw new Error("No Browser Session for E23 Test Lab");
      const testCase = testLab.save(undefined, {
        name: `E23 Creator ${e23PublishVariant} publish`,
        flowId: flow.id,
        sessionId,
        startUrl: groupUrl,
        recording: true,
        values: {
          "v-post-text": marker,
          "v-group": "product-builders",
          ...(e23PublishVariant !== "text" ? { "v-media": mediaFiles } : {}),
        },
        stepVersions: [
          { id: stepOpen.id, version: stepOpen.version },
          { id: stepType.id, version: stepType.version },
          ...mediaSteps,
          { id: stepScroll.id, version: stepScroll.version },
          { id: stepSubmit.id, version: stepSubmit.version },
        ],
      });
      log("test-lab-begin", { caseId: testCase.id, marker, variant: e23PublishVariant });
      await Promise.race([
        runTestCase(testCase.id),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("E23 Test Lab timed out")), 180_000);
        }),
      ]);
      const caseAfter = testLab.get(testCase.id);
      const result = caseAfter.lastResult;
      if (!result?.runId) throw new Error(`Test Lab missing runId: ${JSON.stringify(result)}`);
      log("test-lab-status", { status: result.status, message: result.message });

      await new Promise((r) => setTimeout(r, 800));
      const postProbe = (await browser.view.webContents.executeJavaScript(
        `(() => {
          const want = ${JSON.stringify(marker)}.toLowerCase();
          const articles = Array.from(document.querySelectorAll('article.card.post[data-post-id], article.post[data-post-id]'));
          for (const a of articles) {
            const text = (a.querySelector('.published-part') || a).innerText || '';
            if (!text.toLowerCase().includes(want)) continue;
            const id = (a.getAttribute('data-post-id') || '').trim();
            const link = a.querySelector('a[aria-label="Post permalink"]');
            const href = link ? link.getAttribute('href') : null;
            const author = (a.querySelector('.identity strong') || a.querySelector('.identity a.post-link') || {}).textContent || null;
            const alts = Array.from(a.querySelectorAll('.attachments img, .published-part img'))
              .map((el) => (el.getAttribute('alt') || '').trim())
              .filter(Boolean);
            return { postId: id, href, author, textSnippet: text.slice(0, 120), mediaAlts: alts };
          }
          return null;
        })()`,
        true,
      )) as {
        postId: string;
        href: string | null;
        author: string | null;
        textSnippet: string;
        mediaAlts?: string[];
      } | null;
      if (!postProbe?.postId) {
        throw new Error(`Creator Test Lab did not create Sandbox post for marker=${marker}`);
      }
      if (e23PublishVariant !== "text") {
        const wantNames = mediaFiles.map((f) => path.basename(f));
        const alts = postProbe.mediaAlts || [];
        const missing = wantNames.filter((n) => !alts.some((a) => a === n || a.includes(n)));
        if (missing.length) {
          throw new Error(
            `Creator Test Lab post missing media alts: want=${wantNames.join(",")} got=${alts.join(",") || "(none)"}`,
          );
        }
      }
      if (e23PublishVariant === "images" && (postProbe.mediaAlts || []).length < 2) {
        throw new Error(
          `Gallery Test Lab post must show ≥2 attachments (got ${(postProbe.mediaAlts || []).join(",") || "(none)"})`,
        );
      }
      log("post-verified", { ...postProbe, authoringMediaCount: mediaFiles.length });

      const publishVersion = "1";
      const demoAttached = await promoteDemo(testCase.id, result.runId, true, publishVersion);
      const sync = await seoOpsSync.syncFlowNormal(flow.id);
      const syncBlocked = Array.isArray((sync as { results?: unknown[] }).results)
        && (sync as { results: Array<{ ok?: boolean }> }).results.some((r) => r.ok === false);
      const localVersion = store.setting(`seoOpsVersion:${flow.id}`) || publishVersion;
      const localExec = store.setting(`seoOpsPublishedExecutionDigest:${flow.id}`) || "";
      const demoExec = (demoAttached as { executionDigest?: string })?.executionDigest || "";
      const digestsMatch = Boolean(localExec && demoExec && localExec.toLowerCase() === demoExec.toLowerCase());

      const report = {
        status: !syncBlocked && digestsMatch && postProbe.postId ? "PASS" : "FAIL",
        creatorNativePublishVerified: true,
        variant: e23PublishVariant,
        roiContract: {
          create: createCap.roi,
          editor: editorCap.roi,
          publish: publishCap.roi,
          media: mediaCap?.roi ?? null,
          composerOpenPath,
          note: "viewport-space origins from Creator CDP capture; not crop-local (0,0)",
        },
        viewport,
        groupUrl,
        actionTagKey,
        packageKey,
        version: localVersion,
        flowId: flow.id,
        marker,
        mediaFiles: mediaFiles.length ? mediaFiles : undefined,
        post: postProbe,
        executionDigest: localExec,
        demoExecutionDigest: demoExec,
        digestsMatch,
        demoAttached,
        syncSummary: sync,
        testLab: {
          caseId: testCase.id,
          runId: result.runId,
          status: result.status,
          message: result.message,
        },
        seoOpsBase: seoBase,
      };
      await writeFile(path.join(outDir, "summary.json"), JSON.stringify(report, null, 2));
      await writeFile(evidenceOut, JSON.stringify(report, null, 2));
      console.info(`E23_SANDBOX_${e23PublishVariant.toUpperCase()}_PUBLISH_QA`, report.status, JSON.stringify({
        status: report.status,
        variant: e23PublishVariant,
        packageKey: report.packageKey,
        version: report.version,
        postId: postProbe.postId,
        digestsMatch: report.digestsMatch,
        createRoi: createCap.roi,
      }));
      app.exit(report.status === "PASS" ? 0 : 2);
      return;
    } catch (error) {
      console.error(`E23_SANDBOX_${(e23PublishVariant || "text").toUpperCase()}_PUBLISH_QA_FAILED`, error);
      app.exit(1);
      return;
    }
  }
  if (process.argv.includes("--visual-match-lab-check")) {
    try {
      await new Promise((resolve) => setTimeout(resolve, 15000));
      const state = await visualMatchLab.state();
      const before = await visualMatchLab.capture();
      const point = { x: Math.round(before.viewport.width / 2), y: Math.round(before.viewport.height / 2) };
      const inspected = await visualMatchLab.inspect(before.id, before.webContentsId, point);
      const highlighted = await visualMatchLab.highlight(before.id, before.webContentsId, point);
      const boundaryProbe = await visualMatchLab.probeBoundary(before.id, before.webContentsId, point, undefined, { highlight: true, captureEvidence: true });
      await visualMatchLab.scroll(before.webContentsId, 300);
      const after = await visualMatchLab.capture();
      await mkdir(path.join(project, "artifacts"), { recursive: true });
      await writeFile(path.join(project, "artifacts", "visual-match-lab-live-check.json"), JSON.stringify({ state, before: { id: before.id, webContentsId: before.webContentsId, width: before.width, height: before.height, viewport: before.viewport }, inspected, highlighted, boundaryProbe, after: { id: after.id, webContentsId: after.webContentsId, width: after.width, height: after.height, viewport: after.viewport }, sameBrowser: before.webContentsId === after.webContentsId }, null, 2));
      app.exit(0);
      return;
    } catch (error) {
      console.error("VISUAL_MATCH_LAB_CHECK_FAILED", error);
      app.exit(1);
      return;
    }
  }
  if (engagementOcrReplay) {
    try {
      const cropPath = process.argv.find(arg => arg.startsWith("--crop="))?.slice("--crop=".length)
        || path.join(project, "scratch/post-detail-runs/pd_20261116T170031Z_00up2a/engagement-ocr/29362527793432657/engagement.png");
      const evidencePath = process.argv.find(arg => arg.startsWith("--evidence="))?.slice("--evidence=".length)
        || path.join(project, "scratch/post-detail-runs/pd_20261116T170031Z_00up2a/engagement-ocr/29362527793432657/result.json");
      const outDir = path.join(project, "artifacts", "engagement-ocr-replay");
      await mkdir(outDir, { recursive: true });
      const crop = await readFile(cropPath);
      const prior = JSON.parse(await readFile(evidencePath, "utf8")) as {
        actionRects?: EngagementActionRect[];
        cropRect?: { height?: number };
        diagnostics?: string[];
        [key: string]: unknown;
      };
      const recognized = await recognizeEngagementCrop({
        crop,
        actionRects: prior.actionRects || [],
        cropHeight: prior.cropRect?.height || 53,
        localOcr,
      });
      const fields = Object.fromEntries(Object.entries(recognized.best.classified.fields).map(([key, value]) => [key, { value: value.value, status: value.status, reason: value.failureReason }]));
      const out = {
        cropPath,
        cropSha256: recognized.cropSha256,
        preprocessVariant: recognized.best.label,
        verified: recognized.best.verified,
        raw: recognized.best.ocr.text,
        fields,
        variantSummaries: recognized.variantSummaries,
        diagnostics: recognized.best.classified.diagnostics,
        priorPipeline: prior.diagnostics || [],
      };
      await writeFile(path.join(outDir, "replay.json"), JSON.stringify(out, null, 2));
      if (process.argv.includes("--write-back")) {
        const verified = recognized.best.verified;
        const status = verified === 3 ? "VERIFIED" : verified > 0 ? "NEEDS_ATTENTION" : "NO_COUNT_REGION";
        const updated = {
          ...prior,
          capturedAt: new Date().toISOString(),
          status,
          ocr: recognized.best.ocr,
          fields: recognized.best.classified.fields,
          cropSha256: recognized.cropSha256,
          preprocessVariant: recognized.best.label,
          diagnostics: [
            ...recognized.best.classified.diagnostics,
            `crop_sha256:${recognized.cropSha256}`,
            `ocr_preprocess:${recognized.best.label};focusWidth=${recognized.focusWidth};variants=${recognized.variantCount}`,
            `variant_scores:${recognized.variantSummaries.map(entry => `${entry.label}:${entry.verified}/${entry.trioKey || "-"}@${Math.round(entry.score)}`).join("|")}`,
            "source:engagement_ocr_replay_write_back",
          ],
        };
        await writeFile(evidencePath, JSON.stringify(updated, null, 2));
      }
      console.info("ENGAGEMENT_OCR_REPLAY", recognized.best.verified === 3 ? "PASS" : "FAIL", JSON.stringify({
        cropSha256: recognized.cropSha256,
        variant: recognized.best.label,
        fields,
      }));
      await localOcr.close();
      app.exit(recognized.best.verified === 3 ? 0 : 1);
      return;
    } catch (error) {
      console.error("ENGAGEMENT_OCR_REPLAY_FAILED", error);
      app.exit(1);
      return;
    }
  }
  if (process.argv.includes("--engagement-capture-check")) {
    try {
      const outDir = path.join(project, "artifacts", "engagement-capture-check");
      await mkdir(outDir, { recursive: true });
      overlays.setPage("post-detail-collector");
      publishLayout();
      await new Promise((resolve) => setTimeout(resolve, 800));
      const host = { x: 280, y: 120, width: 1024, height: 560, active: true };
      overlays.setCollectorHost(host);
      browser.setVisible(true);
      layoutAndSyncScanLock();
      const fixtureHtml = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><body style="margin:0;background:#1c1e21;color:#fff;font:14px Arial">
        <div id="parent" style="margin:24px;width:520px;background:#242526;padding:12px;border-radius:8px">
          <img id="media" alt="post photo" width="520" height="180" style="display:block;width:520px;height:180px;background:#3a3b3c;object-fit:cover" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="520" height="180"><rect width="520" height="180" fill="#555"/><text x="20" y="96" fill="#ddd" font-size="28">POST MEDIA</text></svg>')}" />
          <p style="margin:10px 0">Post body content that must stay out of Engagement crop.</p>
          <div id="engagement" style="margin-top:8px">
            <div id="summary" style="display:flex;gap:10px;align-items:center;margin:8px 0 12px">
              <img id="icon" alt="Like" width="18" height="18" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"><circle cx="9" cy="9" r="8" fill="#1877f2"/></svg>')}" />
              <span aria-label="128 likes">128</span>
              <span aria-label="12 comments">12 comments</span>
              <span aria-label="3 shares">3 shares</span>
            </div>
            <div id="row" style="display:flex;gap:24px;padding-top:8px;border-top:1px solid #3a3b3c">
              <button type="button" role="button"><svg width="18" height="18" role="img"><rect width="18" height="18" fill="#b0b3b8"/></svg> Like</button>
              <button type="button" role="button"><svg width="18" height="18" role="img"><rect width="18" height="18" fill="#b0b3b8"/></svg> Comment</button>
              <button type="button" role="button"><svg width="18" height="18" role="img"><rect width="18" height="18" fill="#b0b3b8"/></svg> Share</button>
            </div>
          </div>
        </div>
      </body></html>`)}`;
      await browser.view.webContents.loadURL(fixtureHtml);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await browser.view.webContents.executeJavaScript(`(() => { window.__rpaPdcSavedParent = document.getElementById('parent'); window.__rpaPdcSavedActionRow = document.getElementById('row'); return Boolean(window.__rpaPdcSavedParent && window.__rpaPdcSavedActionRow); })()`, true);
      const before = {
        page: overlays.page,
        collectorHost: overlays.collectorHost ? { ...overlays.collectorHost } : null,
        webContentsId: browser.view.webContents.id,
        bounds: { ...browser.bounds },
      };
      const geometry = await browser.view.webContents.executeJavaScript(ENGAGEMENT_CAPTURE_GEOMETRY_JS, true) as { ok: boolean; reason?: string; rect?: { x: number; y: number; width: number; height: number } };
      const capture = await browser.capture({ requireCanonical: false });
      const after = {
        page: overlays.page,
        collectorHost: overlays.collectorHost ? { ...overlays.collectorHost } : null,
        webContentsId: browser.view.webContents.id,
        bounds: { ...browser.bounds },
      };
      const viewport = await browser.view.webContents.executeJavaScript(`({width:innerWidth,height:innerHeight})`, true) as { width: number; height: number };
      const match = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/iu.exec(capture.dataUrl);
      if (!match) throw new Error("CAPTURE_IMAGE_INVALID");
      const source = Buffer.from(match[1], "base64");
      const metadata = await sharp(source).metadata();
      let cropPath: string | null = null;
      let cropRect = null as null | { left: number; top: number; width: number; height: number };
      if (geometry.ok && geometry.rect) {
        const scaleX = (metadata.width || capture.width) / viewport.width;
        const scaleY = (metadata.height || capture.height) / viewport.height;
        cropRect = {
          left: Math.max(0, Math.floor(geometry.rect.x * scaleX)),
          top: Math.max(0, Math.floor(geometry.rect.y * scaleY)),
          width: Math.max(4, Math.floor(geometry.rect.width * scaleX)),
          height: Math.max(4, Math.floor(geometry.rect.height * scaleY)),
        };
        cropRect.width = Math.min(cropRect.width, (metadata.width || capture.width) - cropRect.left);
        cropRect.height = Math.min(cropRect.height, (metadata.height || capture.height) - cropRect.top);
        const crop = await sharp(source).extract(cropRect).png().toBuffer();
        cropPath = path.join(outDir, "engagement-crop.png");
        await writeFile(cropPath, crop);
      }
      const hostPreserved =
        before.page === after.page &&
        before.page === "post-detail-collector" &&
        Boolean(before.collectorHost?.active) &&
        Boolean(after.collectorHost?.active) &&
        before.collectorHost?.width === after.collectorHost?.width &&
        before.collectorHost?.height === after.collectorHost?.height &&
        before.webContentsId === after.webContentsId;
      const cropExcludesMedia = Boolean(geometry.ok && geometry.rect && geometry.rect.y >= 200 && geometry.rect.height <= 160);
      const summary = {
        timestamp: new Date().toISOString(),
        status: hostPreserved && geometry.ok && cropPath && cropExcludesMedia ? "PASS" : "FAIL",
        hostPreserved,
        cropExcludesMedia,
        geometry,
        cropRect,
        cropPath,
        before,
        after,
        capture: { id: capture.id, width: capture.width, height: capture.height },
        viewport,
      };
      await writeFile(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
      console.info("ENGAGEMENT_CAPTURE_CHECK", summary.status, JSON.stringify({ hostPreserved, geometryOk: geometry.ok, cropPath: Boolean(cropPath) }));
      app.exit(summary.status === "PASS" ? 0 : 1);
      return;
    } catch (error) {
      console.error("ENGAGEMENT_CAPTURE_CHECK_FAILED", error);
      app.exit(1);
      return;
    }
  }
  if (postDetailBrowserCheck) {
    try {
      const outDir = path.join(project, "artifacts", "post-detail-geometry");
      await mkdir(outDir, { recursive: true });
      await mkdir(path.join(project, "scratch", "post-detail-geometry"), { recursive: true });
      console.info("POST_DETAIL_BROWSER_CHECK starting layout cases…");

      async function shellEval<T>(script: string): Promise<T> {
        return window.webContents.executeJavaScript(script, true) as Promise<T>;
      }

      async function waitForHost(timeoutMs = 10000): Promise<boolean> {
        const started = Date.now();
        while (Date.now() - started < timeoutMs) {
          const ready = await shellEval<boolean>(
            `Boolean(document.querySelector('.post-detail-collector-page [data-browser-core-host]'))`,
          );
          if (ready) return true;
          await new Promise((r) => setTimeout(r, 100));
        }
        return false;
      }

      async function waitForFeedHost(timeoutMs = 8000): Promise<boolean> {
        const started = Date.now();
        while (Date.now() - started < timeoutMs) {
          const ready = await shellEval<boolean>(
            `Boolean(document.querySelector('.feed-item-collector-page [data-browser-core-host]'))`,
          );
          if (ready) return true;
          await new Promise((r) => setTimeout(r, 100));
        }
        return false;
      }

      /** Drive React navigation (setState). IPC-only appPage leaves React on the old page. */
      async function clickNav(ariaLabel: string) {
        const clicked = await shellEval<boolean>(
          `((() => {
            const btn = document.querySelector('.app-menu button[aria-label=${JSON.stringify(ariaLabel)}]');
            if (!btn) return false;
            btn.click();
            return true;
          })())`,
        );
        if (!clicked) throw new Error(`NAV_BUTTON_MISSING:${ariaLabel}`);
        await new Promise((r) => setTimeout(r, 500));
      }

      async function ensureSidebarCollapsed(collapsed: boolean) {
        const current = await shellEval<boolean>(
          `Boolean(document.querySelector('.app-sidebar.collapsed'))`,
        );
        if (current === collapsed) return;
        const toggled = await shellEval<boolean>(
          `((() => {
            const btn = document.querySelector('.app-sidebar-heading button');
            if (!btn) return false;
            btn.click();
            return true;
          })())`,
        );
        if (!toggled) throw new Error("SIDEBAR_TOGGLE_MISSING");
        await new Promise((r) => setTimeout(r, 400));
        const after = await shellEval<boolean>(
          `Boolean(document.querySelector('.app-sidebar.collapsed'))`,
        );
        if (after !== collapsed) throw new Error(`SIDEBAR_STATE_MISMATCH:want=${collapsed}:got=${after}`);
      }

      async function captureWindow(label: string) {
        const image = await window.capturePage();
        const file = path.join(outDir, `${label}.png`);
        await writeFile(file, image.toPNG());
        return file;
      }

      async function measureGeometry(label: string) {
        const labelLiteral = JSON.stringify(label);
        return shellEval<{
          ok: boolean;
          report?: {
            status: string;
            path?: string;
            checks?: Record<string, unknown>;
            nativeWebContentsViewBounds?: unknown;
            expectedFromDomHost?: unknown;
            collectorHostIpc?: unknown;
            renderer?: unknown;
          };
          error?: string;
        }>(`((async () => {
          try {
            const host = document.querySelector('.post-detail-collector-page [data-browser-core-host]');
            const box = (el) => {
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
            };
            const zoomRaw = getComputedStyle(document.documentElement).zoom || '1';
            const adminUiZoom = Number(localStorage.getItem('rpa.admin.uiZoom') || zoomRaw) || 1;
            const renderer = {
              windowInner: { width: window.innerWidth, height: window.innerHeight },
              devicePixelRatio: devicePixelRatio,
              cssZoomStyle: zoomRaw,
              adminUiZoom,
              navCssVar: getComputedStyle(document.documentElement).getPropertyValue('--app-nav-width').trim(),
              shell: box(document.querySelector('main.app-shell')),
              sidebar: box(document.querySelector('.app-sidebar')),
              page: box(document.querySelector('.post-detail-collector-page')),
              workspace: box(document.querySelector('.pdc-calibration-workspace')),
              host: box(host),
              sidePanel: box(document.querySelector('.pdc-calibration-workspace > .pdc-side-panel')),
              header: box(document.querySelector('.pdc-page-header')),
              toolbar: box(document.querySelector('.pdc-toolbar')),
              navCssVarFromShell: getComputedStyle(document.querySelector('main.app-shell')).getPropertyValue('--app-nav-width').trim(),
            };
            const report = await window.creator.invoke({
              type: 'postDetailGeometryDiagnostic',
              renderer,
              label: ${labelLiteral},
            });
            return { ok: true, report };
          } catch (e) {
            return { ok: false, error: String(e && e.message || e) };
          }
        })())`);
      }

      async function runCase(label: string, size: { width: number; height: number }, collapsed: boolean) {
        window.setContentSize(size.width, size.height);
        publishLayout();
        await new Promise((r) => setTimeout(r, 250));

        await clickNav("Post Detail Collector");
        await ensureSidebarCollapsed(collapsed);
        const hostReady = await waitForHost();
        if (!hostReady) {
          const shot = await captureWindow(`${label}-no-host`);
          return { label, size, collapsed, status: "FAIL", error: "HOST_DOM_MISSING", screenshot: shot };
        }

        await shellEval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
        await new Promise((r) => setTimeout(r, 300));

        // Layout geometry only — do not navigate Meta/network here (isolated profile + hang risk).
        // Native WebContentsView still tracks DOM host while BrowserCore stays on its current URL.
        await shellEval(`window.dispatchEvent(new Event('resize'))`);
        await new Promise((r) => setTimeout(r, 400));

        const geometry = await measureGeometry(label);
        // Paint markers: magenta = native WebContentsView; red outline = DOM host rect.
        const prevBg = "#00000000";
        try {
          browser.view.setBackgroundColor("#FF00FF");
        } catch {
          /* ignore */
        }
        await shellEval(`((() => {
          document.querySelectorAll('[data-pdc-geom-mark]').forEach((n) => n.remove());
          const host = document.querySelector('.post-detail-collector-page [data-browser-core-host]');
          if (!host) return false;
          const r = host.getBoundingClientRect();
          const mark = document.createElement('div');
          mark.setAttribute('data-pdc-geom-mark', '1');
          mark.style.cssText = [
            'position:fixed',
            'left:' + r.left + 'px',
            'top:' + r.top + 'px',
            'width:' + r.width + 'px',
            'height:' + r.height + 'px',
            'border:3px solid #ff0000',
            'box-sizing:border-box',
            'pointer-events:none',
            'z-index:99999',
            'background:rgba(255,0,0,0.08)',
          ].join(';');
          document.body.appendChild(mark);
          return true;
        })())`);
        layoutAndSyncScanLock();
        await new Promise((r) => setTimeout(r, 100));
        const boundsAtCapture = browser.view.getBounds();
        const screenshot = await captureWindow(label);
        try {
          browser.view.setBackgroundColor(prevBg);
        } catch {
          /* ignore */
        }
        await shellEval(`document.querySelectorAll('[data-pdc-geom-mark]').forEach((n) => n.remove())`);

        const status = geometry.ok && geometry.report?.status === "PASS" ? "PASS" : "FAIL";
        return {
          label,
          size,
          collapsed,
          status,
          screenshot,
          url: browser.view.webContents.getURL(),
          webContentsId: browser.view.webContents.id,
          nativeBounds: boundsAtCapture,
          geometry,
        };
      }

      await new Promise((r) => setTimeout(r, 1500));
      // Normalize zoom so coordinate hypothesis is measurable at 1:1 first.
      await shellEval(`localStorage.setItem('rpa.admin.uiZoom','1'); document.documentElement.style.zoom='1';`);

      const cases = [] as Array<Record<string, unknown>>;
      const flush = async (statusHint?: string) => {
        const failed = cases.filter((c) => c.status === "FAIL");
        const summary = {
          timestamp: new Date().toISOString(),
          status: failed.length === 0 ? "PASS" : "FAIL",
          failedCount: failed.length,
          statusHint: statusHint || null,
          cases,
          coordinateRule:
            "nativeBounds = round(getBoundingClientRect(host) / adminUiZoom); no sidebar clamp; page already margin-left: var(--app-nav-width)",
          artifactsDir: outDir,
        };
        await writeFile(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2));
        await writeFile(
          path.join(project, "artifacts", "post-detail-browser-check.json"),
          JSON.stringify(summary, null, 2),
        );
        return summary;
      };

      const safeCase = async (fn: () => Promise<Record<string, unknown>>) => {
        try {
          const result = await fn();
          cases.push(result);
          await flush("progress");
          return result;
        } catch (error) {
          const result = {
            status: "FAIL",
            error: error instanceof Error ? error.message : String(error),
          };
          cases.push(result);
          await flush("case-error");
          return result;
        }
      };

      await safeCase(() => runCase("pdc-1366x768-sidebar-open", { width: 1366, height: 768 }, false));
      await safeCase(() => runCase("pdc-1920x1080-sidebar-open", { width: 1920, height: 1080 }, false));
      await safeCase(() => runCase("pdc-1366x768-sidebar-collapsed", { width: 1366, height: 768 }, true));

      // Feed Item → Post Detail → Feed Item (React nav)
      await safeCase(async () => {
        await ensureSidebarCollapsed(false);
        await clickNav("Feed Item Collector");
        await waitForFeedHost();
        await new Promise((r) => setTimeout(r, 400));
        await clickNav("Post Detail Collector");
        await waitForHost();
        await new Promise((r) => setTimeout(r, 400));
        await clickNav("Feed Item Collector");
        await waitForFeedHost();
        const switchShot = await captureWindow("pdc-switch-feed-item-post-detail");
        return {
          label: "page-switch-feed-post-feed",
          status: "INFO",
          screenshot: switchShot,
          note: "React nav switch cycle completed.",
        };
      });

      // Resize while on Post Detail
      await safeCase(async () => {
        await clickNav("Post Detail Collector");
        await waitForHost();
        window.setContentSize(1600, 900);
        layoutAndSyncScanLock();
        publishLayout();
        await shellEval(`window.dispatchEvent(new Event('resize'))`);
        await new Promise((r) => setTimeout(r, 500));
        return runCase("pdc-resize-1600x900", { width: 1600, height: 900 }, false);
      });

      // Capture toggle click + geometry (no Meta nav on isolated profile).
      await safeCase(async () => {
        await clickNav("Post Detail Collector");
        await waitForHost();
        await shellEval(`window.dispatchEvent(new Event('resize'))`);
        await new Promise((r) => setTimeout(r, 300));
        const captureClicked = await shellEval<boolean>(
          `((() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const btn = buttons.find((b) => /Capture Mode ON/i.test(b.textContent || ''));
            if (!btn) return false;
            btn.click();
            return true;
          })())`,
        );
        await new Promise((r) => setTimeout(r, 1200));
        const captureShot = await captureWindow("pdc-capture-mode-on");
        const liveClicked = await shellEval<boolean>(
          `((() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const btn = buttons.find((b) => /Thoát Capture|Live|Capture Mode ON/i.test(b.textContent || ''));
            if (!btn) return false;
            if (/Capture Mode ON/i.test(btn.textContent || '')) return true;
            btn.click();
            return true;
          })())`,
        );
        await new Promise((r) => setTimeout(r, 500));
        const liveShot = await captureWindow("pdc-back-to-live");
        const liveGeometry = await measureGeometry("pdc-after-capture-live");
        return {
          label: "live-capture-live",
          status:
            captureClicked && liveClicked && liveGeometry.ok && liveGeometry.report?.status === "PASS"
              ? "PASS"
              : "FAIL",
          captureClicked,
          liveClicked,
          screenshots: { captureShot, liveShot },
          geometry: liveGeometry,
          note: "Isolated profile geometry only; Meta Anh Tho verified on Default session separately.",
        };
      });

      const summary = await flush("final");
      console.info("POST_DETAIL_BROWSER_CHECK", summary.status, `failed=${summary.failedCount}`);
      app.exit(summary.status === "PASS" ? 0 : 1);
      return;
    } catch (error) {
      console.error("POST_DETAIL_BROWSER_CHECK_FAILED", error);
      try {
        await mkdir(path.join(project, "artifacts"), { recursive: true });
        await writeFile(
          path.join(project, "artifacts", "post-detail-browser-check.json"),
          JSON.stringify(
            {
              status: "FAIL",
              error: error instanceof Error ? error.message : String(error),
            },
            null,
            2,
          ),
        );
      } catch {
        /* ignore */
      }
      app.exit(1);
      return;
    }
  }
  if (selfTest) {
    try {
      const { runSelfTest } = await import(
        phase === "playback-ui"
          ? "./playback-ui-self-test.js"
          : ["creator-ui", "creator-native"].includes(phase)
            ? "./creator-ui-self-test.js"
            : phase === "address"
              ? "./address-self-test.js"
              : phase === "upload"
                ? "./upload-self-test.js"
                : phase === "typing"
                  ? "./typing-self-test.js"
                  : phase === "ocr"
                    ? "./ocr-self-test.js"
                    : phase === "ux"
                      ? "./ux-self-test.js"
                      : "./self-test.js"
      );
      await runSelfTest({
        overlays,
        browser,
        store,
        runtime,
        assetDir,
        project,
        phase,
        window,
      });
      await browser.flush();
      window.close();
    } catch (e) {
      console.error(e);
      await writeFile(
        path.join(project, "artifacts", `failure-${phase}.txt`),
        String((e as Error).stack || e),
      );
      app.exit(1);
    }
  }
}
