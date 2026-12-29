import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export type ObserveBounds = { x: number; y: number; width: number; height: number };
export type ObservedElement = {
  id: string;
  role: string;
  name: string;
  enabled: boolean;
  focused: boolean;
  visible: boolean;
  bounds: ObserveBounds;
};
export type RawObservedElement = {
  role?: string;
  name?: string;
  enabled?: boolean;
  focused?: boolean;
  visible?: boolean;
  bounds?: Partial<ObserveBounds>;
};
export type RawObservation = {
  url?: string;
  title?: string;
  viewport?: { width?: number; height?: number; scrollX?: number; scrollY?: number };
  dialogs?: string[];
  elements?: RawObservedElement[];
};
export type CompactSnapshot = {
  snapshotRevision: string;
  url: string;
  title: string;
  viewport: { width: number; height: number; scrollX: number; scrollY: number; zoom: number };
  dialogs: string[];
  elementCount: number;
  truncated: boolean;
  elements: ObservedElement[];
};
export type ObserveQuery = {
  role?: string;
  name?: string;
  text?: string;
  enabled?: boolean;
  visible?: boolean;
};

const MAX_ELEMENTS = 80;
const MAX_NAME = 80;

/** Read-only page probe. Returns controls, not feed text or page HTML. */
export const OBSERVE_SCRIPT = `(() => {
  const clip = (value, max) => String(value || "").replace(/\\s+/g, " ").trim().slice(0, max);
  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === "A") return "link";
    if (tag === "BUTTON") return "button";
    if (tag === "TEXTAREA" || el.isContentEditable) return "textbox";
    if (tag === "SELECT") return "combobox";
    if (tag === "INPUT") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "button" || type === "submit") return "button";
      return "textbox";
    }
    return "";
  };
  const nameOf = (el, role) => {
    const labeled = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("alt") || "";
    if (labeled) return clip(labeled, 80);
    const nested = el.querySelector("img[alt], [aria-label]");
    const nestedName = nested ? (nested.getAttribute("alt") || nested.getAttribute("aria-label") || "") : "";
    if (nestedName) return clip(nestedName, 80);
    if (role === "textbox") return clip(el.getAttribute("placeholder") || "", 40);
    return "";
  };
  const nodes = Array.from(document.querySelectorAll("a,button,input,textarea,select,[role],[aria-label],[contenteditable='true']"));
  const elements = [];
  for (const el of nodes) {
    if (elements.length >= 120) break;
    const role = roleOf(el);
    const name = nameOf(el, role);
    if (!name) continue;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const visible = rect.width >= 4 && rect.height >= 4 && rect.bottom > 0 && rect.right > 0
      && rect.top < innerHeight && rect.left < innerWidth
      && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || "1") > 0;
    if (!visible) continue;
    elements.push({
      role: role || "generic",
      name,
      enabled: !(el.disabled || el.getAttribute("aria-disabled") === "true"),
      focused: el === document.activeElement || el.contains(document.activeElement),
      visible: true,
      bounds: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    });
  }
  const dialogs = Array.from(document.querySelectorAll("[role='dialog'],[aria-modal='true']")).slice(0, 4).map((el) =>
    clip(el.getAttribute("aria-label") || el.querySelector("h1,h2")?.textContent || "dialog", 60));
  return {
    url: location.origin + location.pathname,
    title: clip(document.title, 80),
    viewport: { width: innerWidth, height: innerHeight, scrollX: Math.round(scrollX), scrollY: Math.round(scrollY) },
    dialogs,
    elements,
  };
})()`;

function clip(value: unknown, max: number) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function publicName(value: unknown) {
  const name = clip(value, MAX_NAME);
  if (!name) return "";
  if (/profile picture|minutes? ago|hours? ago|days? ago|weeks? ago|years? ago|photo by|’s profile|^Follow$|search posts from/i.test(name)) return "";
  return name;
}

function safeUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.origin + parsed.pathname;
  } catch {
    return "";
  }
}

export function compactSnapshot(raw: RawObservation, zoom: number): CompactSnapshot {
  const viewport = {
    width: Math.max(0, Math.round(Number(raw.viewport?.width) || 0)),
    height: Math.max(0, Math.round(Number(raw.viewport?.height) || 0)),
    scrollX: Math.round(Number(raw.viewport?.scrollX) || 0),
    scrollY: Math.round(Number(raw.viewport?.scrollY) || 0),
    zoom: Number.isFinite(zoom) ? zoom : 1,
  };
  const source = Array.isArray(raw.elements) ? raw.elements : [];
  const elements = source.filter((item) => publicName(item.name)).slice(0, MAX_ELEMENTS).map((item, index) => ({
    id: `e${index + 1}`,
    role: clip(item.role || "generic", 32),
    name: publicName(item.name),
    enabled: item.enabled !== false,
    focused: item.focused === true,
    visible: item.visible !== false,
    bounds: {
      x: Math.round(Number(item.bounds?.x) || 0),
      y: Math.round(Number(item.bounds?.y) || 0),
      width: Math.max(0, Math.round(Number(item.bounds?.width) || 0)),
      height: Math.max(0, Math.round(Number(item.bounds?.height) || 0)),
    },
  }));
  const url = safeUrl(String(raw.url || ""));
  const title = clip(raw.title, MAX_NAME);
  const dialogs = (raw.dialogs || []).map((item) => clip(item, 60)).filter(Boolean).slice(0, 4);
  const snapshotRevision = createHash("sha256")
    .update(JSON.stringify([url, viewport, dialogs, elements.map((item) => [item.role, item.name, item.enabled, item.focused, item.bounds])]))
    .digest("hex");
  return {
    snapshotRevision,
    url,
    title,
    viewport,
    dialogs,
    elementCount: elements.length,
    truncated: source.length > MAX_ELEMENTS,
    elements: elements.map((item) => ({ ...item, id: `${snapshotRevision.slice(0, 8)}:${item.id}` })),
  };
}

export function findElements(snapshot: CompactSnapshot, query: ObserveQuery) {
  const role = query.role?.trim().toLowerCase();
  const name = query.name?.trim().toLowerCase();
  const text = query.text?.trim().toLowerCase();
  const matches = snapshot.elements.filter((item) => {
    if (role && item.role.toLowerCase() !== role) return false;
    if (name && !item.name.toLowerCase().includes(name)) return false;
    if (text && !item.name.toLowerCase().includes(text)) return false;
    if (query.enabled !== undefined && item.enabled !== query.enabled) return false;
    if (query.visible !== undefined && item.visible !== query.visible) return false;
    return true;
  });
  return {
    snapshotRevision: snapshot.snapshotRevision,
    matchCount: matches.length,
    elements: matches.slice(0, 20),
  };
}

export function diffSnapshots(previous: CompactSnapshot | undefined, current: CompactSnapshot) {
  if (!previous) {
    return { snapshotRevision: current.snapshotRevision, previousRevision: null, changed: true, url: current.url, added: current.elements, removed: [], updated: [] };
  }
  const key = (item: ObservedElement) => `${item.role}|${item.name}`;
  const before = new Map(previous.elements.map((item) => [key(item), item]));
  const after = new Map(current.elements.map((item) => [key(item), item]));
  const added = current.elements.filter((item) => !before.has(key(item)));
  const removed = previous.elements.filter((item) => !after.has(key(item))).map((item) => ({ id: item.id, role: item.role, name: item.name }));
  const updated = current.elements.flatMap((item) => {
    const prior = before.get(key(item));
    if (!prior) return [];
    const moved = prior.bounds.x !== item.bounds.x || prior.bounds.y !== item.bounds.y || prior.bounds.width !== item.bounds.width || prior.bounds.height !== item.bounds.height;
    if (!moved && prior.enabled === item.enabled && prior.focused === item.focused) return [];
    return [{ id: item.id, role: item.role, name: item.name, enabled: item.enabled, focused: item.focused, bounds: item.bounds }];
  });
  return {
    snapshotRevision: current.snapshotRevision,
    previousRevision: previous.snapshotRevision,
    changed: previous.snapshotRevision !== current.snapshotRevision,
    url: current.url === previous.url ? undefined : { from: previous.url, to: current.url },
    dialogs: current.dialogs,
    added: added.slice(0, 30),
    removed: removed.slice(0, 30),
    updated: updated.slice(0, 30),
  };
}

export function boundsToRoi(
  bounds: ObserveBounds,
  viewport: { width: number; height: number },
  capture: { width: number; height: number },
  pad = 4,
) {
  if (viewport.width < 1 || viewport.height < 1 || capture.width < 1 || capture.height < 1)
    throw new Error("VIEWPORT_REQUIRED");
  const scaleX = capture.width / viewport.width;
  const scaleY = capture.height / viewport.height;
  const x = Math.max(0, Math.floor(bounds.x * scaleX) - pad);
  const y = Math.max(0, Math.floor(bounds.y * scaleY) - pad);
  const right = Math.min(capture.width, Math.ceil((bounds.x + bounds.width) * scaleX) + pad);
  const bottom = Math.min(capture.height, Math.ceil((bounds.y + bounds.height) * scaleY) + pad);
  const roi = { x, y, width: right - x, height: bottom - y };
  if (roi.width < 4 || roi.height < 4) throw new Error("ELEMENT_TOO_SMALL");
  return roi;
}

export function compactTrace(result: {
  id?: string;
  ok?: boolean;
  status?: string;
  action?: string;
  message?: string;
  stepId?: string;
  version?: number;
  clickSent?: boolean;
  match?: { score?: number; x?: number; y?: number; method?: string };
  resolution?: { selectedMethod?: string; blockedReason?: string; attempts?: Array<{ method?: string; outcome?: string; score?: number; reason?: string }> };
}) {
  return {
    runId: result.id,
    ok: result.ok === true,
    status: result.status,
    action: result.action,
    stepId: result.stepId,
    version: result.version,
    matched: Boolean(result.match),
    dispatched: result.clickSent === true || result.status === "ACTION_SENT" || result.status === "VERIFIED",
    clickSent: result.clickSent === true,
    verified: result.status === "VERIFIED",
    match: result.match
      ? { method: result.match.method, score: result.match.score, x: result.match.x, y: result.match.y }
      : undefined,
    blockedReason: result.resolution?.blockedReason,
    attempts: (result.resolution?.attempts || []).slice(0, 6).map((attempt) => ({
      method: attempt.method,
      outcome: attempt.outcome,
      score: attempt.score,
      reason: attempt.reason,
    })),
    message: clip(result.message, 240),
  };
}

export async function saveEvidencePng(dir: string, png: Buffer, label: string) {
  await mkdir(dir, { recursive: true });
  const sha256 = createHash("sha256").update(png).digest("hex");
  const file = path.join(dir, `${label}-${sha256.slice(0, 12)}.png`);
  await writeFile(file, png);
  return { path: file, sha256, bytes: png.length };
}
