import type { AgentMeta, AgentStatus } from "../../shared/protocol";

export const FINISH_HOLD_MS = 4000;
export const LEAVE_MS = 600;
export const STRIP_ROW_HEIGHT = 30;
export const STRIP_MIN_WIDTH = 260;
export const LANE_GAP = 6;
export const LANE_OVERSCAN = 3;
export const TILE_MAX_LINES = 80;

export type LayoutAgent = Pick<AgentMeta, "id" | "order" | "status" | "lastActivityAt">;

export function isActiveStatus(status: AgentStatus): boolean {
  return status === "queued" || status === "running" || status === "waiting" || status === "unknown";
}

export interface LayoutInput {
  agents: readonly LayoutAgent[];
  pinned: readonly string[];
  expanded: ReadonlySet<string>;
  holding: ReadonlySet<string>;
  minimized?: ReadonlySet<string>;
}

export interface LayoutResult {
  pinnedIds: string[];
  laneIds: string[];
  dockIds: string[];
  finishedIds: string[];
  activeCount: number;
}

export function computeLayout(input: LayoutInput): LayoutResult {
  const ordered = [...input.agents].sort((a, b) => a.order - b.order);
  const known = new Set(ordered.map((a) => a.id));
  const pinnedIds = input.pinned.filter((id, i) => known.has(id) && input.pinned.indexOf(id) === i);
  const pinnedSet = new Set(pinnedIds);
  const laneIds: string[] = [];
  const dockIds: string[] = [];
  const finishedIds: string[] = [];
  let activeCount = 0;
  for (const agent of ordered) {
    const active = isActiveStatus(agent.status);
    if (active) activeCount += 1;
    if (pinnedSet.has(agent.id)) continue;
    if (active && input.minimized?.has(agent.id)) dockIds.push(agent.id);
    else if (active || input.expanded.has(agent.id) || input.holding.has(agent.id)) laneIds.push(agent.id);
    else finishedIds.push(agent.id);
  }
  return { pinnedIds, laneIds, dockIds, finishedIds, activeCount };
}

export interface LaneInput {
  count: number;
  scrollLeft: number;
  viewportWidth: number;
  colWidth: number;
  gap?: number;
  overscan?: number;
}

export interface LaneWindow {
  startIndex: number;
  endIndex: number;
  totalWidth: number;
  scrollWidth: number;
  firstVisible: number;
  lastVisible: number;
  pitch: number;
}

export function laneWindow(input: LaneInput): LaneWindow {
  const gap = input.gap ?? LANE_GAP;
  const overscan = input.overscan ?? LANE_OVERSCAN;
  const pitch = input.colWidth + gap;
  const count = Math.max(0, input.count);
  if (count === 0 || pitch <= 0) return { startIndex: 0, endIndex: 0, totalWidth: 0, scrollWidth: 0, firstVisible: 0, lastVisible: -1, pitch };
  const totalWidth = count * pitch - gap;
  const excess = totalWidth - input.viewportWidth;
  const maxLeft = excess > 0.5 ? Math.min(count - 1, Math.ceil(excess / pitch - 0.001)) * pitch : 0;
  const scrollWidth = maxLeft > 0 ? maxLeft + input.viewportWidth : totalWidth;
  const left = Math.max(0, Math.min(input.scrollLeft, maxLeft));
  const firstVisible = Math.min(count - 1, Math.floor((left + pitch * 0.5) / pitch));
  const lastVisible = Math.max(firstVisible, Math.min(count - 1, Math.floor((left + input.viewportWidth - pitch * 0.5) / pitch)));
  const startIndex = Math.max(0, Math.floor(left / pitch) - overscan);
  const endIndex = Math.min(count, Math.ceil((left + input.viewportWidth) / pitch) + overscan);
  return { startIndex, endIndex, totalWidth, scrollWidth, firstVisible, lastVisible, pitch };
}

export interface VirtualInput {
  count: number;
  width: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight?: number;
  minColWidth?: number;
  overscan?: number;
}

export interface VirtualWindow {
  cols: number;
  rows: number;
  totalHeight: number;
  startIndex: number;
  endIndex: number;
  rowHeight: number;
  colWidth: number;
}

export function virtualWindow(input: VirtualInput): VirtualWindow {
  const rowHeight = input.rowHeight ?? STRIP_ROW_HEIGHT;
  const minColWidth = input.minColWidth ?? STRIP_MIN_WIDTH;
  const overscan = input.overscan ?? 3;
  const cols = Math.max(1, Math.floor(input.width / minColWidth));
  const rows = Math.ceil(input.count / cols);
  const totalHeight = rows * rowHeight;
  const firstRow = Math.max(0, Math.floor(input.scrollTop / rowHeight) - overscan);
  const lastRow = Math.min(rows, Math.ceil((input.scrollTop + input.viewportHeight) / rowHeight) + overscan);
  const startIndex = Math.min(input.count, firstRow * cols);
  const endIndex = Math.min(input.count, Math.max(startIndex, lastRow * cols));
  return { cols, rows, totalHeight, startIndex, endIndex, rowHeight, colWidth: input.width / cols };
}

export const DRAWER_TAB_HEIGHT = 20;
export const DRAWER_ROW_PITCH = 44;
export const DRAWER_CARD_HEIGHT = DRAWER_ROW_PITCH + DRAWER_TAB_HEIGHT;
export const DRAWER_CARD_MIN_WIDTH = 232;
export const DRAWER_GAP = 6;
export const PAGE_PAD = 6;
export const DOCK_WIDTH = 30;
export const MASTER_RAIL_WIDTH = 30;
export const DRAWER_PAD_TOP = 5;
export const DRAWER_MAX_ROWS = 2;

export interface DrawerInput {
  count: number;
  width: number;
  minCardWidth?: number;
  gap?: number;
  expanded: boolean;
  maxRows?: number;
}

export interface DrawerLayout {
  cols: number;
  visibleCount: number;
  hiddenCount: number;
  showMore: boolean;
  rows: number;
}

export interface CardGrid {
  cols: number;
  cardWidth: number;
  unit: number;
  width: number;
}

export function cardGrid(viewportWidth: number, minCardWidth: number = DRAWER_CARD_MIN_WIDTH, gap: number = DRAWER_GAP): CardGrid {
  const width = Math.max(0, viewportWidth - 2 * PAGE_PAD);
  const cols = Math.max(1, Math.floor((width + gap) / (minCardWidth + gap)));
  const unit = (width + gap) / cols;
  return { cols, cardWidth: unit - gap, unit, width };
}

export interface ColumnWidths {
  unit: number;
  masterWidth: number;
  colWidth: number;
  laneWidth: number;
  pinnedMax: number;
  overflow: boolean;
}

export function columnWidths(count: number, viewportWidth: number, withMaster: boolean = true, reserved: number = 0, pinned: number = 0): ColumnWidths {
  const grid = cardGrid(viewportWidth);
  const gap = DRAWER_GAP;
  const unit = grid.unit;
  const masterWidth = Math.min((grid.cols === 2 ? 1 : 2) * unit - gap, grid.width);
  const laneWidth = Math.max(0, (withMaster ? grid.width - masterWidth - gap : grid.width) - (reserved > 0 ? reserved + gap : 0));
  const minCol = Math.max(0, Math.min(2 * unit - gap, laneWidth));
  const n = Math.max(0, Math.floor(count));
  const fitWidth = n > 0 ? (laneWidth - (n - 1) * gap) / n : laneWidth;
  const relaxed = reserved > 0 && n > 0 ? minCol - (reserved + gap) / n : minCol;
  let colWidth = fitWidth < minCol && fitWidth >= relaxed - 0.01 ? Math.max(0, fitWidth) : Math.max(minCol, fitWidth);
  const pins = Math.max(0, Math.min(n, Math.floor(pinned)));
  const laneColumns = n - pins;
  let pinnedMax = laneWidth;
  if (pins > 0) {
    const need = pins + (laneColumns > 0 ? 1 : 0);
    if (need * (colWidth + gap) - gap > laneWidth + 0.5) {
      const floor = Math.max(0, Math.min(unit - gap, laneWidth));
      colWidth = Math.max(floor, (laneWidth - (need - 1) * gap) / need);
    }
    if (laneColumns > 0) pinnedMax = Math.max(0, laneWidth - colWidth - gap);
  }
  return { unit, masterWidth, colWidth, laneWidth, pinnedMax, overflow: n * (colWidth + gap) - gap > laneWidth + 0.5 };
}

export function drawerLayout(input: DrawerInput): DrawerLayout {
  const minCardWidth = input.minCardWidth ?? DRAWER_CARD_MIN_WIDTH;
  const gap = input.gap ?? DRAWER_GAP;
  const maxRows = input.maxRows ?? DRAWER_MAX_ROWS;
  const count = Math.max(0, input.count);
  const cols = Math.max(1, Math.floor((input.width + gap) / (minCardWidth + gap)));
  if (count === 0) return { cols, visibleCount: 0, hiddenCount: 0, showMore: false, rows: 0 };
  const capacity = cols * maxRows;
  if (input.expanded || count <= capacity) {
    return { cols, visibleCount: count, hiddenCount: 0, showMore: false, rows: Math.ceil(count / cols) };
  }
  const visibleCount = capacity - 1;
  return { cols, visibleCount, hiddenCount: count - visibleCount, showMore: true, rows: maxRows };
}

export function drawerCanvasHeight(rows: number): number {
  return rows <= 0 ? 0 : (rows - 1) * DRAWER_ROW_PITCH + DRAWER_CARD_HEIGHT;
}

export function drawerOpenHeight(rows: number, available: number): number {
  const full = drawerCanvasHeight(rows);
  if (full <= available) return full;
  return Math.max(1, Math.floor(available / DRAWER_ROW_PITCH)) * DRAWER_ROW_PITCH;
}

export type ViewRows = 1 | 2 | 3;
export const MASTER_WIDE_HOLD_MS = 1200;
export const MASTER_WIDE_MS = 320;

export interface GridCell {
  col: number;
  row: number;
  rows: number;
}

export const ROWS_HOLD_MS = 4000;

export function usefulRows(pinned: number, lane: number, fits: (columns: number, pinnedColumns: number) => boolean, max: number = 3): ViewRows {
  let rows = 1;
  while (rows < max && !fits(gridColumns(pinned, rows) + gridColumns(lane, rows), gridColumns(pinned, rows))) rows += 1;
  return rows as ViewRows;
}

export function effectiveRows(preferred: ViewRows, useful: ViewRows): ViewRows {
  return Math.max(1, Math.min(preferred, useful)) as ViewRows;
}

export function cycleRows(shown: ViewRows, useful: ViewRows): ViewRows | null {
  if (useful <= 1) return null;
  return shown >= useful ? 1 : ((shown + 1) as ViewRows);
}

export function gridColumns(count: number, rows: number): number {
  return count <= 0 ? 0 : Math.ceil(count / Math.max(1, rows));
}

export function gridCell(index: number, count: number, rows: number): GridCell {
  const per = Math.max(1, Math.floor(rows));
  const col = Math.floor(index / per);
  return { col, row: index - col * per, rows: Math.max(1, Math.min(per, count - col * per)) };
}

export function gridIndex(x: number, y: number, count: number, rows: number): number {
  if (count <= 0) return 0;
  const per = Math.max(1, Math.floor(rows));
  const col = Math.min(gridColumns(count, per) - 1, Math.max(0, Math.floor(x)));
  const inCol = Math.max(1, Math.min(per, count - col * per));
  const row = Math.min(inCol - 1, Math.max(0, Math.floor(y * inCol)));
  return Math.min(count - 1, col * per + row);
}

export function cellBox(cell: GridCell, gap: number = LANE_GAP): { top: string; height: string } {
  if (cell.rows <= 1) return { top: "0px", height: "100%" };
  return { top: `calc((100% + ${gap}px) * ${cell.row} / ${cell.rows})`, height: `calc((100% - ${(cell.rows - 1) * gap}px) / ${cell.rows})` };
}

export function wideMasterWidth(viewportWidth: number): number {
  return Math.max(0, (cardGrid(viewportWidth).width - DRAWER_GAP) / 2);
}

export const MOVE_MS = 300;
export const ENTER_MS = 260;
export const ORDER_SAMPLE_MS = 2500;
export const ORDER_INTERVAL_MS = 10_000;
export const ORDER_HOLD_MS = 9000;
export const ORDER_REST_MS = 20_000;
export const ORDER_FLASH_MS = 1400;
export const ORDER_PATIENCE_MS = 8000;
export const ORDER_MARGIN = 10;
export const ACTIVITY_HALF_LIFE_MS = 45_000;

export type ScoreAgent = Pick<AgentMeta, "id" | "order" | "status" | "model" | "lineCount" | "toolCount" | "lastActivityAt" | "currentAction">;

export interface ScoreContext {
  rates: ReadonlyMap<string, number>;
  modelBias: ReadonlyMap<string, number>;
}

const STATUS_BASE: Record<AgentStatus, number> = { running: 300, waiting: 200, queued: 100, unknown: 0, done: 0, failed: 0 };
const WRITING_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit|Bash)\b/;

export function modelTier(model: string | undefined): number {
  const m = (model ?? "").toLowerCase();
  if (m.includes("fable")) return 4;
  if (m.includes("opus")) return 3;
  if (m.includes("sonnet")) return 2;
  if (m.includes("haiku")) return 1;
  return 0;
}

export function modelBias(agents: ReadonlyArray<Pick<AgentMeta, "id" | "model">>): Map<string, number> {
  const tiers = [...new Set(agents.map((a) => modelTier(a.model)))].sort((a, b) => a - b);
  const out = new Map<string, number>();
  for (const a of agents) out.set(a.id, tiers.length <= 1 ? 0 : tiers.indexOf(modelTier(a.model)) / (tiers.length - 1));
  return out;
}

export function decayRate(previous: number, added: number, elapsedMs: number, halfLifeMs: number = ACTIVITY_HALF_LIFE_MS): number {
  return previous * Math.pow(0.5, Math.max(0, elapsedMs) / halfLifeMs) + Math.max(0, added);
}

export function laneScore(agent: ScoreAgent, now: number, context: ScoreContext): number {
  const base = STATUS_BASE[agent.status];
  const hasOutput = agent.lineCount > 0 || agent.toolCount > 0;
  if (!hasOutput) return base;
  const rate = context.rates.get(agent.id) ?? 0;
  const age = Math.max(0, now - (agent.lastActivityAt ?? 0));
  const activity = 55 * (1 - Math.exp(-rate / 6)) + 20 * Math.pow(0.5, age / ACTIVITY_HALF_LIFE_MS);
  const model = 12 * (context.modelBias.get(agent.id) ?? 0);
  const tool = agent.currentAction && WRITING_TOOLS.test(agent.currentAction) ? 4 : 0;
  return base + 1 + activity + model + tool;
}

export interface OrderInput {
  ids: readonly string[];
  scores: ReadonlyMap<string, number>;
  previous: readonly string[];
  advantage: ReadonlyMap<string, number>;
  now: number;
  locked?: ReadonlySet<string>;
  front?: readonly string[];
  margin?: number;
  holdMs?: number;
  patienceMs?: number;
  reorder?: boolean;
}

export interface OrderResult {
  order: string[];
  advantage: Map<string, number>;
  moved: string[];
}

export function orderLane(input: OrderInput): OrderResult {
  const margin = input.margin ?? ORDER_MARGIN;
  const holdMs = input.holdMs ?? ORDER_HOLD_MS;
  const present = new Set(input.ids);
  const score = (id: string) => input.scores.get(id) ?? 0;
  const natural = new Map(input.ids.map((id, i) => [id, i]));
  const front = (input.front ?? []).filter((id) => present.has(id));
  const frontSet = new Set(front);
  const locked = input.locked ?? new Set<string>();
  const rest = input.previous.filter((id) => present.has(id) && !frontSet.has(id));
  const known = new Set(rest);
  const fresh = input.ids.filter((id) => !known.has(id) && !frontSet.has(id)).sort((a, b) => score(b) - score(a) || (natural.get(a) ?? 0) - (natural.get(b) ?? 0));
  for (const id of fresh) {
    const at = rest.findIndex((other) => !locked.has(other) && score(other) < score(id));
    if (at < 0) rest.push(id);
    else rest.splice(at, 0, id);
  }
  const advantage = new Map<string, number>();
  for (let i = 0; i < rest.length; i++) {
    for (let j = i + 1; j < rest.length; j++) {
      const ahead = rest[i] as string;
      const behind = rest[j] as string;
      if (score(behind) > score(ahead) + margin) {
        const key = `${behind}>${ahead}`;
        advantage.set(key, input.advantage.get(key) ?? input.now);
      }
    }
  }
  if (input.reorder === false) return { order: [...front, ...rest], advantage, moved: [] };
  const earned = (behind: string, ahead: string) => {
    const since = advantage.get(`${behind}>${ahead}`);
    return since !== undefined && input.now - since >= holdMs;
  };
  const slots: number[] = [];
  for (let i = 0; i < rest.length; i++) if (!locked.has(rest[i] as string)) slots.push(i);
  const free = slots.map((i) => rest[i] as string);
  const patienceMs = input.patienceMs ?? ORDER_PATIENCE_MS;
  let pending = false;
  let oldest = 0;
  for (let i = 0; i < free.length; i++) {
    for (let j = i + 1; j < free.length; j++) {
      const since = advantage.get(`${free[j]}>${free[i]}`);
      if (since === undefined) continue;
      const age = input.now - since;
      if (age < holdMs) pending = true;
      else oldest = Math.max(oldest, age);
    }
  }
  if (pending && oldest < holdMs + patienceMs) return { order: [...front, ...rest], advantage, moved: [] };
  for (let pass = 0; pass < free.length; pass++) {
    let swapped = false;
    for (let i = 0; i + 1 < free.length; i++) {
      const ahead = free[i] as string;
      const behind = free[i + 1] as string;
      if (earned(behind, ahead)) {
        free[i] = behind;
        free[i + 1] = ahead;
        swapped = true;
      }
    }
    if (!swapped) break;
  }
  const moved: string[] = [];
  slots.forEach((slot, i) => {
    const id = free[i] as string;
    if (rest[slot] !== id) moved.push(id);
    rest[slot] = id;
  });
  return { order: [...front, ...rest], advantage, moved };
}

export function mergeOrder(previousAll: readonly string[], nextPresent: readonly string[], alive: ReadonlySet<string>): string[] {
  const present = new Set(nextPresent);
  const out = [...nextPresent];
  let anchor: string | null = null;
  for (const id of previousAll) {
    if (present.has(id)) {
      anchor = id;
      continue;
    }
    if (!alive.has(id)) continue;
    const at: number = anchor === null ? 0 : out.indexOf(anchor) + 1;
    out.splice(at, 0, id);
    anchor = id;
  }
  return out;
}

export function applyOrder(ids: readonly string[], order: readonly string[]): string[] {
  const present = new Set(ids);
  const placed = order.filter((id) => present.has(id));
  const seen = new Set(placed);
  return [...placed, ...ids.filter((id) => !seen.has(id))];
}

export interface FinishedItem {
  id: string;
  order: number;
  endedAt?: number;
  lastActivityAt?: number;
}

export function finishTime(item: FinishedItem, finishedAt?: ReadonlyMap<string, number>): number {
  return item.endedAt ?? finishedAt?.get(item.id) ?? item.lastActivityAt ?? 0;
}

export function finishedOrder<T extends FinishedItem>(items: readonly T[], finishedAt?: ReadonlyMap<string, number>): T[] {
  return items
    .map((item) => ({ item, at: finishTime(item, finishedAt) }))
    .sort((a, b) => b.at - a.at || b.item.order - a.item.order || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
    .map((entry) => entry.item);
}

export type CardMoveKind = "enter" | "slide" | "wrap" | "unstack";

export interface CardMove {
  id: string;
  from: number | null;
  to: number;
  kind: CardMoveKind;
}

export interface CardMoves {
  moves: CardMove[];
  stacked: { id: string; from: number }[];
  entered: number;
}

export function drawerMoves(prev: readonly string[], next: readonly string[], cols: number, prevVisible: number, nextVisible: number): CardMoves {
  const before = new Map<string, number>();
  prev.forEach((id, i) => before.set(id, i));
  const width = Math.max(1, cols);
  const moves: CardMove[] = [];
  const stacked: { id: string; from: number }[] = [];
  let entered = 0;
  next.forEach((id, to) => {
    const from = before.get(id);
    if (to >= nextVisible) {
      if (from !== undefined && from < prevVisible) stacked.push({ id, from });
      return;
    }
    if (from === undefined) {
      entered += 1;
      moves.push({ id, from: null, to, kind: "enter" });
    } else if (from >= prevVisible) moves.push({ id, from, to, kind: "unstack" });
    else if (from !== to) moves.push({ id, from, to, kind: Math.floor(from / width) === Math.floor(to / width) ? "slide" : "wrap" });
  });
  return { moves, stacked, entered };
}
