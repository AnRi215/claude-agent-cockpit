import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentView } from "../../../shared/protocol";
import { STATUS_INFO, displayAgentType, agentColorIndex, agentRuntimeMs, formatDuration, lastTextLine, isTask, roleFor } from "../format";
import { cardGrid, DRAWER_CARD_HEIGHT, DRAWER_CARD_MIN_WIDTH, DRAWER_GAP, DRAWER_PAD_TOP, DRAWER_ROW_PITCH, drawerCanvasHeight, drawerLayout, drawerMoves, drawerOpenHeight, virtualWindow } from "../layout";
import { useT } from "../i18n";
import { motionOff } from "../transition";

const CLOSE_MS = 280;
const CLOSE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";
const SHIFT_MS = 320;
const WRAP_MS = 440;
const SHIFT_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const GHOST_MS = 520;
const BULK_ENTER = 4;

interface GhostState {
  agent: AgentView;
  from: number;
}

interface OrderSnapshot {
  ids: string[];
  cols: number;
  colWidth: number;
  visible: number;
  open: boolean;
}

interface GhostProps {
  agent: AgentView;
  top: number;
  left: number;
  width: number;
  row: number;
  dx: number;
  dy: number;
}

function Ghost({ agent, top, left, width, row, dx, dy }: GhostProps) {
  const info = STATUS_INFO[agent.status];
  const task = isTask(agent);
  const style = { top, left, width, height: DRAWER_CARD_HEIGHT, zIndex: row + 1, "--gx": `${dx}px`, "--gy": `${dy}px` } as React.CSSProperties;
  return (
    <div className={`kcard kcard-ghost kcard-${agent.status} ${task ? "kcard-task" : `ag-${agentColorIndex(agent.order)}`} tab-${row % 3}`} style={style} data-testid="card-ghost" aria-hidden="true">
      <span className="kcard-tab">
        <span className="kcard-glyph">{info.icon}</span>
        <span className="chip" translate="no">
          {task ? "TASK" : roleFor(agent)}
        </span>
        <span className="kcard-title">{agent.title}</span>
      </span>
      <span className="kcard-body">
        <span className="kcard-line">
          <span className="kcard-type">{task ? (agent.command ?? agent.title) : agent.title}</span>
          <span className="kcard-time">{formatDuration(agentRuntimeMs(agent, 0))}</span>
        </span>
      </span>
    </div>
  );
}

interface CardProps {
  agent: AgentView;
  pressed: boolean;
  onToggle: (id: string) => void;
  top: number;
  left: number;
  width: number;
  row: number;
  front: boolean;
  motion: "" | "fold" | "unfold";
}

const Card = memo(function Card({ agent, pressed, onToggle, top, left, width, row, front, motion }: CardProps) {
  const t = useT();
  const info = STATUS_INFO[agent.status];
  if (isTask(agent)) {
    const summary = lastTextLine(agent.lines.map((l) => ({ kind: "text", text: l.text })));
    return (
      <button
        type="button"
        className={`kcard kcard-task kcard-${agent.status} tab-${row % 3}${motion ? ` kcard-${motion}` : ""}`}
        style={{ top, left, width, height: DRAWER_CARD_HEIGHT, zIndex: row + 1 }}
        data-testid="task-card"
        data-agent-id={agent.id}
        data-status={agent.status}
        data-task-opener=""
        aria-expanded={pressed}
        aria-label={t("drawer.taskLabel", { state: info.label, cmd: agent.command ?? agent.title })}
        title={`${t("drawer.taskTitle", { state: info.label })}\n${agent.command ?? agent.title}${summary ? `\n${summary}` : ""}`}
        onClick={() => onToggle(agent.id)}
      >
        <span className="kcard-tab">
          <span className="kcard-glyph" aria-hidden="true">
            {info.icon}
          </span>
          <span className="chip" translate="no">
            TASK
          </span>
          <span className="kcard-title">{agent.title}</span>
        </span>
        <span className="kcard-body">
          <span className="kcard-line">
            <span className="kcard-type kcard-command" translate="no">
              {agent.command ?? agent.title}
            </span>
            <span className="kcard-time">{formatDuration(agentRuntimeMs(agent, 0))}</span>
          </span>
          {front ? <span className="kcard-line kcard-detail">{agent.status === "failed" ? info.label : summary || info.label}</span> : null}
        </span>
      </button>
    );
  }
  const detail = front ? (agent.status === "failed" ? info.label : lastTextLine(agent.lines) || info.label) : "";
  return (
    <button
      type="button"
      className={`kcard kcard-${agent.status} ag-${agentColorIndex(agent.order)} tab-${row % 3}${motion ? ` kcard-${motion}` : ""}`}
      style={{ top, left, width, height: DRAWER_CARD_HEIGHT, zIndex: row + 1 }}
      data-testid="agent-strip"
      data-agent-id={agent.id}
      data-status={agent.status}
      aria-pressed={pressed}
      title={t("drawer.cardTitle", { title: agent.title, type: displayAgentType(agent.agentType), label: info.label })}
      onClick={() => onToggle(agent.id)}
    >
      <span className="kcard-tab">
        <span className="kcard-glyph" aria-hidden="true">
          {info.icon}
        </span>
        <span className="sr-only">{info.label}: </span>
        <span className="chip" translate="no">
          {roleFor(agent)}
        </span>
        <span className="kcard-title">{agent.title}</span>
      </span>
      <span className="kcard-body">
        <span className="kcard-line">
          <span className="kcard-type">{agent.title}</span>
          <span className="kcard-time">{formatDuration(agentRuntimeMs(agent, 0))}</span>
        </span>
        {front ? <span className="kcard-line kcard-detail">{detail}</span> : null}
      </span>
    </button>
  );
});

interface Props {
  agents: AgentView[];
  expandedIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
}

export function FinishedDrawer({ agents, expandedIds, onToggle }: Props) {
  const t = useT();
  const bodyRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const focusAgentId = useRef<string | null>(null);
  const focusMore = useRef(false);
  const closeTimer = useRef(0);
  const [open, setOpen] = useState(false);
  const growFrom = useRef<number | null>(null);
  const [closing, setClosing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [ghosts, setGhosts] = useState<GhostState[]>([]);
  const [ticked, setTicked] = useState(false);
  const lastOrder = useRef<OrderSnapshot | null>(null);
  const ghostTimer = useRef(0);
  const [formed, setFormed] = useState(false);
  const [box, setBox] = useState({ width: 1000, height: 300, top: 0 });
  const [viewport, setViewport] = useState(() => window.innerHeight);

  useEffect(() => {
    const onResize = () => setViewport(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      const width = cardGrid(el.clientWidth).width;
      setBox((b) => (b.width === width && b.height === el.clientHeight ? b : { ...b, width, height: el.clientHeight }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lay = drawerLayout({ count: agents.length, width: box.width, expanded: open });
  const effectiveOpen = open && lay.rows > 0;
  const canvasHeight = drawerCanvasHeight(lay.rows);
  const scrollTop = Math.min(box.top, Math.max(0, canvasHeight - box.height));

  const closedLay = drawerLayout({ count: agents.length, width: box.width, expanded: false });
  const closedHeight = DRAWER_PAD_TOP + drawerCanvasHeight(closedLay.rows);

  const expand = useCallback(() => {
    focusAgentId.current = agents[lay.visibleCount]?.id ?? null;
    setFormed(false);
    const el = bodyRef.current;
    if (el && !motionOff() && typeof el.animate === "function") {
      growFrom.current = el.getBoundingClientRect().height;
      setOpening(true);
    }
    setOpen(true);
  }, [agents, lay.visibleCount]);

  const finishClose = useCallback((animated: boolean) => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = 0;
    setClosing(false);
    setFormed(animated);
    setOpen(false);
    setBox((b) => (b.top === 0 ? b : { ...b, top: 0 }));
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, []);

  const collapse = useCallback(() => {
    if (closeTimer.current) return;
    focusMore.current = true;
    const el = bodyRef.current;
    if (!el || motionOff()) {
      finishClose(false);
      return;
    }
    if (typeof el.getAnimations === "function") for (const animation of el.getAnimations()) animation.cancel();
    const from = el.scrollTop;
    if (from > 0) {
      el.scrollTop = 0;
      setBox((b) => (b.top === 0 ? b : { ...b, top: 0 }));
      const canvas = el.firstElementChild;
      if (canvas && typeof canvas.animate === "function") canvas.animate([{ transform: `translateY(${-Math.min(from, el.clientHeight)}px)` }, { transform: "none" }], { duration: CLOSE_MS, easing: CLOSE_EASING });
    }
    closeTimer.current = window.setTimeout(() => finishClose(true), CLOSE_MS + 90);
    setClosing(true);
  }, [finishClose]);

  useEffect(
    () => () => {
      window.clearTimeout(closeTimer.current);
      window.clearTimeout(ghostTimer.current);
    },
    []
  );

  const onCloseEnd = (e: React.TransitionEvent) => {
    if (closing && e.target === bodyRef.current && e.propertyName === "height") finishClose(true);
  };

  useEffect(() => {
    if (focusMore.current && !effectiveOpen) {
      focusMore.current = false;
      moreRef.current?.focus();
    }
    const id = focusAgentId.current;
    if (!id || !effectiveOpen) return;
    const target = bodyRef.current?.querySelector<HTMLElement>(`[data-agent-id="${CSS.escape(id)}"]`);
    if (target) {
      focusAgentId.current = null;
      target.focus();
    }
  });

  useEffect(() => {
    if (!effectiveOpen) return;
    const onDocKey = (e: KeyboardEvent) => {
      const active = document.activeElement;
      if (e.key !== "Escape" || document.fullscreenElement) return;
      if (active && active !== document.body) return;
      e.preventDefault();
      collapse();
    };
    document.addEventListener("keydown", onDocKey);
    return () => document.removeEventListener("keydown", onDocKey);
  }, [effectiveOpen, collapse]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && effectiveOpen) {
      e.preventDefault();
      e.stopPropagation();
      collapse();
    }
  };

  const onScroll = () => {
    const el = bodyRef.current;
    if (el) setBox((b) => (Math.abs(b.top - el.scrollTop) < 1 ? b : { ...b, top: el.scrollTop }));
  };

  let start = 0;
  let end = lay.visibleCount;
  if (effectiveOpen) {
    const win = virtualWindow({
      count: agents.length,
      width: box.width + DRAWER_GAP,
      scrollTop,
      viewportHeight: box.height,
      rowHeight: DRAWER_ROW_PITCH,
      minColWidth: DRAWER_CARD_MIN_WIDTH + DRAWER_GAP,
      overscan: 2
    });
    start = win.startIndex;
    end = win.endIndex;
  }
  const colWidth = (box.width - (lay.cols - 1) * DRAWER_GAP) / lay.cols;
  const rowOf = (index: number) => Math.floor(index / lay.cols);
  const topOf = (index: number) => rowOf(index) * DRAWER_ROW_PITCH;
  const leftOf = (index: number) => (index % lay.cols) * (colWidth + DRAWER_GAP);
  const openHeight = DRAWER_PAD_TOP + drawerOpenHeight(lay.rows, viewport / 3 - DRAWER_PAD_TOP);
  const folding = closing && effectiveOpen;
  const unfolding = opening && effectiveOpen && !closing;

  useLayoutEffect(() => {
    const from = growFrom.current;
    if (from === null) return;
    growFrom.current = null;
    const el = bodyRef.current;
    if (!el || !effectiveOpen || openHeight <= from) {
      setOpening(false);
      return;
    }
    const animation = el.animate([{ height: `${from}px` }, { height: `${openHeight}px` }], { duration: CLOSE_MS, easing: CLOSE_EASING });
    const done = () => setOpening(false);
    animation.addEventListener("finish", done);
    animation.addEventListener("cancel", done);
  }, [open, effectiveOpen, openHeight]);

  const orderKey = agents.map((a) => a.id).join("|");
  const shownCount = effectiveOpen ? Number.POSITIVE_INFINITY : lay.visibleCount;

  useLayoutEffect(() => {
    const ids = orderKey === "" ? [] : orderKey.split("|");
    const now: OrderSnapshot = { ids, cols: lay.cols, colWidth, visible: shownCount, open: effectiveOpen };
    const before = lastOrder.current;
    lastOrder.current = now;
    const body = bodyRef.current;
    if (!before || !body || closing || opening || motionOff()) return;
    if (before.open !== now.open || before.cols !== now.cols || Math.abs(before.colWidth - now.colWidth) > 0.5) return;
    if (before.ids.length === ids.length && before.ids.every((id, i) => id === ids[i])) return;
    const plan = drawerMoves(before.ids, ids, now.cols, before.visible, now.visible);
    if (plan.entered > BULK_ENTER) return;
    const unit = colWidth + DRAWER_GAP;
    const spot = (index: number) => ({ x: (index % now.cols) * unit, y: Math.floor(index / now.cols) * DRAWER_ROW_PITCH });
    const cards = new Map<string, HTMLElement>();
    for (const el of body.querySelectorAll<HTMLElement>(".kcard[data-agent-id]")) cards.set(el.dataset.agentId ?? "", el);
    for (const move of plan.moves) {
      const el = cards.get(move.id);
      if (!el || typeof el.animate !== "function") continue;
      const to = spot(move.to);
      if (move.kind === "enter") {
        el.animate(
          [
            { transform: "translate(-16px, -12px) scale(0.96)", opacity: 0 },
            { transform: "translate(0px, 0px) scale(1)", opacity: 1 }
          ],
          { duration: SHIFT_MS, easing: SHIFT_EASING }
        );
        continue;
      }
      const from = spot(move.kind === "unstack" ? Math.min(move.from ?? 0, now.visible) : (move.from ?? 0));
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      if (move.kind === "unstack") {
        el.animate(
          [
            { transform: `translate(${dx}px, ${dy}px) scale(0.97)`, opacity: 0 },
            { transform: "translate(0px, 0px) scale(1)", opacity: 1 }
          ],
          { duration: SHIFT_MS, easing: SHIFT_EASING }
        );
      } else if (move.kind === "slide") {
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], { duration: SHIFT_MS, easing: SHIFT_EASING });
      } else {
        const dir = dy < 0 ? 1 : -1;
        const reach = unit * 0.55;
        el.animate(
          [
            { transform: `translate(${dx}px, ${dy}px)`, opacity: 1, offset: 0 },
            { transform: `translate(${dx + dir * reach}px, ${dy}px)`, opacity: 0, offset: 0.46 },
            { transform: `translate(${-dir * reach}px, 0px)`, opacity: 0, offset: 0.5 },
            { transform: "translate(0px, 0px)", opacity: 1, offset: 1 }
          ],
          { duration: WRAP_MS, easing: "ease-in-out" }
        );
      }
    }
    if (now.open || plan.stacked.length === 0 || !Number.isFinite(now.visible)) return;
    const byId = new Map(agents.map((a) => [a.id, a]));
    const next: GhostState[] = [];
    for (const entry of plan.stacked.slice(0, 2)) {
      const agent = byId.get(entry.id);
      if (agent) next.push({ agent, from: entry.from });
    }
    if (next.length === 0) return;
    setGhosts(next);
    setTicked(true);
    window.clearTimeout(ghostTimer.current);
    ghostTimer.current = window.setTimeout(() => setGhosts([]), GHOST_MS);
  }, [orderKey, lay.cols, colWidth, shownCount, effectiveOpen]);

  return (
    <section className="drawer" data-testid="strip-area" data-state={effectiveOpen ? "expanded" : "collapsed"} aria-label={t("drawer.label", { n: agents.length })} onKeyDown={onKeyDown}>
      {effectiveOpen && !closing ? (
        <button type="button" className="drawer-close" onClick={collapse} aria-expanded="true" title={t("drawer.collapseTitle")}>
          <span aria-hidden="true">▾ </span>
          {t("drawer.collapse")}
        </button>
      ) : null}
      <div
        className="drawer-body"
        ref={bodyRef}
        onScroll={onScroll}
        onTransitionEnd={onCloseEnd}
        data-open={effectiveOpen}
        data-closing={folding ? "true" : undefined}
        data-opening={unfolding ? "true" : undefined}
        style={effectiveOpen ? { height: folding ? closedHeight : openHeight } : undefined}
      >
        <div className="drawer-canvas" style={{ height: canvasHeight }}>
          {agents.slice(start, end).map((agent, i) => (
            <Card
              key={agent.id}
              agent={agent}
              pressed={expandedIds.has(agent.id)}
              onToggle={onToggle}
              top={topOf(start + i)}
              left={leftOf(start + i)}
              width={colWidth}
              row={rowOf(start + i)}
              front={rowOf(start + i) === lay.rows - 1 || (folding && rowOf(start + i) === closedLay.rows - 1)}
              motion={start + i < closedLay.visibleCount ? "" : folding ? "fold" : unfolding ? "unfold" : ""}
            />
          ))}
          {lay.showMore && !effectiveOpen
            ? ghosts.map((ghost) => (
                <Ghost
                  key={ghost.agent.id}
                  agent={ghost.agent}
                  top={topOf(lay.visibleCount)}
                  left={leftOf(lay.visibleCount)}
                  width={colWidth}
                  row={rowOf(lay.visibleCount)}
                  dx={leftOf(Math.min(ghost.from, lay.visibleCount)) - leftOf(lay.visibleCount)}
                  dy={topOf(Math.min(ghost.from, lay.visibleCount)) - topOf(lay.visibleCount)}
                />
              ))
            : null}
          {lay.showMore ? (
            <button
              type="button"
              className={`kcard kcard-more tab-${rowOf(lay.visibleCount) % 3}${formed ? " kcard-more-form" : ""}`}
              data-testid="drawer-more"
              ref={moreRef}
              style={{ top: topOf(lay.visibleCount), left: leftOf(lay.visibleCount), width: colWidth, height: DRAWER_CARD_HEIGHT, zIndex: rowOf(lay.visibleCount) + 1 }}
              aria-expanded="false"
              onClick={expand}
              aria-label={t("drawer.moreLabel", { n: lay.hiddenCount })}
              title={t("drawer.moreTitle")}
            >
              <span className="kcard-layer kcard-layer-2" aria-hidden="true" />
              <span className="kcard-layer kcard-layer-1" aria-hidden="true" />
              <span className="kcard-tab">
                <span className="kcard-dots" aria-hidden="true">
                  …
                </span>
              </span>
              <span className="kcard-body">
                <span className="kcard-line kcard-more-line">
                  <span key={lay.hiddenCount} className={`kcard-count${ticked ? " kcard-count-tick" : ""}`}>
                    +{lay.hiddenCount}
                  </span> {t("drawer.more")}
                </span>
                <span className="kcard-line kcard-detail">{t("drawer.showAll")}</span>
              </span>
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
