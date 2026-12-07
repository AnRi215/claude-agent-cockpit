import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentView } from "../../../shared/protocol";
import { useT } from "../i18n";
import { LANE_GAP, cellBox, gridCell, gridColumns, gridIndex } from "../layout";
import { withMotion } from "../transition";
import { AgentTile } from "./AgentTile";

interface Props {
  agents: AgentView[];
  colWidth: number;
  maxWidth?: number;
  rows?: number;
  expanded: ReadonlySet<string>;
  flash: ReadonlySet<string>;
  offset: number;
  onTogglePin: (id: string) => void;
  onClose: (id: string) => void;
  onMinimize: (id: string) => void;
  onReorder: (ids: string[]) => void;
}

interface Drag {
  id: string;
  source: "pinned" | "lane";
  title: string;
  from: number;
  to: number | null;
  dx: number;
  dy: number;
  x: number;
  y: number;
}

interface Press {
  id: string;
  source: "pinned" | "lane";
  title: string;
  index: number;
  grip: boolean;
  x: number;
  y: number;
  pointerId: number;
  timer: number;
}

const LONG_PRESS_MS = 350;
const PRESS_SLOP = 6;
const GRIP_SLOP = 5;
const PIN_INTENT = 24;
const UNPIN_AT = 0.6;
const TILE = '[data-testid="agent-tile"]';
const LANE = '[data-testid="agent-lane"]';

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return next;
  next.splice(Math.min(next.length, Math.max(0, to)), 0, item);
  return next;
}

function tileOf(id: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(TILE)].find((t) => t.dataset["agentId"] === id);
}

export function PinnedGroup({ agents, colWidth, maxWidth, rows = 1, expanded, flash, offset, onTogglePin, onClose, onMinimize, onReorder }: Props) {
  const t = useT();
  const elRef = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const origin = useRef({ x: 0, y: 0, left: 0, top: 0, height: 1, pointerId: -1 });
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const refocus = useRef<string | null>(null);
  const idsRef = useRef<string[]>([]);
  idsRef.current = agents.map((a) => a.id);
  const pitch = colWidth + LANE_GAP;
  const pitchRef = useRef(pitch);
  pitchRef.current = pitch;
  const actions = useRef({ onTogglePin, onReorder });
  actions.current = { onTogglePin, onReorder };

  const setDrag = (next: Drag | null) => {
    dragRef.current = next;
    setDragState(next);
  };

  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  const begin = (p: Press, x: number, y: number) => {
    press.current = null;
    clearTimeout(p.timer);
    const anchor = idsRef.current.length > 0 ? elRef.current : document.querySelector<HTMLElement>(LANE);
    const frame = anchor?.getBoundingClientRect();
    origin.current = { x: p.x, y: p.y, left: frame?.left ?? 0, top: frame?.top ?? 0, height: Math.max(1, frame?.height ?? 1), pointerId: p.pointerId };
    try {
      document.body.setPointerCapture(p.pointerId);
    } catch {
      origin.current.pointerId = -1;
    }
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("dragging");
    if (p.source === "lane") tileOf(p.id)?.setAttribute("data-dragging", "true");
    setDrag(place({ id: p.id, source: p.source, title: p.title, from: p.index, to: p.source === "pinned" ? p.index : null, dx: 0, dy: 0, x, y }, x, y));
  };

  const place = (cur: Drag, x: number, y: number): Drag => {
    const size = pitchRef.current;
    const count = idsRef.current.length;
    const dx = x - origin.current.x;
    const per = rowsRef.current;
    if (per > 1) {
      const dy = y - origin.current.y;
      const rel = (x - origin.current.left) / size;
      const down = (y - origin.current.top) / origin.current.height;
      const columns = gridColumns(count, per);
      if (cur.source === "pinned") {
        const to = rel > columns + 0.15 ? null : gridIndex(rel, down, count, per);
        return { ...cur, dx, dy, x, y, to };
      }
      const inside = rel < columns;
      const near = rel < columns + 0.5 && dx <= -PIN_INTENT;
      const to = rel > -1 && (inside || near) ? gridIndex(rel, down, count + 1, per) : null;
      return { ...cur, dx, dy, x, y, to };
    }
    if (cur.source === "pinned") {
      const slot = (cur.from * size + dx) / size;
      const to = slot > count - 1 + UNPIN_AT ? null : Math.min(count - 1, Math.max(0, Math.round(slot)));
      return { ...cur, dx, x, y, to };
    }
    const rel = x - origin.current.left;
    const inside = rel < count * size;
    const near = rel < count * size + size * 0.5 && dx <= -PIN_INTENT;
    const to = rel > -size && (inside || near) ? Math.min(count, Math.max(0, Math.round(rel / size))) : null;
    return { ...cur, dx, x, y, to };
  };

  const finish = (commit: boolean) => {
    const cur = dragRef.current;
    if (!cur) return;
    dragRef.current = null;
    if (origin.current.pointerId >= 0 && document.body.hasPointerCapture(origin.current.pointerId)) document.body.releasePointerCapture(origin.current.pointerId);
    document.documentElement.classList.remove("dragging");
    for (const el of document.querySelectorAll(`${TILE}[data-dragging]`)) el.removeAttribute("data-dragging");
    const swallow = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener("click", swallow, true);
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    const ids = idsRef.current;
    withMotion(() => {
      setDragState(null);
      if (!commit) return;
      if (cur.source === "pinned") {
        const from = ids.indexOf(cur.id);
        if (from < 0) return;
        if (cur.to === null) actions.current.onTogglePin(cur.id);
        else if (cur.to !== cur.from) actions.current.onReorder(moveItem(ids, from, cur.to));
      } else if (cur.to !== null && !ids.includes(cur.id)) {
        const next = [...ids];
        next.splice(cur.to, 0, cur.id);
        actions.current.onReorder(next);
      }
    });
  };

  const abort = () => (dragRef.current ? finish(false) : cancelPress());

  const handlers = useRef({ down: (_e: PointerEvent) => {}, move: (_e: PointerEvent) => {}, up: (_e: PointerEvent) => {}, cancel: (_e: PointerEvent) => {}, key: (_e: KeyboardEvent) => {}, abort: () => {} });
  handlers.current = {
    down: (e) => {
      if (e.button !== 0 || dragRef.current) return;
      const target = e.target as HTMLElement | null;
      if (!target?.closest || target.closest("button, a, select, input, textarea")) return;
      const tile = target.closest<HTMLElement>(TILE);
      const id = tile?.dataset["agentId"];
      if (!tile || !id) return;
      const index = idsRef.current.indexOf(id);
      const source = index >= 0 ? "pinned" : tile.closest(LANE) ? "lane" : null;
      const grip = target.closest(".tile-grip") !== null;
      if (!source || (source === "lane" && !grip)) return;
      cancelPress();
      const next: Press = { id, source, title: tile.getAttribute("aria-label") ?? "", index, grip, x: e.clientX, y: e.clientY, pointerId: e.pointerId, timer: 0 };
      if (source === "pinned") next.timer = window.setTimeout(() => begin(next, next.x, next.y), LONG_PRESS_MS);
      press.current = next;
    },
    move: (e) => {
      const cur = dragRef.current;
      if (e.pointerType === "mouse" && e.buttons === 0 && (cur || press.current)) {
        abort();
        return;
      }
      if (cur) {
        setDrag(place(cur, e.clientX, e.clientY));
        return;
      }
      const p = press.current;
      if (!p || p.pointerId !== e.pointerId) return;
      const moved = Math.hypot(e.clientX - p.x, e.clientY - p.y);
      if (p.grip && moved > GRIP_SLOP) begin(p, e.clientX, e.clientY);
      else if (!p.grip && moved > PRESS_SLOP) cancelPress();
    },
    up: () => (dragRef.current ? finish(true) : cancelPress()),
    cancel: abort,
    abort,
    key: (e) => {
      if (e.key !== "Escape" || !dragRef.current) return;
      e.stopPropagation();
      e.preventDefault();
      finish(false);
    }
  };

  useEffect(() => {
    const down = (e: PointerEvent) => handlers.current.down(e);
    const move = (e: PointerEvent) => handlers.current.move(e);
    const up = (e: PointerEvent) => handlers.current.up(e);
    const cancel = (e: PointerEvent) => handlers.current.cancel(e);
    const key = (e: KeyboardEvent) => handlers.current.key(e);
    const lost = () => handlers.current.abort();
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", lost);
    window.addEventListener("contextmenu", lost);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", lost);
      window.removeEventListener("contextmenu", lost);
      cancelPress();
      document.documentElement.classList.remove("dragging");
    };
  }, []);

  useLayoutEffect(() => {
    const id = refocus.current;
    if (!id) return;
    refocus.current = null;
    const tile = [...(elRef.current?.querySelectorAll<HTMLElement>(TILE) ?? [])].find((t) => t.dataset["agentId"] === id);
    tile?.focus();
  });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const id = (e.target as HTMLElement).closest<HTMLElement>(TILE)?.dataset["agentId"];
    const index = id ? idsRef.current.indexOf(id) : -1;
    if (!id || index < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const to = index + (e.key === "ArrowLeft" ? -1 : 1);
    if (to < 0 || to >= idsRef.current.length) return;
    refocus.current = id;
    const next = moveItem(idsRef.current, index, to);
    withMotion(() => onReorder(next));
  };

  if (agents.length === 0 && !drag) return null;

  const grid = rows > 1;
  const slotCount = drag && drag.source === "lane" ? agents.length + 1 : agents.length;
  const slotCell = drag && drag.to !== null ? gridCell(drag.to, slotCount, rows) : null;
  const slotBox = slotCell && grid ? cellBox(slotCell) : null;
  const groupStyle: React.CSSProperties = {};
  if (maxWidth !== undefined && agents.length > 0) groupStyle.maxWidth = maxWidth;
  if (grid && agents.length > 0) groupStyle.width = gridColumns(agents.length, rows) * pitch - LANE_GAP;

  return (
    <div
      className={`pinned-group${drag ? " is-dragging" : ""}${agents.length === 0 ? " pinned-empty" : ""}${grid ? " pinned-grid" : ""}`}
      ref={elRef}
      data-testid="pinned-group"
      data-order={idsRef.current.join(",")}
      data-dragging={drag ? drag.id : undefined}
      data-drop={drag ? (drag.to ?? "lane") : undefined}
      data-rows={rows}
      role="group"
      aria-label={t("pinned.label")}
      onKeyDown={onKeyDown}
      style={groupStyle}
    >
      {drag && drag.to !== null ? <div className="drop-slot" data-testid="drop-slot" aria-hidden="true" style={slotCell && slotBox ? { left: slotCell.col * pitch, width: colWidth, top: slotBox.top, height: slotBox.height, bottom: "auto" } : { left: drag.to * pitch, width: colWidth }} /> : null}
      {drag && drag.source === "lane" ? (
        <div className="drag-ghost" data-testid="drag-ghost" aria-hidden="true" style={{ left: drag.x + 14, top: drag.y + 12 }}>
          {drag.title}
        </div>
      ) : null}
      {agents.map((agent, i) => {
        let shift: string | undefined;
        const cell = gridCell(i, agents.length, rows);
        const at = grid ? cellBox(cell) : null;
        if (drag && grid) {
          if (agent.id === drag.id) shift = `translate(${drag.dx}px, ${drag.dy}px) scale(1.012)`;
        } else if (drag && drag.source === "pinned") {
          if (agent.id === drag.id) shift = `translateX(${drag.dx}px) scale(1.012)`;
          else if (drag.to === null) shift = i > drag.from ? `translateX(${-pitch}px)` : "translateX(0px)";
          else if (drag.from < drag.to && i > drag.from && i <= drag.to) shift = `translateX(${-pitch}px)`;
          else if (drag.to < drag.from && i >= drag.to && i < drag.from) shift = `translateX(${pitch}px)`;
          else shift = "translateX(0px)";
        } else if (drag) {
          shift = drag.to !== null && i >= drag.to ? `translateX(${pitch}px)` : "translateX(0px)";
        }
        return (
          <AgentTile
            key={agent.id}
            agent={agent}
            pinned
            expanded={expanded.has(agent.id)}
            leaving={false}
            flash={flash.has(agent.id)}
            lifted={drag?.id === agent.id}
            shift={shift}
            offset={offset}
            left={grid ? cell.col * pitch : undefined}
            top={at?.top}
            height={at?.height}
            width={colWidth}
            onTogglePin={onTogglePin}
            onClose={onClose}
            onMinimize={onMinimize}
          />
        );
      })}
    </div>
  );
}
