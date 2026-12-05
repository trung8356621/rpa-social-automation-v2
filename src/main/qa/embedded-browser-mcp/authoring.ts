import { createHash } from "node:crypto";
import type { Command, Flow, Payload, Rect, State, Variable, VisualTarget } from "../../../shared/contracts.js";
import { SUPPORTED_ACTIONS, TARGET_ACTIONS } from "../../../shared/authoring-actions.js";
import { validatePayload } from "../../storage.js";
import type { QaBridgeSecurity } from "./security.js";

const str = { type: "string", minLength: 1 };
const num = { type: "number" };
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
  ["creator_context", "Read the current saved Script, its Steps, variables, and revision.", obj({})],
  ["creator_catalog", "Read the cached Site/Path/Action Tag relationships and local Scripts.", obj({})],
  ["creator_action_schema", "Read supported Action Types and authoring input schema.", obj({})],
  ["creator_create_script", "Create a new Script only for a distinct reusable workflow.", obj({name:str,actionTagKey:str})],
  ["creator_update_script", "Update the current Script's Action Tag or Path inputs.", obj({...revision,actionTagKey:str,pathInputValues:{type:"object",additionalProperties:str}}, ["flowId","revision"])],
  ["creator_save_step", "Append a Step or save a new version of an existing Step in the current Script.", obj({...revision,stepId:str,name:str,payload,targetId:str}, ["flowId","revision","name","payload"])],
  ["creator_reorder_steps", "Reorder all Steps of the current Script.", obj({...revision,stepIds:{type:"array",items:str}})],
  ["creator_capture_target", "Capture and crop the current allowed browser viewport at a supplied ROI.", obj({...revision,roi:rect})],
  ["creator_target_ocr", "Return OCR candidates for this bridge's captured target. Confirm OCR in Creator UI.", obj({...revision,targetId:str})],
  ["creator_set_variables", "Set the current Script's variable definitions. File inputs bind by variable id.", obj({...revision,variables:{type:"array",items:variable}})],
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
    "Create a Script only for a new reusable workflow and bind to an existing Action Tag.",
    "Capture visually from the active viewport. Use a crop with enough context to distinguish matching controls.",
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
};
export function createCreatorAuthoring(adapter:CreatorAuthoringAdapter,security:QaBridgeSecurity) {
  const targets=new Map<string,{target:VisualTarget;flowId:string;browserKey:string}>();
  let busy=false;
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
      steps:steps.map(s=>({id:s!.id,version:s!.version,name:s!.name,action:s!.payload.action,variableId:s!.payload.variableId,hasTarget:!!s!.payload.target}))};
  }
  const readFlow=(args:Record<string,unknown>)=>{
    const curr=active();
    if (!curr.flow || curr.flow.id!==args.flowId || curr.revision!==args.revision) throw Error("STALE_SCRIPT: read creator_context again.");
    return {...curr,flow:curr.flow};
  };
  function requireLoopback(url:string) {
    let parsed:URL;
    try { parsed=new URL(url); } catch { throw Error("LOOPBACK_REQUIRED"); }
    if (!["http:","https:"].includes(parsed.protocol)||!["127.0.0.1","localhost"].includes(parsed.hostname)
      ||parsed.username||parsed.password) throw Error("LOOPBACK_REQUIRED");
    security.assertUrlAllowed(url);
    return parsed;
  }
  function assertBrowser() {
    security.assertFreshSession();
    return requireLoopback(active().state.url);
  }
  async function call(name:string,args:Record<string,unknown>) {
    const spec=tools.find(t=>t.name===name);
    if (!spec) throw Error("UNKNOWN_TOOL");
    check(args,spec.inputSchema,"arguments");
    if (name==="creator_context") return context();
    if (name==="creator_action_schema") return actionResource;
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
      const confirm=async(detail:string)=>{
        adapter.assertWritable();
        if (!await adapter.confirm(spec.description,detail)) throw Error("OWNER_CONFIRMATION_REQUIRED");
        security.assertFreshSession();
        adapter.assertWritable();
        if (current) readFlow(args);
        else if (!(adapter.state().actionTags??[]).some(tag=>tag.tag_key===args.actionTagKey)) throw Error("UNKNOWN_ACTION_TAG");
      };
      const tagKey=args.actionTagKey as string|undefined;
      if (tagKey && !(adapter.state().actionTags??[]).some(t=>t.tag_key===tagKey)) throw Error("UNKNOWN_ACTION_TAG");
      if (creating) {
        await confirm(`${args.name} · ${tagKey}`);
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
          await confirm(flow.name);
          await adapter.command({type:"updateFlowMetadata",actionTagKey:tagKey,pathInputValues:args.pathInputValues as Record<string,string>|undefined});
          return context();
        case "creator_capture_target": {
          assertBrowser();
          adapter.assertWritable();
          if (active().state.appPage!=="creator") throw Error("CREATOR_WORKSPACE_REQUIRED");
          const browserKey=adapter.browserKey();
          const image=await adapter.command({type:"capture"}) as {id:string};
          assertBrowser();
          readFlow(args);
          adapter.assertWritable();
          if (browserKey!==adapter.browserKey()) throw Error("STALE_BROWSER");
          const result=await adapter.command({type:"crop",captureId:image.id,roi:args.roi as Rect}) as VisualTarget & {dataUrl:string};
          const {dataUrl,...target}=result;
          if (targets.size>=24) targets.delete(targets.keys().next().value!);
          targets.set(result.asset,{target,flowId:flow.id,browserKey});
          return {targetId:result.asset,roi:target.roi,image:dataUrl};
        }
        case "creator_target_ocr":
          assertBrowser();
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
          await confirm(`${flow.name} · ${String(args.name)} · ${stepPayload.action}`);
          if (args.targetId) knownTarget(args.targetId);
          await adapter.command({type:"saveStep",id:stepId,name:String(args.name),payload:stepPayload});
          return context();
        }
        case "creator_reorder_steps": {
          const stepIds=args.stepIds as string[];
          if (stepIds.length!==flow.steps.length||new Set(stepIds).size!==stepIds.length||stepIds.some(id=>!flow.steps.some(s=>s.id===id))) throw Error("INVALID_STEP_ORDER");
          await confirm(flow.name);
          await adapter.command({type:"organize",groups:flow.groups??[],stepIds});
          return context();
        }
        case "creator_set_variables":
          await confirm(flow.name);
          await adapter.command({type:"variables",variables:args.variables as Variable[],values:flow.defaultPattern?.values??{},placeholders:flow.placeholders});
          return context();
        case "creator_validate_script": return adapter.command({type:"scriptHealthScan"});
        case "creator_test_step": {
          const step=current!.steps.find(s=>s?.id===args.stepId);
          if (!step) throw Error("UNKNOWN_STEP");
          const browserKey=adapter.browserKey();
          const url=assertBrowser();
          await confirm(`${flow.name} · ${step.name} · ${step.payload.action} · ${url.origin}`);
          assertBrowser();
          if (browserKey!==adapter.browserKey()) throw Error("STALE_BROWSER");
          const result=await adapter.command({type:"test",stepId:step.id,version:step.version}) as {ok:boolean;status?:string}[];
          return {results:result.map(item=>({ok:item.ok,status:item.status}))};
        }
        case "creator_test_lab": {
          const cases=(current!.state.testLab?.cases??[]).filter(item=>item.flowId===flow.id);
          if (!args.caseId) return {cases:cases.map(item=>({id:item.id,name:item.name,recording:item.recording,status:item.lastResult?.status}))};
          const item=cases.find(item=>item.id===args.caseId);
          if (!item||item.sessionId!==current!.state.activeBrowserSessionId) throw Error("TEST_CASE_SESSION_MISMATCH");
          if (flow.resultType==="collection") throw Error("COLLECTOR_TEST_LAB_USE_CREATOR_UI");
          const target=requireLoopback(item.startUrl);
          if (assertBrowser().origin!==target.origin) throw Error("TEST_CASE_BROWSER_ORIGIN_MISMATCH");
          await confirm(`${flow.name} · ${item.name} · ${target.origin}`);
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
          await confirm(`${flow.name} · Registry ${endpoint.origin}`);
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
