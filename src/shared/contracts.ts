import type { WriteIdentity } from "./write-identity.js";
import type { V3Request } from "./admin-v3.js";
import type { NetworkSettings, NetworkRunSettings } from "./network-mode.js";
import type {
  EndVisualCandidate,
  BeginLayoutCandidate,
  BeginBlockCandidate,
  NormalizedRegionGeometry,
} from "./collectors/types.js";
import type { BoundaryDebugReport } from "./boundary-probe.js";
import type { UserPermalinkRule } from "./permalink-rules.js";
import type { VisualMatchSaveFrameAttemptInput } from "./visual-match-lab-storage.js";
import type {
  PostDetailSaveAutoScanInput,
  PostDetailExtractAboveInput,
  PostDetailParentProbeInput,
  PostDetailParentConfirmation,
  PostDetailParentConfig,
  PostDetailSaveRunInput,
} from "./post-detail-collector/types.js";
export type { ScriptReleaseManifest } from "./script-release.js";
export type Rect = { x: number; y: number; width: number; height: number };
export type MainPage = "scenarios" | "browser-sessions" | "test-lab" | "visual-match-lab" | "settings" | "variations" | "widget-registry" | "workflows" | "builds-releases" | "collectors" | "collector-test-lab" | "feed-item-collector" | "post-detail-collector" | "collector-script-workspace";
export type AppPage = MainPage | "creator" | "test-case" | "studio-run";
export type VariableValues = Record<string, string | string[] | number>;
export type CaseRunStatus = "RUNNING" | "PASS" | "BLOCKED" | "SKIPPED" | "ERROR" | "ACTION_SENT";
export type CaseStepResult = {
  stepId: string; name: string; version: number;
  status: CaseRunStatus | "PENDING"; message: string;
  runtimeStatus?: Result["status"];
  error?: ExecutionError;
};
export type ExecutionError = {
  code: "UPLOAD_FILES_INVALID" | "VARIABLE_INVALID" | "STEP_BLOCKED";
  category: "Dữ liệu upload" | "Variable" | "Runtime";
  stepId: string;
  version: number;
  variableId?: string;
  variableKey?: string;
  field?: string;
  message: string;
  suggestedAction: string;
  details?: string[];
};
export type CaseResult = {
  status: CaseRunStatus | "FAILED"; // FAILED remains readable for saved V1 results.
  startedAt: string; finishedAt: string; message: string;
  stepId?: string; stepName?: string; version?: number;
  runId?: string; caseId?: string; caseName?: string;
  flowId?: string; scenarioName?: string; sessionId?: string; sessionName?: string; startUrl?: string;
  steps?: CaseStepResult[];
  screenshotPath?: string; screenshotAt?: string; screenshotError?: string;
  evidenceError?: string;
  recordingPath?: string; recordingError?: string;
  collection?: Extract<Awaited<ReturnType<typeof import("../main/known-post-collector.js").collectKnownPost>>, { kind: "collected" }>["data"];
  collectionExecutionDigest?: string;
  error?: ExecutionError;
};
export type StepVersionRef = { id: string; version: number };
export type TestCaseConfig = { recording?: boolean; name: string; flowId: string; sessionId: string; startUrl: string; values: VariableValues;
  /** Immutable Scenario pins captured when the Case is created or explicitly moved to another Scenario. */
  stepVersions?: StepVersionRef[] };
export type TestCase = TestCaseConfig & { id: string; groupId?: string; lastResult?: CaseResult; isDefaultAcceptance?: boolean };
export type TestLabState = {
  groups: { id: string; name: string; collapsed: boolean }[];
  cases: TestCase[]; ungroupedCollapsed: boolean;
};
export type ScenarioOrganization = {
  groups: { id: string; name: string; collapsed: boolean }[];
  membership: Record<string, string>;
  ungroupedCollapsed: boolean;
};
export type WorkspaceTab = {
  id: string;
  kind: "creator" | "test-case" | "studio";
  studioId?: string; studioPage?: MainPage;
  caseId?: string;
  flowId: string;
  sessionId?: string;
  url?: string;
};
export type BrowserSession = {
  id: string; name: string; partition: string; isDefault: boolean;
  lastUrl?: string; domains: string[]; createdAt: string; updatedAt: string;
};
export type BrowserSessionsState = {
  browserSessions: BrowserSession[]; activeBrowserSessionId: string; sessionError?: string;
};
export type Action =
  | "CLICK_TARGET"
  | "CLICK_AND_TYPE"
  | "UPLOAD_FILE"
  | "QUICK_TAG"
  | "TYPE_ONLY"
  | "WAIT_VERIFY"
  | "SCROLL"
  | "SLEEP";
export type OcrSegment = {
  id: string;
  text: string;
  bbox: Rect;
  confidence: number;
  kind?: "line" | "word" | "block";
};
export type OcrResult = {
  text: string;
  confidence: number;
  segments: OcrSegment[];
  language: "vie+eng";
  cropOffset?: { x: number; y: number };
  containerCrop?: Rect;
};
export type VisualEnvironment = { width: number; height: number; zoom: number };
export type VisualTarget = {
  /** current is a read-compatible legacy spelling of none. */
  matchTo?: "none" | "current" | "top" | "middle" | "bottom";
  environment?: VisualEnvironment;
  asset: string;
  roi: Rect;
  ocr?: Omit<OcrSegment, "id"> & { confirmed: true; language: "vie+eng" };
  /**
   * Offset from confirmed OCR bbox center (target-asset pixels) applied when
   * AUTO selects the OCR path. Use to click a textbox under a label without
   * hardcoding page coordinates. Cleared when OCR is cleared.
   */
  clickOffset?: { x: number; y: number };
};
export type Payload = {
  action: Action;
  writeIdentity?: WriteIdentity;
  variableId?: string;
  /** Number of complete, equally sized visible rows in the cropped ROI. */
  quickTagRows?: number;
  /** Runtime only: resolved from an Integer variable's Default Pattern. */
  quickTagCount?: number;
  /** Retained for legacy versions. Runtime replaces this with the run's Network Mode Sleep Delay. */
  sleepMs?: number;
  /** Legacy input, migrated by Store. */
  text?: string;
  inputMethod?: "keyboard" | "clipboard";
  files?: string[];
  target?: VisualTarget;
  targetSource?: "recovery_runtime";
  method?: "auto" | "image" | "ocr";
  deltaY?: number;
  timeoutMs?: number;
  threshold?: number;
};
export type Step = {
  id: string;
  version: number;
  name: string;
  payload: Payload;
  createdAt: string;
};
export type Override = {
  id: string;
  stepId: string;
  baseVersion: number;
  name: string;
  segment: Payload[];
};
export type Variable = {
  id: string;
  key: string;
  type: "text" | "file" | "files" | "integer" | "number";
  description?: string;
};
export type StepGroup = {
  id: string;
  name: string;
  slug: string;
  collapsed: boolean;
  stepIds: string[];
  /** Empty groups have no Step reference to anchor their position in the list. */
  emptyPosition?: number;
};
export type PathInput = {
  key: string;
  type: string;
  required: boolean;
};

export type ActionTag = {
  id: number;
  tag_key: string;
  site_key?: string;
  path_key?: string;
  /** Null/omitted for two-part tags such as mayhopphat.login. */
  action_key?: string | null;
  platform: string;
  target: string;
  /** Empty string allowed for two-part tags that have no third segment. */
  action: string;
  name: string;
  description?: string;
  linked_scripts_count?: number;
  base_url?: string;
  url_pattern?: string;
  path_inputs?: PathInput[];
};

export type ScriptRequest = {
  id: number;
  request_id: string;
  action_tag_id?: number;
  action_tag_key: string;
  site_key?: string;
  site_base_url?: string;
  path_key?: string;
  url_pattern?: string;
  path_inputs?: PathInput[];
  action_key?: string;
  request_type: "create" | "fix";
  status: "pending" | "developing" | "published" | "needs_fix";
  script_id?: string;
  script_version?: string;
  error_reason?: string;
  metadata?: Record<string, unknown>;
  created_at?: string;
};

export type Flow = {
  variables?: Variable[];
  defaultPattern?: { values: Record<string, string | string[] | number> };
  placeholders?: Record<string, string | string[] | number>;
  groups?: StepGroup[];
  id: string;
  name: string;
  zoom: number;
  steps: { id: string; version: number }[];
  actionTagId?: number;
  actionTagKey?: string;
  scriptRequestId?: string;
  resultType?: "status" | "collection";
  collectionType?: string;
  /**
   * Optional Script Registry business verifier.
   * Canonical: wordpress_draft | status_execution | sandbox_post_presence.
   */
  businessVerification?: "wordpress_draft" | "status_execution" | "sandbox_post_presence";
  pathInputs?: PathInput[];
  urlPattern?: string;
  /** Values for path URL placeholders such as {group_id}. */
  pathInputValues?: Record<string, string>;
  /** Last resolved Site+Path URL preview persisted with the Script. */
  startUrl?: string;
  disabled?: boolean;
  supersededByFlowId?: string;
  predecessorFlowId?: string;
};
export type Capture = {
  id: string;
  dataUrl: string;
  width: number;
  height: number;
  zoom: number;
  url: string;
  timestamp: string;
  backend: "cdp-surface";
  bounds?: Rect;
};
export type ExecutionStart = {
  stepId: string;
  version: number;
  overrideId?: string;
  matchTo: "none" | "current" | "top" | "middle" | "bottom";
  pipeline: "auto-roi" | "ocr-viewport" | "quick-tag-position" | "sleep";
  sleepMs?: number;
};
export type ExecutionDetails = ExecutionStart & {
  network?: NetworkRunSettings;
  runId: string;
  testRunId?: string;
  batchRunId?: string;
  ocrPasses: number;
  scrolls: number;
  stopReason: string;
};
export type Result = {
  networkHint?: string;
  execution?: ExecutionDetails;
  id: string;
  ok: boolean;
  status: "ACTION_SENT" | "VERIFIED" | "BLOCKED" | "FAILED" | "REJECTED";
  review?: { verdict: "correct" | "incorrect"; at: string; by: "user" };
  flowId?: string;
  overrideId?: string;
  targetAsset?: string;
  clickSent?: boolean;
  resolution?: ResolutionTrace;
  upload?: UploadInfo;
  evidenceWarning?: string;
  error?: ExecutionError;
  input?: {
    method: "keyboard" | "clipboard";
    focus: {
      browser: boolean;
      editor: boolean;
      route: string;
      caret: "unknown";
    };
    clipboard?: "restored" | "changed" | "restore_failed";
    warning?: string;
  };
  action: Action;
  message: string;
  before?: Capture;
  after?: Capture;
  match?: {
    score: number;
    x: number;
    y: number;
    method?: "image" | "ocr";
    text?: string;
    confidence?: number;
  };
  source: "base" | "override";
  stepId: string;
  version: number;
};
export type UploadInfo = {
  transport: "cdp-file-chooser";
  fileCount: number;
  assignedCount: number;
  phase: "waiting_chooser" | "assigning_files" | "files_selected";
  chooserMode?: "selectSingle" | "selectMultiple";
  preview: "unverified" | "confirmed_by_user";
  cleanupWarning?: string;
};
export type UploadFileCheck = {
  path: string;
  name: string;
  status: "VALID" | "INVALID" | "UNRESOLVED";
  reason?: string;
};
export type UploadFileValidation = {
  status: "VALID" | "INVALID" | "UNRESOLVED";
  validCount: number;
  invalidCount: number;
  files: UploadFileCheck[];
};
export type ResolutionTrace = {
  ocrOutcome?: "NOT_FOUND" | "OCR_LOW_CONFIDENCE" | "CONTEXT_REJECTED";
  context?: { x: number; y: number; confirmed: boolean; reason: string; imageScore?: number; anchor?: string }[];
  mode: "auto";
  legacyMethod?: "image" | "ocr";
  selectedMethod?: "image" | "ocr";
  fallbackReason?: string;
  blockedReason?: string;
  attempts: {
    method: "image" | "ocr";
    outcome:
      "matched" | "not_confident" | "ambiguous" | "failed" | "unavailable";
    reason?: string;
    score?: number;
    confidence?: number;
    x?: number;
    y?: number;
  }[];
};
/** Non-executable Step/version with a broken Variable binding (payload preserved). */
export type InvalidStepRef = {
  flowId: string;
  stepId: string;
  version: number;
  reason:
    | "missing_variable"
    | "legacy_incomplete"
    | "inline_conflict"
    | "override_invalid"
    | "invalid_payload";
  variableId?: string;
  detail: string;
};
/** In-memory only: Run Again preparation before explicit Play All (Test Lab runner). */
export type TestCaseRerunPrep = {
  caseId: string;
  caseName: string;
  flowId: string;
  sessionId: string;
  previousRunId?: string;
};
export type State = {
  runningStudio?: boolean;
  testLab?: TestLabState;
  runningTestCaseId?: string;
  /** Set by prepareTestCaseRerun; cleared on Play All (runTestCase) or cancel. Not persisted. */
  testCaseRerunPrep?: TestCaseRerunPrep;
  scenarioOrganization?: ScenarioOrganization;
  scenarioDemos?: Record<string, { caseId: string; runId: string; selectedAt?: string; status: "ready" | "outdated" }>;
  browserSessions?: BrowserSession[];
  activeBrowserSessionId?: string;
  sessionError?: string;
  appPage?: AppPage;
  sidebarCollapsed?: boolean;
  networkSettings?: NetworkSettings;
  qaBridgeExpiresAt?: number | null;
  flow: Flow | null;
  flows: Flow[];
  steps: Step[];
  overrides: Override[];
  invalidSteps?: InvalidStepRef[];
  url: string;
  zoom: number;
  browserBounds: Rect;
  focused: boolean;
  visible: boolean;
  dataPath: string;
  actionTags?: ActionTag[];
  scriptRequests?: ScriptRequest[];
  activeScriptsByTag?: Record<string, string>;
};
export type SavedRunSummaryItem = {
  runId: string;
  timestamp: string;
  platform: string;
  totalFrames: number;
  actionRowsDetected: number;
  boundaryFoundCount: number;
  boundaryAmbiguousCount: number;
  boundaryNotFoundCount: number;
  jumpedZeroToTwoPlusCount: number;
  noActionRowCount: number;
  source: "structured" | "legacy";
};

export type Command =
  | { type: "studio"; request: V3Request }
  | { type: "recordingEvent"; token: string; event: "ready" | "chunk" | "done" | "error"; data?: string }
  | { type: "testCaseVideo"; caseId: string; runId: string }
  | { type: "testCaseScreenshot"; caseId: string; runId: string }
  | { type: "testCaseThumbnail"; caseId: string; runId: string }
  | { type: "scenarioDemoMedia"; flowId: string; media: "thumbnail" | "video" }
  | {
      type: "attachScriptVideoDemo";
      caseId: string;
      runId: string;
      scriptVersion?: string;
      reviewed: boolean;
      /** When true (default), run targeted Script Sync after Demo save. */
      syncAfter?: boolean;
    }
  | {
      type: "exportScriptRelease";
      flowId: string;
      version: string;
      packageKey?: string;
      includeVideoDemo?: boolean;
    }
  | { type: "exportFullBackup" }
  | { type: "importFullBackup"; token?: string; confirmed?: boolean }
  | { type: "seoOpsGetSession" }
  | { type: "seoOpsSetEndpoint"; baseUrl: string }
  | { type: "seoOpsLogin"; email: string; password: string }
  | { type: "seoOpsLogout" }
  | { type: "seoOpsSyncStatus" }
  | { type: "seoOpsSyncAll" }
  | { type: "seoOpsSyncFlow"; flowId: string }
  | { type: "seoOpsSyncNewVersion"; flowId: string }
  | {
      type: "reassignScriptActionTag";
      flowId: string;
      destinationTagKey: string;
      destinationTagId?: number;
      allowDestinationSiblings?: boolean;
    }
  | { type: "setActiveScript"; tagKey: string; flowId: string }
  | { type: "seoOpsBackupInfo" }
  | { type: "seoOpsRestore"; confirmed: boolean }
  | { type: "deleteScenario"; id: string; confirmed: boolean }
  | { type: "testGroup"; operation: "create" | "update" | "delete"; id?: string; name?: string; collapsed?: boolean; confirmed?: boolean }
  | { type: "collapseUngroupedCases"; collapsed: boolean }
  | { type: "saveTestCase"; id?: string; config: TestCaseConfig }
  | { type: "ensureScenarioTestCase"; flowId: string; defaultAcceptance?: boolean }
  | { type: "deleteTestCase"; id: string; confirmed: boolean }
  | { type: "moveTestCase"; id: string; groupId?: string }
  | { type: "runTestCase"; id: string }
  | { type: "prepareTestCaseRerun"; id: string }
  | { type: "cancelTestCaseRerunPrep" }
  | { type: "createScenarioGroup"; name: string }
  | { type: "updateScenarioGroup"; id: string; name?: string; collapsed?: boolean }
  | { type: "deleteScenarioGroup"; id: string; confirmed: boolean }
  | { type: "moveScenarioToGroup"; flowId: string; groupId?: string }
  | { type: "collapseUngroupedScenarios"; collapsed: boolean }
  | { type: "activateWorkspace"; flowId: string; sessionId?: string; url?: string; editorExpanded: boolean }
  | { type: "createBrowserSession"; name: string }
  | { type: "renameBrowserSession"; id: string; name: string }
  | { type: "deleteBrowserSession"; id: string; confirmed: boolean }
  | { type: "removeSessionDomain"; id: string; domain: string }
  | { type: "switchBrowserSession"; id: string }
  | { type: "appPage"; page: AppPage }
  | { type: "appSidebar"; collapsed: boolean }
  | { type: "setNetworkSettings"; settings: NetworkSettings }
  | { type: "setQaBridgeEnabled"; enabled: boolean }
  | { type: "confirmWindowClose" }
  | { type: "state" }
  | { type: "workspaceScroll"; left: number; top: number }
  | { type: "closeUiOverlay"; name: string }
  | { type: "organize"; groups: StepGroup[]; stepIds: string[] }
  | {
      type: "variables";
      variables: Variable[];
      values: Record<string, string | string[] | number>;
      placeholders?: Record<string, string | string[] | number>;
    }
  | { type: "pointerReport" }
  | { type: "panel"; panel: "editor" | "debug"; expanded: boolean }
  | { type: "focusFlow" }
  | { type: "copyUrl" }
  | { type: "navigate"; url: string }
  | { type: "fixture" }
  | { type: "toggleFullscreen" }
  | { type: "environment"; zoom: number }
  | { type: "newFlow"; name: string; actionTagKey?: string; actionTagId?: number }
  | {
      type: "updateFlowMetadata";
      actionTagKey?: string;
      actionTagId?: number;
      resultType?: "status" | "collection";
      collectionType?: string;
      pathInputValues?: Record<string, string>;
      startUrl?: string;
    }
  | { type: "listRecoveryHandlerRequests" }
  | { type: "claimRecoveryHandlerRequest"; requestUuid: string }
  | { type: "openRecoveryHandlerDraft"; requestUuid: string }
  | { type: "createScriptFromRequest"; requestId: string }
  | { type: "seoOpsSyncActionTags" }
  | { type: "seoOpsGetActionTags" }
  /** Tag-only refresh from SEO-OPS (no script package / active-script sync). */
  | { type: "seoOpsRefreshActionTags"; force?: boolean }
  | { type: "seoOpsGetScriptRequests" }
  | { type: "openFlow"; id: string }
  | { type: "targetImage"; asset: string }
  | { type: "ocrTarget"; asset: string; crop?: Rect }
  | { type: "capture" }
  | { type: "pickUploadFiles" }
  | { type: "validateUploadFiles"; files?: unknown; unresolved?: boolean }
  | { type: "crop"; captureId: string; roi: Rect }
  | { type: "saveStep"; id?: string; name: string; payload: Payload }
  | {
      type: "deleteFlowStep";
      stepId: string;
      confirmed: boolean;
      /** When true, unpin the Step from referencing Test Cases before removing from Flow. */
      detachFromTestCases?: boolean;
    }
  | {
      type: "deleteFlowGroup";
      groupId: string;
      confirmed: boolean;
      /** remove = also drop children from Flow; retain = children become standalone. */
      children: "remove" | "retain";
    }
  | { type: "selectVersion"; id: string; version: number }
  | { type: "scriptHealthScan" }
  | {
      type: "saveOverride";
      stepId: string;
      version: number;
      name: string;
      segment: Payload[];
    }
  | { type: "test"; stepId: string; version: number; overrideId?: string; batchRunId?: string }
  | { type: "playAllSkipped"; stepId: string; version: number; batchRunId: string }
  | { type: "playAllTransition"; batchRunId: string; previousStepId: string; previousVersion: number; nextStepId: string; nextVersion: number }
  | { type: "startPlayAllLog" }
  | { type: "endPlayAllLog"; runId: string; failed?: boolean }
  // startPlayAllLog returns PlayAllBeginResult (shared/play-all-preflight.ts)
  | { type: "testPair"; firstId: string; secondId: string; delayMs: number }
  | {
      type: "reviewTest";
      runId: string;
      verdict: "correct" | "incorrect";
      previewConfirmed?: boolean;
    }
  | { type: "armTest"; stepId: string; version: number; overrideId?: string }
  | { type: "disarmTest" }
  /** Hide/show BrowserCore. `cropOverlay: true` marks an active crop/freeze UI (not layout hide). */
  | { type: "browserVisible"; visible: boolean; cropOverlay?: boolean }
  | { type: "visualMatchLabState" }
  | { type: "visualMatchLabCapture" }
  | { type: "visualMatchLabInspect"; captureId: string; webContentsId: number; point: { x: number; y: number }; parent?: boolean }
  | { type: "visualMatchLabHighlight"; captureId: string; webContentsId: number; point: { x: number; y: number } }
  | { type: "visualMatchLabScroll"; webContentsId: number; deltaY: number }
  | {
      type: "visualMatchLabProbeBoundary";
      captureId: string;
      webContentsId: number;
      point: { x: number; y: number };
      actionRowBbox?: { x: number; y: number; width: number; height: number };
      options?: { highlight?: boolean; captureEvidence?: boolean; customRules?: UserPermalinkRule[] };
    }
  | {
      type: "visualMatchLabSaveBoundaryDebug";
      report: BoundaryDebugReport;
    }
  | {
      type: "visualMatchLabSaveFrameAttempt";
      input: VisualMatchSaveFrameAttemptInput;
    }
  | { type: "visualMatchLabListRuns" }
  | { type: "visualMatchLabLoadRun"; runId: string }
  | { type: "openExternalUrl"; url: string }
  | { type: "visualMatchLabNavigateBrowserCore"; url: string }
  /** Post Detail Open URL — same robust BrowserCore nav as Lab (ERR_ABORTED-aware). */
  | { type: "postDetailNavigate"; url: string }
  /** Wheel at BrowserCore viewport center (Post Detail Auto Scan). */
  | { type: "postDetailWheel"; deltaY: number }
  /** Lock/unlock OS input to BrowserCore during Auto Scan (no visual overlay). */
  | { type: "postDetailScanInputLock"; locked: boolean }
  | { type: "feedItemPermalinkDiagnostic"; hover?: boolean; runId?: string; candidateId?: string }
  | { type: "visualMatchLabOcr"; dataUrl: string }
  | { type: "postDetailSaveRun"; input: PostDetailSaveRunInput }
  | { type: "postDetailSaveAutoScan"; input: PostDetailSaveAutoScanInput }
  | { type: "postDetailExtractAbove"; input: PostDetailExtractAboveInput }
  | { type: "postDetailProbeParents"; input: PostDetailParentProbeInput }
  | { type: "postDetailHighlightActionAnchors"; input: PostDetailParentProbeInput }
  | { type: "postDetailSelectParent"; index: number; confirm?: boolean }
  | { type: "postDetailSetActionDebug"; visible: boolean }
  | { type: "postDetailConfirmParent"; input: PostDetailParentConfirmation }
  | { type: "postDetailResolveSavedParent"; config: PostDetailParentConfig }
  | { type: "postDetailCaptureEngagement"; runId: string; postId: string; config: PostDetailParentConfig }
  | { type: "postDetailReprocessEngagementCrop"; runId: string; postId: string }
  | { type: "postDetailLoadEngagementCrop"; runId: string; postId: string }
  | { type: "postDetailHighlightParentNode"; path: number[] }
  | { type: "postDetailClearParentNodeHighlight" }
  | { type: "postDetailClearParentHighlight" }
  | { type: "postDetailListRuns" }
  | { type: "postDetailLoadRun"; runId: string }
  /** Lightweight BrowserCore probe — no BROWSER_NOT_FACEBOOK guard (navigate may start from any page). */
  | { type: "postDetailBrowserProbe" }
  /** Merge renderer DOM geometry with main-process native view bounds; write scratch diagnostic. */
  | { type: "postDetailGeometryDiagnostic"; renderer: Record<string, unknown>; label?: string }
  /** Collector Capture workspace hole — null/inactive hides Browser Core on collectors pages. */
  | {
      type: "collectorBrowserHost";
      host: null | { x: number; y: number; width: number; height: number; active: boolean };
    }
  /** Collector scrolling capture — begin from an existing freeze captureId. */
  | { type: "collectorScrollCaptureBegin"; captureId: string }
  | { type: "collectorScrollCaptureExtend"; sessionId: string; deltaY?: number }
  | { type: "collectorScrollCaptureMarkRoi"; sessionId: string }
  | { type: "collectorScrollCaptureConfirm"; sessionId: string; roi: Rect }
  | { type: "collectorScrollCaptureCancel"; sessionId: string }
  | {
      type: "collectorInspectDom";
      url?: string;
      layoutContext?: "FEED_ITEM" | "POST_DETAIL";
    }
  | {
      type: "collectorHighlightMatches";
      matches: unknown[];
    }
  | {
      type: "collectorClearHighlights";
    }
  | {
      type: "collectorLogMatchDiagnostic";
      payload: Record<string, unknown>;
    }
  | {
      type: "collectorMatchEndVisual";
      references: Array<{ sampleId?: string; referenceImage?: string; assetId?: string; originalRoi?: Rect }>;
      options?: { scaleVariants?: number[]; minConfidence?: number };
    }
  | {
      type: "collectorHighlightEndVisual";
      matches: EndVisualCandidate[];
    }
  | {
      type: "collectorMatchBeginLayout";
      references: Array<{
        sampleId?: string;
        regionId?: string;
        groupTag?: string;
        referenceImage?: string;
        assetId?: string;
        captureId?: string;
        originalRoi?: Rect;
        geometry?: NormalizedRegionGeometry;
      }>;
      options?: { scaleVariants?: number[]; minConfidence?: number };
    }
  | {
      type: "collectorHighlightBeginLayout";
      matches: BeginLayoutCandidate[];
    }
  | {
      type: "collectorInspectBeginTemplate";
      references: Array<{
        sampleId?: string;
        regionId?: string;
        groupTag?: string;
        referenceImage?: string;
        assetId?: string;
        captureId?: string;
        originalRoi?: Rect;
        geometry?: NormalizedRegionGeometry;
      }>;
      groupTag?: string;
    }
  | {
      type: "collectorMatchBeginBlockLayout";
      references: Array<{
        sampleId?: string;
        regionId?: string;
        groupTag?: string;
        referenceImage?: string;
        assetId?: string;
        captureId?: string;
        originalRoi?: Rect;
        geometry?: NormalizedRegionGeometry;
      }>;
      options?: { scaleVariants?: number[]; minConfidence?: number };
    }
  | {
      type: "collectorHighlightBeginBlockLayout";
      matches: BeginBlockCandidate[];
    }
  | {
      type: "collectorInspectBeginBlockTemplate";
      references: Array<{
        sampleId?: string;
        regionId?: string;
        groupTag?: string;
        referenceImage?: string;
        assetId?: string;
        captureId?: string;
        originalRoi?: Rect;
        geometry?: NormalizedRegionGeometry;
      }>;
      groupTag?: string;
    }
  /** C2B.6 — Collector Script Workspace Network Capture (invoke-only). */
  | {
      type: "collectorNetworkCaptureStart";
      scriptId: string;
      networkPartId: string;
      networkPartVersion: number;
      sourceUrl?: string;
    }
  | { type: "collectorNetworkCaptureStop"; reason?: string }
  | { type: "collectorNetworkCaptureStatus" }
  | { type: "collectorNetworkCaptureListSessions"; scriptId?: string; limit?: number }
  | {
      type: "collectorNetworkCaptureListRequests";
      captureSessionId: string;
      limit?: number;
      offset?: number;
    }
  | {
      type: "collectorNetworkCaptureReadBodyPreview";
      captureSessionId: string;
      artifactRef: string;
      maxBytes?: number;
    };
export const DRAFT_KEYS = [
  "variableId",
  "state",
  "action",
  "name",
  "text",
  "delta",
  "quickTagRows",
  "sleepMs",
  "inputMethod",
  "pairDelay",
  "target",
  "targetImage",
  "files",
  "ocrResult",
  "ocrError",
  "ocrLoading",
  "ocrKind",
  "selected",
  "overrideId",
  "shot",
  "cropMode",
  "roi",
  "roiFields",
  "roiInputError",
  "message",
  "busy",
  "results",
  "flowName",
  "context",
  "editorRevision",
  "editorExpanded",
  "debugExpanded",
] as const;
export type DraftKey = (typeof DRAFT_KEYS)[number];
export type DraftEntry = { revision: number; value: unknown };
export interface CreatorApi {
  onRecording(callback: (message: { type: "start" | "frame" | "stop"; token: string; data?: string }) => void): () => void;
  onCaseState(callback: (state: State) => void): () => void;
  readDraft(key: DraftKey, initial: unknown): DraftEntry;
  writeDraft(key: DraftKey, value: unknown): DraftEntry;
  onDraft(callback: (key: string, entry: DraftEntry) => void): () => void;
  onLayout(callback: (bounds: Rect) => void): () => void;
  onFocusFlow(callback: () => void): () => void;
  onRequestClose(callback: () => void): () => void;
  onNavigation(callback: (url: string) => void): () => void;
  onBrowserSessions(callback: (snapshot: BrowserSessionsState) => void): () => void;
  invoke(command: Command): Promise<unknown>;
  onExecution(callback: (execution: ExecutionStart) => void): () => void;
  onTest(callback: (result: Result[] | { error: string }) => void): () => void;
}

export type BrowserCoreNavigationEvent = {
  atMs: number;
  type:
    | "did-start-navigation"
    | "will-redirect"
    | "did-redirect-navigation"
    | "did-navigate"
    | "did-navigate-in-page"
    | "dom-ready"
    | "did-finish-load"
    | "did-fail-load";
  url: string;
  httpResponseCode?: number;
  errorCode?: number;
  errorDescription?: string;
};

export type BrowserCoreNavigationResult = {
  ok: boolean;
  status: "SUCCESS" | "REDIRECTED" | "FAILED";
  initialUrl: string;
  requestedUrl: string;
  finalUrl: string;
  redirected: boolean;
  redirectReason?: string;
  error?: string;
  events: BrowserCoreNavigationEvent[];
  webContentsId: number;
  title: string;
  previewDataUrl?: string;
};
