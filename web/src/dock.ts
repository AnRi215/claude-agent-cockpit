import type { AgentStatus } from "../../shared/protocol";

export const DOCK_TAB_MIN = 210;
export const DOCK_GAP = 4;
export const DOCK_PAD_TOP = 9;
export const DOCK_MORE_HEIGHT = 88;
export const DOCK_MARGIN = 12;
export const DOCK_ACTIVITY_HALF_LIFE_MS = 60_000;
export const DOCK_START_HALF_LIFE_MS = 600_000;
export const DOCK_ANIM_MS = 160;

const KEEP_SCORE = 1000;
const ACTIVITY_WEIGHT = 60;
const START_WEIGHT = 20;
const STALE_PENALTY = 100;

export interface DockEntry {
  id: string;
  status: AgentStatus;
  keep: boolean;
  startedAt?: number | undefined;
  lastActivityAt?: number | undefined;
}

export interface DockFit {
  capacity: number;
  overflow: boolean;
}

export interface DockRanking {
  visible: string[];
  hidden: string[];
}

export function formatShortDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  if (total < 3600) return `${Math.floor(total / 60)}m`;
  if (total < 360_000) return `${Math.floor(total / 3600)}h`;
  return `${Math.floor(total / 86_400)}d`;
}

function recency(at: number | undefined, now: number, halfLifeMs: number): number {
  if (at === undefined) return 0;
  return Math.pow(0.5, Math.max(0, now - at) / halfLifeMs);
}

export function dockScore(entry: DockEntry, now: number): number {
  const base = recency(entry.lastActivityAt, now, DOCK_ACTIVITY_HALF_LIFE_MS) * ACTIVITY_WEIGHT + recency(entry.startedAt, now, DOCK_START_HALF_LIFE_MS) * START_WEIGHT;
  return base + (entry.keep ? KEEP_SCORE : 0) - (entry.status === "unknown" ? STALE_PENALTY : 0);
}

export function dockFit(height: number, count: number): DockFit {
  const pitch = DOCK_TAB_MIN + DOCK_GAP;
  const room = Math.max(0, height - DOCK_PAD_TOP);
  if (height <= 0 || count <= Math.floor((room + DOCK_GAP) / pitch)) return { capacity: count, overflow: false };
  return { capacity: Math.max(1, Math.floor((room - DOCK_MORE_HEIGHT) / pitch)), overflow: true };
}

function staticOrder(a: DockEntry, b: DockEntry): number {
  const stale = Number(a.status === "unknown") - Number(b.status === "unknown");
  if (stale !== 0) return stale;
  const started = (b.startedAt ?? 0) - (a.startedAt ?? 0);
  return started !== 0 ? started : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function rankDock(entries: readonly DockEntry[], previous: readonly string[], capacity: number, now: number, margin: number = DOCK_MARGIN): DockRanking {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const score = new Map(entries.map((e) => [e.id, dockScore(e, now)]));
  const scoreOf = (id: string) => score.get(id) ?? 0;
  const keeps = (id: string) => byId.get(id)?.keep === true;
  const better = (a: string, b: string) => scoreOf(b) - scoreOf(a) || staticOrder(byId.get(a) as DockEntry, byId.get(b) as DockEntry);

  const visible = previous.filter((id) => byId.has(id));
  const shown = new Set(visible);
  const weakest = (): number => {
    let at = -1;
    for (let i = 0; i < visible.length; i += 1) {
      const id = visible[i] as string;
      if (keeps(id)) continue;
      if (at < 0 || better(visible[at] as string, id) < 0) at = i;
    }
    return at;
  };
  while (visible.length > capacity) {
    const at = weakest();
    if (at < 0) break;
    shown.delete(visible[at] as string);
    visible.splice(at, 1);
  }
  const waiting = entries
    .map((e) => e.id)
    .filter((id) => !shown.has(id))
    .sort(better);
  for (const id of waiting) {
    if (visible.length < capacity) {
      visible.push(id);
      shown.add(id);
      continue;
    }
    const at = weakest();
    if (at < 0) {
      if (!keeps(id)) break;
      visible.push(id);
      shown.add(id);
      continue;
    }
    const out = visible[at] as string;
    if (!keeps(id) && scoreOf(id) <= scoreOf(out) + margin) break;
    shown.delete(out);
    visible[at] = id;
    shown.add(id);
  }
  const hidden = entries
    .filter((e) => !shown.has(e.id))
    .sort(staticOrder)
    .map((e) => e.id);
  return { visible, hidden };
}
