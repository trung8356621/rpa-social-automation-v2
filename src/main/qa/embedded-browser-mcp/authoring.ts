import { createHash } from "node:crypto";
import sharp from "sharp";
import type { Command, Flow, Payload, Rect, State, Variable, VisualTarget } from "../../../shared/contracts.js";
import { SUPPORTED_ACTIONS, TARGET_ACTIONS } from "../../../shared/authoring-actions.js";
import { validatePayload } from "../../storage.js";
import type { QaBridgeSecurity } from "./security.js";
import { compactTrace, saveEvidencePng, type ObserveQuery } from "./observe.js";
import type { CreatorEmbeddedBrowserMcpHost } from "./host.js";

const str = { type: "string", minLength: 1 };
const num = { type: "number" };
const bool = { type: "boolean" };
const obj = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false });
const rect = obj({ x: num, y: num, width: num, height: num });
const action = { type: "string", enum: SUPPORTED_ACTIONS };
const payload = obj({
  action, variableId: str, text: str, inputMethod: {enum:["keyboard","clipboard"]},
  deltaY: num, timeoutMs: num, threshold: num, sleepMs: num, quickTagRows: num,
  method: {enum:["auto","image"]},
}, ["action"]);
const variable = obj({id:str,key:str,type:{enum:["text","file","files","integer","number"]},description:str}, ["id","key","type"]);
const revision = { flowId: str, revision: str };
const tools = [
  ["creator_context", "Read the current saved Script, its Steps, variables, revision, and compact browser state.", obj({})],
  ["creator_catalog", "Read the cached Site/Path/Action Tag relationships and local Scripts.", obj({})],
  ["creator_action_schema", "Read supported Action Types and authoring input schema.", obj({})],
  ["creator_observe", "Return a compact control snapshot of the approved browser session. Does not click or return page HTML.", obj({})],
  ["creator_find", "Find controls by role, name, text, and state from the current or named snapshot.", obj({role:str,name:str,text:str,enabled:bool,visible:bool,snapshotRevision:str}, [])],
  ["creator_observe_diff", "Return only controls that changed since a snapshot revision.", obj({sinceRevision:str}, [])],
  ["creator_wait_state", "Wait until the observed URL or a named control matches. Does not click.", obj({timeoutMs:num,urlIncludes:str,role:str,name:str,present:bool}, [])],
  ["creator_observe_image", "Save a local evidence image. Return pixels only when includeImage is true.", obj({includeImage:bool,forceImage:bool,maxWidth:num,roi:rect}, [])],
  ["creator_execution_trace", "Read the last native Step Test trace: match, dispatch, and outcome. Does not execute.", obj({stepId:str}, [])],
  ["creator_create_script", "Create a new Script only for a distinct reusable workflow.", obj({name:str,actionTagKey:str})],
  ["creator_update_script", "Update the current Script's Action Tag or Path inputs.", obj({...revision,actionTagKey:str,pathInputValues:{type:"object",additionalProperties:str}}, ["flowId","revision"])],
  ["creator_save_step", "Append a Step or save a new version of an existing Step in the current Script.", obj({...revision,stepId:str,name:str,payload,targetId:str}, ["flowId","revision","name","payload"])],
  ["creator_reorder_steps", "Reorder all Steps of the current Script.", obj({...revision,stepIds:{type:"array",items:str}})],
  ["creator_capture_target", "Capture a visual ROI in the browser session approved when the Owner enabled the bridge. Returns the target id; include the crop image only when includeImage is true.", obj({...revision,roi:rect,includeImage:bool}, ["flowId","revision","roi"])],
  ["creator_capture_element", "Capture the saved element bounds from a snapshot through the existing crop path. Does not click.", obj({...revision,snapshotRevision:str,elementId:str,includeImage:bool}, ["flowId","revision","snapshotRevision","elementId"])],
  ["creator_target_ocr", "Return OCR candidates for this bridge's captured target. Confirm OCR in Creator UI.", obj({...revision,targetId:str})],
  ["creator_set_variables", "Set the current Script's variable definitions. File inputs bind by variable id.", obj({...revision,variables:{type:"array",items:variable}})],
  ["creator_set_variable_values", "Set default text or numeric inputs; choose media for a file variable through the native Owner file picker.", obj({
    ...revision, textValues:{type:"object",additionalProperties:{type:"string"}},
    numericValues:{type:"object",additionalProperties:num},fileVariableId:str,
  }, ["flowId","revision"])],
  ["creator_validate_script", "Read Creator Script Health validation (the same workspace report as Creator UI).", obj(revision)],
  ["creator_test_step", "Run native Creator Step Test on the current loopback page after Owner confirmation.", obj({...revision,stepId:str})],
  ["creator_test_lab", "List native Test Cases, or run a saved loopback case after Owner confirmation.", obj({...revision,caseId:str}, ["flowId","revision"])],
  ["creator_publish_registry", "Sync the current Script to the loopback Registry using native publish validation and an approved Test Lab demo.", obj(revision)],
].map(([name,description,inputSchema])=>({name:String(name),description:String(description),inputSchema:inputSchema as Schema}));
type Schema = {type?:string; properties?:Record<string,Schema>; required?:string[]; additionalProperties?:boolean|Schema; enum?:readonly unknown[]; items?:Schema; minLength?:number};
const resources = [
  {uri:"creator://authoring/workflow",name:"Creator Authoring workflow",mimeType:"application/json"},
  {uri:"creator://authoring/actions",name:"Creator Action schemas",mimeType:"application/json"},
];
const actionResource = {
  actions: SUPPORTED_ACTIONS.map(action => ({action, visualTarget: (TARGET_ACTIONS as readonly string[]).includes(action)})),
  payload,
  guidance: {
    CLICK_TARGET: "Click a control without typing. For example, open a composer.",
    CLICK_AND_TYPE: "Focus a captured input and type. Bind a text variable for reusable content.",
    TYPE_ONLY: "Type into an already verified focused input.",
    UPLOAD_FILE: "Capture the upload control. Bind a file/files variable. Verify the preview separately.",
    QUICK_TAG: "Use a captured supported tag region and an integer variable.",
    SCROLL: "Scroll a bounded signed deltaY.",
    SLEEP: "Wait using sleepMs; runtime network settings can affect timing.",
    WAIT_VERIFY: "Wait for the captured visual condition without clicking it.",
  },
};
const workflow = {
  hierarchy: ["Site", "Path", "Action Tag", "Script", "Step"],
  notes: [
    "Read creator_context before editing. Reuse its Script for the next logical Step.",
    "Observe the page with creator_observe, creator_find, and creator_observe_diff before asking for an image. Request creator_observe_image only when vision is required.",
    "Capture a control from snapshot bounds with creator_capture_element. The default capture result is a target id, not an image.",
    "Observation is read-only. It does not click, type, or replace Step Test, visual matching, or owner confirmation.",
    "Create a Script only for a new reusable workflow and bind to an existing Action Tag. Set default values by variable ID; the Owner chooses media through the native picker.",
    "Capture visually from the active viewport in the browser session approved at bridge enable. OCR reads only bridge-captured crops.",
    "Authoring and saving Live drafts does not grant permission to execute a Step or Test Lab on Live. Browser input tools retain their separate allowlist.",
    "Follow the saved Script revision. Read it again after each mutation.",
    "Use the existing Step Test and Test Lab. To publish, review the native recording and select Use as Script Demo in Creator UI.",
    "A sent action is not proof of a business result. Preserve the existing Test Lab demo and release validation.",
  ],
  examples: [
    {workflow:"Composer",steps:[{action:"CLICK_TARGET"},{action:"CLICK_AND_TYPE",variableId:"post_text"},{action:"UPLOAD_FILE",variableId:"media_files"},{action:"WAIT_VERIFY"}],
      variables:[{id:"post_text",key:"post_text",type:"text"},{id:"media_files",key:"media_files",type:"files"}]},
  ],
};
function check(value:unknown,schema:Schema,name:string):void {
  if (schema.enum && !schema.enum.includes(value)) throw Error(`INVALID_ARGUMENT: ${name}`);
  if (schema.type === "string" && (typeof value !== "string" || value.length < (schema.minLength ?? 0) || value.length > 20000)) throw Error(`INVALID_ARGUMENT: ${name}`);
  if (schema.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) throw Error(`INVALID_ARGUMENT: ${name}`);
  if (schema.type === "boolean" && typeof value !== "boolean") throw Error(`INVALID_ARGUMENT: ${name}`);
  if (schema.type === "array") {
    if (!Array.isArray(value) || value.length > 300) throw Error(`INVALID_ARGUMENT: ${name}`);
    for (const item of value) check(item,schema.items!,name);
  }
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(`INVALID_ARGUMENT: ${name}`);
    const record=value as Record<string,unknown>;
    for (const key of schema.required ?? []) if (!Object.hasOwn(record,key)) throw Error(`REQUIRED_ARGUMENT: ${key}`);
    for (const [key,v] of Object.entries(record)) {
      if (["__proto__","constructor","prototype"].includes(key)) throw Error("INVALID_ARGUMENT: reserved field");
      const sub=schema.properties?.[key] ?? schema.additionalProperties;
      if (!sub || typeof sub === "boolean") throw Error(`UNKNOWN_ARGUMENT: ${key}`);
      check(v,sub,key);
    }
  }
}

export type CreatorAuthoringAdapter = {
  state(): State;
  browserKey(): string;
  assertWritable(): void;
  confirm(name:string, detail:string): Promise<boolean>;
  command(command:Command): Promise<unknown>;
  runCase(id:string, guard:()=>void): Promise<unknown>;
  registryEndpoint(): string;
  host?: () => CreatorEmbeddedBrowserMcpHost | undefined;
  evidenceDir?: () => string;
  lastExecution?: () => unknown;
};
export function createCreatorAuthoring(adapter:CreatorAuthoringAdapter,security:QaBridgeSecurity) {
  const captureSessionId=adapter.state().activeBrowserSessionId;
  const targets=new Map<string,{target:VisualTarget;flowId:string;browserKey:string}>();
  let busy=false;
  let lastObserveImage="";
  function active() {
    const state=adapter.state(), flow=state.flow;
    const steps=flow?.steps.map(ref=>state.steps.find(step=>step.id===ref.id&&step.version===ref.version)).filter(Boolean) ?? [];
    const revision=createHash("sha256").update(JSON.stringify([flow,steps])).digest("hex");
    return {state,flow,steps,revision};
  }
  const summary=(flow:Flow)=>({id:flow.id,name:flow.name,actionTagKey:flow.actionTagKey,urlPattern:flow.urlPattern,steps:flow.steps,variables:flow.variables??[]});
  function context() {
    const {state,flow,steps,revision}=active();
    return {page:state.appPage,script:flow?summary(flow):null,revision,
      browser:{url:safePageUrl(state.url),zoom:state.zoom,bounds:state.browserBounds,visible:state.visible,focused:state.focused},
      steps:steps.map(s=>({id:s!.id,version:s!.version,name:s!.name,action:s!.payload.action,variableId:s!.payload.variableId,hasTarget:!!s!.payload.target}))};
  }
  const readFlow=(args:Record<string,unknown>)=>{
    const curr=active();
    if (!curr.flow || curr.flow.id!==args.flowId || curr.revision!==args.revision) throw Error("STALE_SCRIPT: read creator_context again.");
    return {...curr,flow:curr.flow};
  };
  function parseWebPage(url:string) {
    let parsed:URL;
    try { parsed=new URL(url); } catch { throw Error("HTTP_PAGE_REQUIRED"); }
    if (!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password) throw Error("HTTP_PAGE_REQUIRED");
    return parsed;
  }
  const isLoopback=(url:URL)=>["127.0.0.1","localhost"].includes(url.hostname);
  function requireLoopback(url:string) {
    const parsed=parseWebPage(url);
    if (!isLoopback(parsed)) throw Error("LOOPBACK_REQUIRED");
    security.assertUrlAllowed(url);
    return parsed;
  }
  function assertBrowser() {
    security.assertFreshSession();
    return requireLoopback(active().state.url);
  }
  function safePageUrl(url: string) {
    try { const parsed = new URL(url); return parsed.origin + parsed.pathname; }
    catch { return ""; }
  }
  function requireHost() {
    const host = adapter.host?.();
    if (!host) throw Error("OBSERVE_UNAVAILABLE");
    return host;
  }
  async function captureResult(targetId: string, roi: Rect, dataUrl: string, includeImage: boolean) {
    const png = Buffer.from(dataUrl.split(",")[1] || "", "base64");
    const evidence = png.length ? await saveEvidencePng(adapter.evidenceDir?.() || "", png, "target") : undefined;
    return { targetId, roi, evidence, imageOmitted: !includeImage, ...(includeImage ? { image: dataUrl } : {}) };
  }
  async function observeCall(name: string, args: Record<string, unknown>) {
    security.assertFreshSession();
    if (name === "creator_execution_trace") {
      const trace = adapter.lastExecution?.();
      const rows = Array.isArray(trace) ? trace : [];
      const stepId = typeof args.stepId === "string" ? args.stepId : undefined;
      return { results: rows.filter((row) => !stepId || (row as { stepId?: string }).stepId === stepId).map((row) => compactTrace(row as Parameters<typeof compactTrace>[0])) };
    }
    const host = requireHost();
    if (name === "creator_observe") return host.observe();
    if (name === "creator_find") return host.find("creator-embedded", args as ObserveQuery, typeof args.snapshotRevision === "string" ? args.snapshotRevision : undefined);
    if (name === "creator_observe_diff") return host.observeDiff("creator-embedded", typeof args.sinceRevision === "string" ? args.sinceRevision : undefined);
    if (name === "creator_wait_state") return host.waitState("creator-embedded", args);
    const capture = await adapter.command({ type: "capture" }) as { dataUrl: string; width: number; height: number; zoom: number; url: string };
    let png = Buffer.from((capture.dataUrl || "").split(",")[1] || "", "base64");
    if (args.roi) {
      const roi = args.roi as Rect;
      png = await sharp(png).extract({ left: roi.x, top: roi.y, width: roi.width, height: roi.height }).png().toBuffer();
    }
    const maxWidth = Math.min(Math.max(Number(args.maxWidth) || 640, 64), 1280);
    const meta = await sharp(png).metadata();
    if ((meta.width || 0) > maxWidth) png = await sharp(png).resize({ width: maxWidth }).png().toBuffer();
    const evidence = await saveEvidencePng(adapter.evidenceDir?.() || "", png, "observe");
    const reused = lastObserveImage === evidence.sha256;
    lastObserveImage = evidence.sha256;
    const include = args.includeImage === true && (args.forceImage === true || !reused);
    return {
      width: capture.width,
      height: capture.height,
      zoom: capture.zoom,
      url: safePageUrl(capture.url),
      evidence,
      reused,
      imageOmitted: !include,
      ...(include ? { image: `data:image/png;base64,${png.toString("base64")}` } : {}),
    };
  }
  async function call(name:string,args:Record<string,unknown>) {
    security.assertFreshSession();
    const spec=tools.find(t=>t.name===name);
    if (!spec) throw Error("UNKNOWN_TOOL");
    check(args,spec.inputSchema,"arguments");
    if (name==="creator_context") return context();
    if (name==="creator_action_schema") return actionResource;
    if (["creator_observe","creator_find","creator_observe_diff","creator_wait_state","creator_observe_image","creator_execution_trace"].includes(name))
      return observeCall(name, args);
    if (name==="creator_catalog") {
      const state=adapter.state();
      return {scripts:state.flows.map(summary),actionTags:(state.actionTags??[]).map(tag=>({
        id:tag.id,key:tag.tag_key,siteKey:tag.site_key??tag.platform,pathKey:tag.path_key??tag.target,urlPattern:tag.url_pattern,pathInputs:tag.path_inputs,
      }))};
    }
    if (busy) throw Error("AUTHORING_BUSY: another authoring request is running.");
    busy=true;
    try {
      const creating=name==="creator_create_script";
      const current=creating?null:readFlow(args);
      const assertAuthoring=()=>{
        security.assertFreshSession();
        adapter.assertWritable();
        if (current) readFlow(args);
        else if (!(adapter.state().actionTags??[]).some(tag=>tag.tag_key===args.actionTagKey)) throw Error("UNKNOWN_ACTION_TAG");
      };
      const confirmExecution=async(detail:string)=>{
        assertAuthoring();
        if (!await adapter.confirm(spec.description,detail)) throw Error("OWNER_CONFIRMATION_REQUIRED");
        assertAuthoring();
      };
      const tagKey=args.actionTagKey as string|undefined;
      if (tagKey && !(adapter.state().actionTags??[]).some(t=>t.tag_key===tagKey)) throw Error("UNKNOWN_ACTION_TAG");
      if (creating) {
        assertAuthoring();
        await adapter.command({type:"newFlow",name:String(args.name),actionTagKey:tagKey});
        return context();
      }
      const flow=current!.flow;
      const knownTarget=(id:unknown)=>{
        const hit=targets.get(String(id));
        if (!hit||hit.flowId!==flow.id||hit.browserKey!==adapter.browserKey()) throw Error("STALE_TARGET: capture again in the current browser and Script.");
        return hit.target;
      };
      switch(name) {
        case "creator_update_script":
          assertAuthoring();
          await adapter.command({type:"updateFlowMetadata",actionTagKey:tagKey,pathInputValues:args.pathInputValues as Record<string,string>|undefined});
          return context();
        case "creator_capture_target": {
          security.assertFreshSession();
          adapter.assertWritable();
          if (active().state.appPage!=="creator") throw Error("CREATOR_WORKSPACE_REQUIRED");
          const url=parseWebPage(active().state.url);
          const browserKey=adapter.browserKey();
          const checkCaptureContext=()=>{
            assertAuthoring();
            if (active().state.activeBrowserSessionId!==captureSessionId) throw Error("AUTHORING_SESSION_CHANGED: re-enable the bridge in the intended browser session.");
            if (active().state.appPage!=="creator" || browserKey!==adapter.browserKey()) throw Error("STALE_BROWSER");
          };
          if (isLoopback(url)) security.assertUrlAllowed(url.href);
          checkCaptureContext();
          const image=await adapter.command({type:"capture"}) as {id:string};
          checkCaptureContext();
          const result=await adapter.command({type:"crop",captureId:image.id,roi:args.roi as Rect}) as VisualTarget & {dataUrl:string};
          checkCaptureContext();
          const {dataUrl,...target}=result;
          if (targets.size>=24) targets.delete(targets.keys().next().value!);
          targets.set(result.asset,{target,flowId:flow.id,browserKey});
          return captureResult(result.asset, target.roi, dataUrl, args.includeImage===true);
        }
        case "creator_capture_element": {
          security.assertFreshSession();
          adapter.assertWritable();
          if (active().state.appPage!=="creator") throw Error("CREATOR_WORKSPACE_REQUIRED");
          const host=adapter.host?.();
          if (!host) throw Error("OBSERVE_UNAVAILABLE");
          const browserKey=adapter.browserKey();
          const image=await adapter.command({type:"capture"}) as {id:string;width:number;height:number};
          if (browserKey!==adapter.browserKey()) throw Error("STALE_BROWSER");
          const located=host.elementRoi(String(args.snapshotRevision), String(args.elementId), {width:image.width,height:image.height});
          const result=await adapter.command({type:"crop",captureId:image.id,roi:located.roi}) as VisualTarget & {dataUrl:string};
          const {dataUrl,...target}=result;
          if (targets.size>=24) targets.delete(targets.keys().next().value!);
          targets.set(result.asset,{target,flowId:flow.id,browserKey});
          return {...await captureResult(result.asset, target.roi, dataUrl, args.includeImage===true), elementId:located.element.id, bounds:located.element.bounds};
        }
        case "creator_target_ocr":
          security.assertFreshSession();
          return adapter.command({type:"ocrTarget",asset:knownTarget(args.targetId).asset});
        case "creator_save_step": {
          const stepId=args.stepId as string|undefined;
          if (stepId&&!flow.steps.some(s=>s.id===stepId)) throw Error("UNKNOWN_STEP");
          const previous=current!.steps.find(s=>s?.id===stepId)?.payload;
          const stepPayload={...args.payload as Payload};
          if (previous?.writeIdentity) {
            if (previous.action!==stepPayload.action) throw Error("WRITE_IDENTITY_UPDATE_USE_CREATOR_UI");
            stepPayload.writeIdentity=previous.writeIdentity;
          }
          if (args.targetId) stepPayload.target=knownTarget(args.targetId);
          else if (previous) stepPayload.target=previous.target;
          validatePayload(stepPayload);
          assertAuthoring();
          if (args.targetId) knownTarget(args.targetId);
          await adapter.command({type:"saveStep",id:stepId,name:String(args.name),payload:stepPayload});
          return context();
        }
        case "creator_reorder_steps": {
          const stepIds=args.stepIds as string[];
          if (stepIds.length!==flow.steps.length||new Set(stepIds).size!==stepIds.length||stepIds.some(id=>!flow.steps.some(s=>s.id===id))) throw Error("INVALID_STEP_ORDER");
          assertAuthoring();
          await adapter.command({type:"organize",groups:flow.groups??[],stepIds});
          return context();
        }
        case "creator_set_variables":
          assertAuthoring();
          await adapter.command({type:"variables",variables:args.variables as Variable[],values:flow.defaultPattern?.values??{},placeholders:flow.placeholders});
          return context();
        case "creator_set_variable_values": {
          const variables=flow.variables??[];
          const values={...flow.defaultPattern?.values};
          const textValues=(args.textValues??{}) as Record<string,string>;
          const numericValues=(args.numericValues??{}) as Record<string,number>;
          const fileVariable=variables.find(v=>v.id===args.fileVariableId);
          for (const [id,value] of Object.entries(textValues)) {
            if (!variables.some(v=>v.id===id&&v.type==="text")) throw Error("TEXT_VARIABLE_REQUIRED");
            values[id]=value;
          }
          for (const [id,value] of Object.entries(numericValues)) {
            if (!variables.some(v=>v.id===id&&(v.type==="number"||v.type==="integer"))) throw Error("NUMERIC_VARIABLE_REQUIRED");
            values[id]=value;
          }
          if (args.fileVariableId && (!fileVariable || !["file","files"].includes(fileVariable.type)))
            throw Error("FILE_VARIABLE_REQUIRED");
          assertAuthoring();
          if (fileVariable) {
            const chosen=await adapter.command({type:"pickUploadFiles"}) as string[]|undefined;
            security.assertFreshSession();
            adapter.assertWritable();
            readFlow(args);
            if (!chosen?.length || (fileVariable.type==="file"&&chosen.length!==1))
              throw Error("FILE_SELECTION_REQUIRED");
            values[fileVariable.id]=fileVariable.type==="file"?chosen[0]:chosen;
          }
          await adapter.command({type:"variables",variables,values,placeholders:flow.placeholders});
          return context();
        }
        case "creator_validate_script": return adapter.command({type:"scriptHealthScan"});
        case "creator_test_step": {
          const step=current!.steps.find(s=>s?.id===args.stepId);
          if (!step) throw Error("UNKNOWN_STEP");
          const browserKey=adapter.browserKey();
          const url=assertBrowser();
          await confirmExecution(`${flow.name} · ${step.name} · ${step.payload.action} · ${url.origin}`);
          assertBrowser();
          if (browserKey!==adapter.browserKey()) throw Error("STALE_BROWSER");
          const result=await adapter.command({type:"test",stepId:step.id,version:step.version}) as Array<Parameters<typeof compactTrace>[0] & {ok:boolean;status?:string}>;
          return {results:result.map(item=>compactTrace(item))};
        }
        case "creator_test_lab": {
          const cases=(current!.state.testLab?.cases??[]).filter(item=>item.flowId===flow.id);
          if (!args.caseId) return {cases:cases.map(item=>({id:item.id,name:item.name,recording:item.recording,status:item.lastResult?.status}))};
          const item=cases.find(item=>item.id===args.caseId);
          if (!item||item.sessionId!==current!.state.activeBrowserSessionId) throw Error("TEST_CASE_SESSION_MISMATCH");
          if (flow.resultType==="collection") throw Error("COLLECTOR_TEST_LAB_USE_CREATOR_UI");
          const target=requireLoopback(item.startUrl);
          if (assertBrowser().origin!==target.origin) throw Error("TEST_CASE_BROWSER_ORIGIN_MISMATCH");
          await confirmExecution(`${flow.name} · ${item.name} · ${target.origin}`);
          readFlow(args);
          const guard=()=>{
            const currentCase=adapter.state().testLab?.cases.find(entry=>entry.id===item.id);
            if (!currentCase||currentCase.startUrl!==item.startUrl||currentCase.sessionId!==item.sessionId||
              assertBrowser().origin!==target.origin||adapter.state().activeBrowserSessionId!==item.sessionId)
              throw Error("TEST_CASE_BROWSER_ORIGIN_MISMATCH");
          };
          guard();
          await adapter.runCase(item.id,guard);
          const result=adapter.state().testLab?.cases.find(entry=>entry.id===item.id)?.lastResult;
          return {runId:result?.runId,status:result?.status,recorded:!!result?.recordingPath};
        }
        case "creator_publish_registry": {
          if (current!.state.scenarioDemos?.[flow.id]?.status!=="ready")
            throw Error("SCRIPT_DEMO_REQUIRED: review the recording and select Use as Script Demo in Creator.");
          if (flow.resultType==="collection") throw Error("COLLECTOR_PUBLISH_USE_CREATOR_UI");
          const registry=adapter.registryEndpoint();
          const endpoint=requireLoopback(registry);
          requireLoopback(flow.startUrl??"");
          await confirmExecution(`${flow.name} · Registry ${endpoint.origin}`);
          if (adapter.registryEndpoint()!==registry)
            throw Error("REGISTRY_ENDPOINT_CHANGED");
          if (adapter.state().scenarioDemos?.[flow.id]?.status!=="ready") throw Error("SCRIPT_DEMO_REQUIRED");
          const result=await adapter.command({type:"seoOpsSyncFlow",flowId:flow.id}) as {ok:boolean;results?:{ok:boolean;action:string}[]};
          return {ok:result.ok&&!!result.results?.length&&result.results.every(row=>row.ok),
            results:result.results?.map(row=>({ok:row.ok,action:row.action}))??[]};
        }
        default: throw Error("UNKNOWN_TOOL");
      }
    } finally { busy=false; }
  }
  return {tools,resources,call,readResource:(uri:unknown)=>{
    const resource=resources.find(r=>r.uri===uri);
    if (!resource) throw Error("UNKNOWN_RESOURCE");
    return {...resource,text:JSON.stringify(uri===resources[0].uri?workflow:actionResource)};
  }};
}
