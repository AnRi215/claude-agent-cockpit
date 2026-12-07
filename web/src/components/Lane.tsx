import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { AgentView } from "../../../shared/protocol";
import { useT } from "../i18n";
import { LANE_GAP, cellBox, gridCell, gridColumns, laneWindow } from "../layout";
import { motionOff } from "../transition";
import { AgentTile } from "./AgentTile";

export interface LaneHandle {
  reveal: (id: string, instant: boolean) => void;
  scrolledIds: () => string[];
}

interface Props {
  agents: AgentView[];
  colWidth: number;
  rows?: number;
  expanded: ReadonlySet<string>;
  leaving: ReadonlySet<string>;
  flash: ReadonlySet<string>;
  offset: number;
  emptyText: string;
  onTogglePin: (id: string) => void;
  onClose: (id: string) => void;
  onMinimize: (id: string) => void;
  ref?: Ref<LaneHandle>;
}

const GLIDE_MS = 400;
const CHASE_MS = 70;
const SETTLE_MS = 120;

export function Lane({ agents, colWidth, rows = 1, expanded, leaving, flash, offset, emptyText, onTogglePin, onClose, onMinimize, ref }: Props) {
  const t = useT();
  const elRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ left: 0, width: 1200 });
  const columns = gridColumns(agents.length, rows);
  const win = laneWindow({ count: columns, scrollLeft: box.left, viewportWidth: box.width, colWidth });
  const latest = useRef({ agents, win, width: box.width, colWidth, rows });
  latest.current = { agents, win, width: box.width, colWidth, rows };
  const motion = useRef({ raf: 0, busy: false, goal: 0, settle: 0, set: 0 });
  const arranged = useRef({ count: columns, colWidth, width: box.width });

  const put = (el: HTMLDivElement, value: number) => {
    el.scrollLeft = value;
    motion.current.set = el.scrollLeft;
  };

  const limit = () => {
    const el = elRef.current;
    return el ? Math.max(0, el.scrollWidth - el.clientWidth) : 0;
  };

  const snapOf = (x: number) => {
    const max = limit();
    const pitch = Math.max(1, latest.current.win.pitch);
    return Math.min(max, Math.max(0, Math.round(x / pitch) * pitch));
  };

  const stop = () => {
    const m = motion.current;
    cancelAnimationFrame(m.raf);
    clearTimeout(m.settle);
    m.busy = false;
  };

  const glide = (to: number) => {
    const el = elRef.current;
    if (!el) return;
    const m = motion.current;
    stop();
    const target = Math.min(limit(), Math.max(0, to));
    const from = el.scrollLeft;
    m.goal = target;
    if (motionOff() || Math.abs(target - from) < 1) {
      el.scrollLeft = target;
      return;
    }
    m.busy = true;
    m.set = from;
    const started = performance.now();
    const frame = (t: number) => {
      const p = Math.min(1, Math.max(0, (t - started) / GLIDE_MS));
      put(el, from + (target - from) * (1 - Math.pow(1 - p, 3)));
      if (p < 1) m.raf = requestAnimationFrame(frame);
      else m.busy = false;
    };
    m.raf = requestAnimationFrame(frame);
  };

  const chase = (delta: number) => {
    const el = elRef.current;
    if (!el) return;
    const m = motion.current;
    const base = m.busy ? m.goal : el.scrollLeft;
    cancelAnimationFrame(m.raf);
    clearTimeout(m.settle);
    m.goal = Math.min(limit(), Math.max(0, base + delta));
    m.settle = window.setTimeout(() => glide(snapOf(m.goal)), SETTLE_MS);
    if (motionOff()) {
      m.busy = false;
      el.scrollLeft = m.goal;
      return;
    }
    m.busy = true;
    m.set = el.scrollLeft;
    let last = performance.now();
    let at = el.scrollLeft;
    const frame = (t: number) => {
      const dt = Math.max(0, t - last);
      last = t;
      at += (m.goal - at) * (1 - Math.exp(-dt / CHASE_MS));
      if (Math.abs(m.goal - at) < 0.5) {
        put(el, m.goal);
        return;
      }
      put(el, at);
      m.raf = requestAnimationFrame(frame);
    };
    m.raf = requestAnimationFrame(frame);
  };

  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const measure = () => setBox((b) => (b.width === el.clientWidth ? b : { ...b, width: el.clientWidth }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const width = el.clientWidth;
    const was = arranged.current;
    if (was.count !== columns || was.colWidth !== colWidth || was.width !== width) {
      arranged.current = { count: columns, colWidth, width };
      const m = motion.current;
      const from = m.busy ? m.goal : el.scrollLeft;
      stop();
      const next = laneWindow({ count: columns, scrollLeft: from, viewportWidth: width, colWidth });
      const canvas = el.querySelector<HTMLElement>(".lane-canvas");
      if (canvas) canvas.style.width = `${next.scrollWidth}px`;
      const to = Math.min(Math.max(0, next.scrollWidth - width), Math.max(0, Math.round(from / next.pitch) * next.pitch));
      if (Math.abs(el.scrollLeft - to) >= 0.5) el.scrollLeft = to;
    }
    setBox((b) => (Math.abs(b.left - el.scrollLeft) < 1 && b.width === width ? b : { left: el.scrollLeft, width }));
  });

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      let delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
      if (delta === 0 || limit() < 1) return;
      if (e.deltaMode === 1) delta *= 40;
      else if (e.deltaMode === 2) delta *= el.clientWidth;
      e.preventDefault();
      chase(delta);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      stop();
    };
  }, []);

  useImperativeHandle(ref, () => ({
    reveal: (id, instant) => {
      const el = elRef.current;
      const cur = latest.current;
      const index = cur.agents.findIndex((a) => a.id === id);
      if (!el || index < 0) return;
      const pitch = Math.max(1, cur.win.pitch);
      const start = Math.floor(index / cur.rows) * pitch;
      const width = el.clientWidth;
      let target: number | null = null;
      if (start < el.scrollLeft - 0.5) target = start;
      else if (start + cur.colWidth > el.scrollLeft + width + 1) target = Math.ceil((start + cur.colWidth - width) / pitch - 0.001) * pitch;
      if (target === null) return;
      if (instant) {
        stop();
        el.scrollLeft = snapOf(target);
        setBox((b) => ({ ...b, left: el.scrollLeft }));
      } else glide(snapOf(target));
    },
    scrolledIds: () => {
      const el = elRef.current;
      const cur = latest.current;
      if (!el || el.scrollLeft < 2) return [];
      return cur.agents.slice(cur.win.firstVisible * cur.rows, (cur.win.lastVisible + 1) * cur.rows).map((a) => a.id);
    }
  }));

  const onScroll = () => {
    const el = elRef.current;
    if (!el) return;
    setBox((b) => (Math.abs(b.left - el.scrollLeft) < 1 ? b : { ...b, left: el.scrollLeft }));
    const m = motion.current;
    if (m.busy && Math.abs(el.scrollLeft - m.set) <= 2) return;
    if (m.busy) stop();
    clearTimeout(m.settle);
    m.settle = window.setTimeout(() => {
      if (!m.busy) glide(snapOf(el.scrollLeft));
    }, SETTLE_MS);
  };

  const step = (columns: number) => {
    const el = elRef.current;
    if (!el) return;
    const m = motion.current;
    const base = m.busy ? m.goal : el.scrollLeft;
    glide(snapOf(snapOf(base) + columns * win.pitch));
  };

  const perView = Math.max(1, Math.round((box.width + LANE_GAP) / Math.max(1, win.pitch)));

  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("select, input, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
    const el = elRef.current;
    if (!el) return;
    const paging = e.key === "PageDown" || e.key === "PageUp";
    if (paging && target.closest(".stream")) return;
    if (e.key === "ArrowRight") step(1);
    else if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "PageDown") step(perView);
    else if (e.key === "PageUp") step(-perView);
    else if (e.key === "Home" && target === el) glide(0);
    else if (e.key === "End" && target === el) glide(limit());
    else return;
    e.preventDefault();
  };

  const maxLeft = Math.max(0, win.scrollWidth - box.width);
  const overflow = maxLeft > 1;
  const canLeft = overflow && box.left > 1;
  const canRight = overflow && box.left < maxLeft - 1;
  const firstAgent = win.firstVisible * rows + 1;
  const lastAgent = Math.min(agents.length, (win.lastVisible + 1) * rows);
  const range = firstAgent >= lastAgent ? `${firstAgent}` : `${firstAgent}–${lastAgent}`;

  return (
    <div className="lane-wrap">
      <div
        className="lane"
        ref={elRef}
        tabIndex={0}
        role="group"
        aria-label={t("lane.label", { n: agents.length })}
        data-testid="agent-lane"
        data-count={agents.length}
        data-rows={rows}
        data-columns={columns}
        data-order={agents.map((a) => a.id).join(",")}
        data-first={win.firstVisible}
        data-last={win.lastVisible}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
      >
        {agents.length === 0 ? (
          <div className="quiet-hint">{emptyText}</div>
        ) : (
          <div className="lane-canvas" style={{ width: win.scrollWidth }}>
            {agents.slice(win.startIndex * rows, win.endIndex * rows).map((agent, i) => {
              const cell = gridCell(win.startIndex * rows + i, agents.length, rows);
              const at = rows > 1 ? cellBox(cell) : null;
              return (
              <AgentTile
                key={agent.id}
                agent={agent}
                pinned={false}
                expanded={expanded.has(agent.id)}
                leaving={leaving.has(agent.id) && !expanded.has(agent.id)}
                flash={flash.has(agent.id)}
                offset={offset}
                left={cell.col * win.pitch}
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
        )}
      </div>
      {overflow ? (
        <div className="lane-nav">
          <button type="button" aria-label={t("lane.left")} disabled={!canLeft} onClick={() => step(-perView)}>
            ◀
          </button>
          <span className="lane-count" data-testid="lane-count" aria-live="off">
            {range} / {agents.length} Agents
          </span>
          <button type="button" aria-label={t("lane.right")} disabled={!canRight} onClick={() => step(perView)}>
            ▶
          </button>
          <span className="lane-keys" aria-hidden="true">
            ←/→
          </span>
        </div>
      ) : null}
    </div>
  );
}
