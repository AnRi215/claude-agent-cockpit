import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentView } from "../../../shared/protocol";
import {
  DOCK_ANIM_MS,
  DOCK_MORE_HEIGHT,
  DOCK_TAB_MIN,
  dockFit,
  formatShortDuration,
  rankDock,
  type DockEntry,
  type DockRanking,
} from "../dock";
import {
  STATUS_INFO,
  agentColorIndex,
  agentRuntimeMs,
  isTask,
  roleFor,
} from "../format";
import { useT } from "../i18n";
import { useTick } from "../ticker";
import { motionOff } from "../transition";
import { transitionName } from "./AgentTile";
import { TaskDetail, taskDetailId } from "./TaskDetail";

interface Props {
  agents: AgentView[];
  tasks: AgentView[];
  offset: number;
  openTasks: ReadonlySet<string>;
  parentOf: (task: AgentView) => AgentView | null;
  onRestore: (id: string) => void;
  onToggleTask: (id: string) => void;
  onCloseTask: (id: string) => void;
  onParent: (id: string) => void;
}

type Mode = "collapsed" | "expanded" | "closing";

function ShortTime({ agent, offset }: { agent: AgentView; offset: number }) {
  useTick();
  return <>{formatShortDuration(agentRuntimeMs(agent, Date.now() + offset))}</>;
}

export function Dock({
  agents,
  tasks,
  offset,
  openTasks,
  parentOf,
  onRestore,
  onToggleTask,
  onCloseTask,
  onParent,
}: Props) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const shownRef = useRef<string[]>([]);
  const frozenRef = useRef<DockRanking | null>(null);
  const [height, setHeight] = useState(0);
  const [mode, setMode] = useState<Mode>("collapsed");
  const moreTop = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setHeight(el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const views = [...agents, ...tasks];
  const byId = new Map(views.map((a) => [a.id, a]));
  const entries: DockEntry[] = views.map((a) => ({
    id: a.id,
    status: a.status,
    keep: !isTask(a) || openTasks.has(a.id),
    startedAt: a.startedAt,
    lastActivityAt: a.lastActivityAt,
  }));
  const fit = dockFit(height, entries.length);
  const frozen = mode === "collapsed" ? null : frozenRef.current;
  let ranking = rankDock(
    entries,
    shownRef.current,
    fit.capacity,
    Date.now() + offset,
  );
  if (frozen && ranking.hidden.length > 0) {
    const listed = new Set([...frozen.visible, ...frozen.hidden]);
    ranking = {
      visible: frozen.visible.filter((id) => byId.has(id)),
      hidden: [
        ...frozen.hidden.filter((id) => byId.has(id)),
        ...views.filter((a) => !listed.has(a.id)).map((a) => a.id),
      ],
    };
  }
  const hiddenCount = ranking.hidden.length;
  const open = mode !== "collapsed" && hiddenCount > 0;

  useEffect(() => {
    shownRef.current = ranking.visible;
  });

  useEffect(() => {
    if (mode === "collapsed") {
      frozenRef.current = null;
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      return;
    }
    if (hiddenCount === 0) {
      setMode("collapsed");
      return;
    }
    if (mode !== "closing") return;
    const timer = setTimeout(() => setMode("collapsed"), DOCK_ANIM_MS);
    return () => clearTimeout(timer);
  }, [mode, hiddenCount]);

  useLayoutEffect(() => {
    const el = moreRef.current;
    if (!el) {
      moreTop.current = null;
      return;
    }
    const top = el.getBoundingClientRect().top;
    const prev = moreTop.current;
    moreTop.current = top;
    if (prev === null || Math.abs(prev - top) < 1 || motionOff()) return;
    el.animate(
      [{ transform: `translateY(${prev - top}px)` }, { transform: "none" }],
      { duration: DOCK_ANIM_MS + 40, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  });

  const collapse = () => setMode(motionOff() ? "collapsed" : "closing");
  const toggle = () => {
    if (mode === "expanded") collapse();
    else {
      if (mode === "collapsed") frozenRef.current = ranking;
      setMode("expanded");
    }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || mode !== "expanded") return;
    e.preventDefault();
    e.stopPropagation();
    collapse();
    moreRef.current?.focus();
  };

  const tab = (id: string, extra: number) => {
    const view = byId.get(id);
    if (!view) return null;
    const info = STATUS_INFO[view.status];
    const extraClass = extra >= 0 ? " dock-extra" : "";
    const extraStyle =
      extra >= 0
        ? ({ "--i": Math.min(extra, 8) } as React.CSSProperties)
        : undefined;
    if (isTask(view)) {
      const shown = openTasks.has(id);
      const state =
        view.status === "running" ? t("status.running.label") : info.label;
      return (
        <div
          key={id}
          className={`dock-item${extraClass}`}
          style={extraStyle}
          data-testid="task-item"
          data-open={shown}
        >
          <button
            type="button"
            className={`dock-tab dock-task dock-${view.status}`}
            data-testid="task-tab"
            data-agent-id={id}
            data-status={view.status}
            data-task-opener=""
            aria-expanded={shown}
            aria-controls={shown ? taskDetailId(id) : undefined}
            aria-label={t(shown ? "dock.taskCollapse" : "dock.taskExpand", {
              state,
              cmd: view.command ?? view.title,
            })}
            title={`${t(shown ? "dock.taskCollapseTitle" : "dock.taskExpandTitle", { state })}\n${view.command ?? view.title}`}
            onClick={() => onToggleTask(id)}
          >
            <span className="dock-glyph" aria-hidden="true">
              {view.status === "unknown" ? info.icon : "✻"}
            </span>
            <span className="chip" translate="no">
              TASK
            </span>
            <span className="dock-time">
              <ShortTime agent={view} offset={offset} />
            </span>
            <span className="dock-title" translate="no">
              {view.command ?? view.title}
            </span>
          </button>
          <TaskDetail
            task={view}
            parent={parentOf(view)}
            offset={offset}
            open={shown}
            anchor="dock"
            onClose={onCloseTask}
            onParent={onParent}
          />
        </div>
      );
    }
    return (
      <button
        key={id}
        type="button"
        className={`dock-tab dock-${view.status} ag-${agentColorIndex(view.order)}${extraClass}`}
        style={{ ...extraStyle, viewTransitionName: transitionName(id) }}
        data-testid="dock-tab"
        data-agent-id={id}
        data-status={view.status}
        aria-label={t("dock.restore", { title: view.title, label: info.label })}
        title={t("dock.restoreTitle", { title: view.title, label: info.label })}
        onClick={() => onRestore(id)}
      >
        <span className="dock-glyph" aria-hidden="true">
          {info.icon}
        </span>
        <span className="chip" translate="no">
          {roleFor(view)}
        </span>
        <span className="dock-title">{view.title}</span>
      </button>
    );
  };

  return (
    <aside
      className="dock"
      ref={ref}
      style={
        {
          "--dock-tab-min": `${DOCK_TAB_MIN}px`,
          "--dock-more": `${DOCK_MORE_HEIGHT}px`,
        } as React.CSSProperties
      }
      data-testid="agent-dock"
      data-mode={open ? mode : "collapsed"}
      data-more={hiddenCount > 0}
      aria-label={t("dock.label", {
        agents: agents.length,
        tasks: tasks.length,
      })}
      onKeyDown={onKeyDown}
    >
      <div className="dock-stack">
        <div className="dock-scroll" ref={scrollRef}>
          {ranking.visible.map((id) => tab(id, -1))}
          {open ? ranking.hidden.map((id, i) => tab(id, i)) : null}
        </div>
        {hiddenCount > 0 ? (
          <button
            type="button"
            className="dock-more"
            ref={moreRef}
            data-testid="dock-more"
            aria-expanded={mode === "expanded"}
            aria-label={t(mode === "expanded" ? "dock.less" : "dock.more", {
              n: hiddenCount,
            })}
            title={t(
              mode === "expanded" ? "dock.lessTitle" : "dock.moreTitle",
              { n: hiddenCount },
            )}
            onClick={toggle}
          >
            <span
              className="dock-more-layer dock-more-layer-2"
              aria-hidden="true"
            />
            <span
              className="dock-more-layer dock-more-layer-1"
              aria-hidden="true"
            />
            <span className="dock-more-body">
              <span className="dock-more-dots" aria-hidden="true">
                {mode === "expanded" ? "▾" : "…"}
              </span>
              {mode === "expanded" ? null : (
                <span className="dock-more-count" data-testid="dock-more-count">
                  +{hiddenCount}
                </span>
              )}
            </span>
          </button>
        ) : null}
      </div>
    </aside>
  );
}
