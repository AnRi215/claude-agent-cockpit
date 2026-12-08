import { useSyncExternalStore } from "react";
import type {
  AgentMeta,
  AgentView,
  BatchEvent,
  HelloEvent,
  QuotaEvent,
  SessionsEvent,
  SessionSummary,
  SnapshotEvent,
  SourceState,
  StreamLine
} from "../../shared/protocol";
import { FINISH_HOLD_MS, LEAVE_MS, isActiveStatus } from "./layout";
import { sameUsage } from "./quota";

export const FLUSH_INTERVAL_MS = 100;
const MASTER_MAX_LINES = 400;
const DEFAULT_AGENT_MAX_LINES = 120;

export interface CockpitState {
  version: number;
  online: boolean;
  hello: HelloEvent | null;
  source: SourceState | null;
  sessions: SessionSummary[];
  sessionsLastEventAt: number | null;
  sessionKey: string | null;
  summary: SessionSummary | null;
  master: AgentView | null;
  agents: AgentView[];
  finishedAt: ReadonlyMap<string, number>;
  clockOffset: number;
  manualKey: string | null;
  project: string | null;
  loaded: boolean;
  quota: QuotaEvent | null;
}

export interface CockpitStats {
  flushes: number;
  eventsReceived: number;
  lastFlushAt: number;
  lastEventAt: number;
}

declare global {
  interface Window {
    __cockpitStats?: CockpitStats;
  }
}

const stats: CockpitStats = { flushes: 0, eventsReceived: 0, lastFlushAt: 0, lastEventAt: 0 };
if (typeof window !== "undefined") window.__cockpitStats = stats;

let online = false;
let hello: HelloEvent | null = null;
let source: SourceState | null = null;
let sessions: SessionSummary[] = [];
let sessionsLastEventAt: number | null = null;
let sessionKey: string | null = null;
let summary: SessionSummary | null = null;
let master: AgentView | null = null;
let loaded = false;
let clockOffset = 0;
let quota: QuotaEvent | null = null;
const agentMap = new Map<string, AgentView>();
const finishedAt = new Map<string, number>();

let connectedKey: string | null = null;
let snapshotSeen = false;
let es: EventSource | null = null;

let manualKey: string | null = null;
let project: string | null = null;

let state: CockpitState = build(0);
const listeners = new Set<() => void>();
let dirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let version = 0;

function build(v: number): CockpitState {
  return {
    version: v,
    online,
    hello,
    source,
    sessions,
    sessionsLastEventAt,
    sessionKey,
    summary,
    master,
    agents: [...agentMap.values()].sort((a, b) => a.order - b.order),
    finishedAt: new Map(finishedAt),
    clockOffset,
    manualKey,
    project,
    loaded,
    quota
  };
}

function flush(): void {
  flushTimer = null;
  if (!dirty) return;
  dirty = false;
  version += 1;
  state = build(version);
  stats.flushes += 1;
  stats.lastFlushAt = Date.now();
  for (const l of listeners) l();
}

function markDirty(): void {
  dirty = true;
  if (flushTimer !== null) return;
  const wait = Math.max(0, FLUSH_INTERVAL_MS - (Date.now() - stats.lastFlushAt));
  flushTimer = setTimeout(flush, wait);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getState(): CockpitState {
  return state;
}

export function useCockpit(): CockpitState {
  return useSyncExternalStore(subscribe, getState);
}

function agentMaxLines(): number {
  return hello?.maxLinesPerAgent ?? DEFAULT_AGENT_MAX_LINES;
}

function trimLines(lines: StreamLine[], max: number): StreamLine[] {
  return lines.length > max ? lines.slice(lines.length - max) : lines;
}

function appendLines(view: AgentView, incoming: StreamLine[], max: number): AgentView {
  const last = view.lines.length > 0 ? (view.lines[view.lines.length - 1]?.seq ?? -1) : -1;
  const fresh = incoming.filter((l) => l.seq > last);
  if (fresh.length === 0) return view;
  return { ...view, lines: trimLines(view.lines.concat(fresh), max) };
}

function sameMeta(a: AgentMeta, b: AgentMeta): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (k === "lines") continue;
    if (k === "usage") {
      if (!sameUsage(a.usage, b.usage)) return false;
      continue;
    }
    if ((a as unknown as Record<string, unknown>)[k] !== (b as unknown as Record<string, unknown>)[k]) return false;
  }
  return true;
}

function mergeMeta(existing: AgentView | undefined, meta: AgentMeta): AgentView {
  if (!existing) return { ...meta, lines: [] };
  if (sameMeta(existing, meta)) return existing;
  return { ...meta, lines: existing.lines };
}

function noteFinish(prev: AgentView | undefined, next: AgentView): void {
  if (!prev || next.id === "master") return;
  if (isActiveStatus(prev.status) && !isActiveStatus(next.status)) {
    finishedAt.set(next.id, Date.now());
    setTimeout(markDirty, FINISH_HOLD_MS + 60);
    setTimeout(markDirty, FINISH_HOLD_MS - LEAVE_MS + 10);
  } else if (!isActiveStatus(prev.status) && isActiveStatus(next.status)) {
    finishedAt.delete(next.id);
  }
}

function applyMeta(meta: AgentMeta): void {
  if (meta.role === "master" || meta.id === "master") {
    master = mergeMeta(master ?? undefined, meta);
    return;
  }
  const prev = agentMap.get(meta.id);
  const next = mergeMeta(prev, meta);
  if (next !== prev) {
    noteFinish(prev, next);
    agentMap.set(meta.id, next);
  }
}

function resetSession(): void {
  agentMap.clear();
  finishedAt.clear();
  master = null;
  summary = null;
  sessionKey = null;
  loaded = false;
}

function onHello(data: HelloEvent): void {
  hello = data;
  clockOffset = data.serverTime - Date.now();
  quota = data.quota ?? null;
}

function onQuota(data: QuotaEvent | null): void {
  quota = data;
}

function onSessions(data: SessionsEvent): void {
  source = data.source;
  sessions = data.sessions;
  sessionsLastEventAt = data.lastEventAt ?? null;
  reconcile();
}

function onSnapshot(data: SnapshotEvent): void {
  resetSession();
  snapshotSeen = true;
  loaded = true;
  if (data.sessionKey !== null) connectedKey = data.sessionKey;
  sessionKey = data.sessionKey;
  if (data.detail) {
    summary = data.detail.summary;
    master = { ...data.detail.master, lines: trimLines(data.detail.master.lines, MASTER_MAX_LINES) };
    for (const a of data.detail.agents) {
      agentMap.set(a.id, { ...a, lines: trimLines(a.lines, agentMaxLines()) });
    }
  }
  reconcile();
}

function onBatch(data: BatchEvent): void {
  if (data.sessionKey !== sessionKey) return;
  if (data.sessionRemoved) {
    resetSession();
    loaded = true;
    sessionKey = data.sessionKey;
    return;
  }
  if (data.summary) summary = data.summary;
  for (const meta of data.agents) applyMeta(meta);
  for (const append of data.lines) {
    if (append.agentId === "master") {
      if (master) master = appendLines(master, append.lines, MASTER_MAX_LINES);
      continue;
    }
    const view = agentMap.get(append.agentId);
    if (view) agentMap.set(append.agentId, appendLines(view, append.lines, agentMaxLines()));
  }
  for (const id of data.removedAgentIds) {
    agentMap.delete(id);
    finishedAt.delete(id);
  }
}

function connect(key: string | null): void {
  if (es) es.close();
  resetSession();
  connectedKey = key;
  snapshotSeen = false;
  const url = key ? `/api/stream?session=${encodeURIComponent(key)}` : "/api/stream";
  const stream = new EventSource(url);
  es = stream;
  stream.onopen = () => {
    online = true;
    markDirty();
  };
  stream.onerror = () => {
    online = false;
    markDirty();
  };
  const handlers: Record<string, (data: never) => void> = {
    hello: onHello as (data: never) => void,
    sessions: onSessions as (data: never) => void,
    snapshot: onSnapshot as (data: never) => void,
    batch: onBatch as (data: never) => void,
    quota: onQuota as (data: never) => void
  };
  for (const name of Object.keys(handlers)) {
    stream.addEventListener(name, (ev) => {
      if (es !== stream) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse((ev as MessageEvent<string>).data);
      } catch {
        return;
      }
      stats.eventsReceived += 1;
      stats.lastEventAt = Date.now();
      online = true;
      handlers[name]?.(parsed as never);
      markDirty();
    });
  }
  markDirty();
}

export function visibleSessions(all: readonly SessionSummary[], projectKey: string | null): SessionSummary[] {
  return projectKey ? all.filter((s) => s.projectKey === projectKey) : [...all];
}

function promptRank(s: SessionSummary): number {
  return s.lastPromptAt ?? s.lastActivityAt ?? 0;
}

export function pickAutoSession(list: readonly SessionSummary[], currentKey: string | null): SessionSummary | undefined {
  let best: SessionSummary | undefined;
  for (const s of list) {
    if (!best || promptRank(s) > promptRank(best)) best = s;
  }
  const current = currentKey === null ? undefined : list.find((s) => s.key === currentKey);
  if (!current || !best) return best;
  return promptRank(best) > promptRank(current) ? best : current;
}

export function newestActive(list: readonly SessionSummary[]): SessionSummary | undefined {
  return pickAutoSession(list, null);
}

function reconcile(): void {
  const want = manualKey ?? pickAutoSession(visibleSessions(sessions, project), connectedKey)?.key ?? null;
  if (want && want !== connectedKey && (manualKey !== null || snapshotSeen)) connect(want);
}

function readHash(): void {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  manualKey = params.get("s") || null;
  project = params.get("p") || null;
}

function writeHash(): void {
  const params = new URLSearchParams();
  if (manualKey) params.set("s", manualKey);
  if (project) params.set("p", project);
  const text = params.toString();
  history.replaceState(null, "", text ? `#${text}` : location.pathname + location.search);
}

export function selectSession(key: string | null): void {
  manualKey = key;
  writeHash();
  reconcile();
  markDirty();
}

export function selectProject(key: string | null): void {
  project = key;
  if (manualKey) {
    const match = sessions.find((s) => s.key === manualKey);
    if (key && match && match.projectKey !== key) manualKey = null;
  }
  writeHash();
  reconcile();
  markDirty();
}

let started = false;

export function startCockpit(): void {
  if (started) return;
  started = true;
  readHash();
  window.addEventListener("hashchange", () => {
    readHash();
    reconcile();
    markDirty();
  });
  connect(manualKey);
}
