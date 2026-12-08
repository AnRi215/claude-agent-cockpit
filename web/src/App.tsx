import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NoSessions, SessionMissing, SourceError } from "./components/EmptyStates";
import { Dock } from "./components/Dock";
import { FinishedDrawer } from "./components/FinishedDrawer";
import { Header, type Prefs } from "./components/Header";
import { HelpOverlay } from "./components/HelpOverlay";
import { Lane, type LaneHandle } from "./components/Lane";
import { MasterTile } from "./components/MasterTile";
import { PinnedGroup } from "./components/PinnedGroup";
import { TaskCardDetails } from "./components/TaskDetail";
import { isTask } from "./format";
import { Pets } from "./pets/Pets";
import { DOCK_WIDTH, DRAWER_GAP, MASTER_RAIL_WIDTH, MASTER_WIDE_HOLD_MS, ROWS_HOLD_MS, cycleRows, effectiveRows, gridColumns, usefulRows, wideMasterWidth, type ViewRows, FINISH_HOLD_MS, LEAVE_MS, ORDER_FLASH_MS, ORDER_INTERVAL_MS, ORDER_REST_MS, ORDER_SAMPLE_MS, applyOrder, columnWidths, computeLayout, decayRate, finishedOrder, isActiveStatus, laneScore, mergeOrder, modelBias, orderLane } from "./layout";
import { applyTheme, loadColorMode, nextColorMode, resolveTheme, saveColorMode, systemTheme, watchSystemTheme, type ColorMode } from "./theme";
import { captureMotion, playMotion, withMotion } from "./transition";
import { isTypingTarget, shortcutAction } from "./shortcuts";
import { useT } from "./i18n";
import { MIN_KEY, loadPins, savePins } from "./pins";
import { newestActive, selectProject, selectSession, useCockpit, visibleSessions } from "./store";

const REFOCUS_TRIES = 12;
const ANIM_KEY = "cockpit.noAnim";
const MASTER_KEY = "cockpit.masterMin";
const ROWS_KEY = "cockpit.viewRows";
const READY_REST_MS = 1500;

function initialRows(): ViewRows {
  try {
    const stored = localStorage.getItem(ROWS_KEY);
    return stored === "2" ? 2 : stored === "3" ? 3 : 1;
  } catch {
    return 1;
  }
}

function initialMasterMin(): boolean {
  try {
    return localStorage.getItem(MASTER_KEY) === "1";
  } catch {
    return false;
  }
}

function initialNoAnim(): boolean {
  try {
    const stored = localStorage.getItem(ANIM_KEY);
    if (stored !== null) return stored === "1";
  } catch {
    return false;
  }
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function newRanking() {
  return {
    advantage: new Map<string, number>() as ReadonlyMap<string, number>,
    rates: new Map<string, number>(),
    counts: new Map<string, number>(),
    movedAt: new Map<string, number>(),
    order: [] as readonly string[],
    sampledAt: 0,
    changedAt: 0,
    tick: 0,
    flashTimer: 0
  };
}

export function App() {
  const st = useCockpit();
  const t = useT();
  const exportRef = useRef<string | null>(null);
  const [pinned, setPinned] = useState<readonly string[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [minimized, setMinimized] = useState<readonly string[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const minimizedRef = useRef(minimized);
  minimizedRef.current = minimized;
  const [onlyActive, setOnlyActive] = useState(false);
  const [noAnim, setNoAnim] = useState(initialNoAnim);
  const [masterMin, setMasterMin] = useState(initialMasterMin);
  const masterMinRef = useRef(masterMin);
  masterMinRef.current = masterMin;
  const toggleMaster = useCallback(() => {
    const next = !masterMinRef.current;
    try {
      localStorage.setItem(MASTER_KEY, next ? "1" : "0");
    } catch {
      masterMinRef.current = next;
    }
    withMotion(() => setMasterMin(next));
  }, []);
  const [preferredRows, setPreferredRows] = useState<ViewRows>(initialRows);
  const [heldRows, setHeldRows] = useState<ViewRows>(1);
  const viewRef = useRef<{ shown: ViewRows; useful: ViewRows }>({ shown: 1, useful: 1 });
  const cycleView = useCallback(() => {
    const next = cycleRows(viewRef.current.shown, viewRef.current.useful);
    if (next === null) return;
    try {
      localStorage.setItem(ROWS_KEY, String(next));
    } catch {
      viewRef.current.shown = next;
    }
    withMotion(() => {
      setPreferredRows(next);
      setHeldRows(next);
    });
  }, []);
  const [rested, setRested] = useState(false);
  const readyAt = useRef(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [colorMode, setColorMode] = useState<ColorMode>(loadColorMode);
  const [system, setSystem] = useState(systemTheme);
  const theme = resolveTheme(colorMode, system);
  const [viewportWidth, setViewportWidth] = useState(() => document.documentElement.clientWidth);

  useEffect(() => watchSystemTheme(setSystem), []);
  useLayoutEffect(() => applyTheme(theme), [theme]);

  useEffect(() => {
    const onResize = () => setViewportWidth(document.documentElement.clientWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const laneRef = useRef<LaneHandle>(null);
  const reveal = useRef<{ id: string; instant: boolean } | null>(null);
  const laneIdsRef = useRef<string[]>([]);
  const [laneOrder, setLaneOrder] = useState<readonly string[]>([]);
  const [orderTick, setOrderTick] = useState(0);
  const [flash, setFlash] = useState<ReadonlySet<string>>(new Set());
  const [openTasks, setOpenTasks] = useState<ReadonlySet<string>>(new Set());
  const [helpOpen, setHelpOpen] = useState(false);
  const ranking = useRef(newRanking());
  const attention = useRef<{ hover: string | null; focus: string | null }>({ hover: null, focus: null });

  useEffect(() => {
    const timer = setInterval(() => setOrderTick((n) => n + 1), ORDER_SAMPLE_MS);
    return () => clearInterval(timer);
  }, []);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const sessionRef = useRef(st.sessionKey);
  sessionRef.current = st.sessionKey;
  const agents = useMemo(() => st.agents.filter((a) => !isTask(a)), [st.agents]);
  const tasks = useMemo(() => st.agents.filter(isTask), [st.agents]);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  useEffect(() => {
    setPinned(loadPins(st.sessionKey));
    setMinimized(loadPins(st.sessionKey, MIN_KEY));
    setExpanded(new Set());
    setDismissed(new Set());
    setLaneOrder([]);
    setOpenTasks(new Set());
    clearTimeout(ranking.current.flashTimer);
    setFlash(new Set());
    ranking.current = newRanking();
  }, [st.sessionKey]);

  useEffect(() => {
    document.documentElement.classList.toggle("no-anim", noAnim);
    try {
      localStorage.setItem(ANIM_KEY, noAnim ? "1" : "0");
    } catch {
      return;
    }
  }, [noAnim]);

  useLayoutEffect(() => {
    const target = reveal.current;
    if (!target || !laneIdsRef.current.includes(target.id)) return;
    reveal.current = null;
    laneRef.current?.reveal(target.id, target.instant);
  });

  const enterFullscreen = useCallback((on: boolean) => {
    setFullscreen(on);
    if (on) {
      document.documentElement.requestFullscreen?.().catch(() => undefined);
    } else if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    }
  }, []);

  const now = Date.now() + st.clockOffset;
  const holding = useMemo(() => {
    const set = new Set<string>();
    for (const [id, at] of st.finishedAt) if (Date.now() - at < FINISH_HOLD_MS && !dismissed.has(id)) set.add(id);
    return set;
  }, [st.finishedAt, st.version, dismissed]);

  const leaving = useMemo(() => {
    const set = new Set<string>();
    for (const [id, at] of st.finishedAt) if (Date.now() - at >= FINISH_HOLD_MS - LEAVE_MS) set.add(id);
    return set;
  }, [st.finishedAt, st.version]);

  const minimizedSet = useMemo(() => new Set(minimized), [minimized]);
  const layout = useMemo(() => computeLayout({ agents, pinned, expanded, holding, minimized: minimizedSet }), [agents, pinned, expanded, holding, minimizedSet]);

  const reopened = useMemo(() => {
    const status = new Map(agents.map((a) => [a.id, a.status]));
    const lane = new Set(layout.laneIds);
    return [...expanded].filter((id) => lane.has(id) && !isActiveStatus(status.get(id) ?? "running")).reverse();
  }, [expanded, layout.laneIds, agents]);
  const orderedLaneIds = useMemo(() => {
    const front = new Set(reopened);
    return applyOrder(layout.laneIds, [...reopened, ...laneOrder.filter((id) => !front.has(id))]);
  }, [layout.laneIds, laneOrder, reopened]);
  laneIdsRef.current = orderedLaneIds;
  const laneKey = orderedLaneIds.join(",");
  const reopenedRef = useRef(reopened);
  reopenedRef.current = reopened;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const offsetRef = useRef(st.clockOffset);
  offsetRef.current = st.clockOffset;

  useLayoutEffect(() => {
    const rank = ranking.current;
    const all = agentsRef.current;
    const known = new Map(all.map((a) => [a.id, a]));
    const ids = layoutRef.current.laneIds;
    const lane = ids.map((id) => known.get(id)).filter((a): a is NonNullable<typeof a> => a !== undefined);
    const wall = Date.now();
    if (rank.changedAt === 0) rank.changedAt = wall;
    if (wall - rank.sampledAt >= ORDER_SAMPLE_MS / 2) {
      const elapsed = rank.sampledAt > 0 ? wall - rank.sampledAt : 0;
      rank.sampledAt = wall;
      const rates = new Map<string, number>();
      const counts = new Map<string, number>();
      for (const a of all) {
        const total = a.lineCount + a.toolCount;
        const before = rank.counts.get(a.id);
        rates.set(a.id, decayRate(rank.rates.get(a.id) ?? 0, before === undefined ? 0 : total - before, elapsed));
        counts.set(a.id, total);
      }
      rank.rates = rates;
      rank.counts = counts;
    }
    const now = wall + offsetRef.current;
    const active = lane.filter((a) => isActiveStatus(a.status));
    const context = { rates: rank.rates, modelBias: modelBias(active) };
    const scores = new Map(active.map((a) => [a.id, laneScore(a, now, context)]));
    const locked = new Set<string>(laneRef.current?.scrolledIds() ?? []);
    for (const a of lane) if (!isActiveStatus(a.status)) locked.add(a.id);
    if (attention.current.hover) locked.add(attention.current.hover);
    if (attention.current.focus) locked.add(attention.current.focus);
    for (const [id, at] of rank.movedAt) {
      if (wall - at < ORDER_REST_MS) locked.add(id);
      else rank.movedAt.delete(id);
    }
    const previous = rank.order;
    const ticked = rank.tick !== orderTick;
    rank.tick = orderTick;
    const reorder = ticked && wall - rank.changedAt >= ORDER_INTERVAL_MS && !document.documentElement.classList.contains("dragging");
    const result = orderLane({ ids, scores, previous, advantage: rank.advantage, now: wall, locked, front: reopenedRef.current, reorder });
    rank.advantage = result.advantage;
    const next = mergeOrder(previous, result.order, new Set(known.keys()));
    if (result.moved.length > 0) {
      rank.changedAt = wall;
      for (const id of result.moved) rank.movedAt.set(id, wall);
      setFlash(new Set(result.moved));
      clearTimeout(rank.flashTimer);
      rank.flashTimer = window.setTimeout(() => setFlash(new Set()), ORDER_FLASH_MS);
    }
    if (next.length === previous.length && next.every((id, i) => id === previous[i])) return;
    rank.order = next;
    setLaneOrder(next);
  }, [orderTick, laneKey]);

  const byId = useMemo(() => new Map(st.agents.map((a) => [a.id, a])), [st.agents]);
  const pick = (ids: string[]) => ids.map((id) => byId.get(id)).filter((a): a is NonNullable<typeof a> => a !== undefined);

  const refocus = useRef<{ id: string; prefer: string; fallback: string | null; tries: number; raf: number } | null>(null);

  const restoreFocus = useCallback(() => {
    const want = refocus.current;
    if (!want) return;
    cancelAnimationFrame(want.raf);
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) {
      refocus.current = null;
      return;
    }
    const found = [...document.querySelectorAll<HTMLElement>("[data-agent-id]:not([aria-hidden])")].find((el) => el.dataset["agentId"] === want.id && el.dataset["testid"] !== "task-detail");
    const target = found ? (found.matches("button") ? found : (found.querySelector<HTMLElement>(want.prefer) ?? found.querySelector<HTMLElement>("button"))) : null;
    if (target) {
      refocus.current = null;
      target.focus({ preventScroll: true });
      return;
    }
    want.tries += 1;
    if (want.tries <= REFOCUS_TRIES) {
      want.raf = requestAnimationFrame(restoreFocus);
      return;
    }
    refocus.current = null;
    if (want.fallback) document.querySelector<HTMLElement>(want.fallback)?.focus({ preventScroll: true });
  }, []);

  const keepFocus = useCallback((id: string, prefer: string, fallback: string | null = null) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !active.matches(":focus-visible")) return;
    if (active.closest<HTMLElement>("[data-agent-id]")?.dataset["agentId"] !== id) return;
    if (refocus.current) cancelAnimationFrame(refocus.current.raf);
    refocus.current = { id, prefer, fallback, tries: 0, raf: 0 };
  }, []);

  useLayoutEffect(() => {
    restoreFocus();
  });

  useEffect(
    () => () => {
      if (refocus.current) cancelAnimationFrame(refocus.current.raf);
    },
    []
  );

  const togglePin = useCallback((id: string) => {
    keepFocus(id, ".pin-btn");
    const current = pinnedRef.current;
    const wasPinned = current.includes(id);
    const next = wasPinned ? current.filter((x) => x !== id) : [...current, id];
    ranking.current.changedAt = Date.now();
    if (wasPinned) {
      reveal.current = { id, instant: true };
      const rank = ranking.current;
      rank.order = [id, ...rank.order.filter((x) => x !== id)];
      rank.movedAt.set(id, Date.now());
      setLaneOrder(rank.order);
    }
    savePins(sessionRef.current, next);
    const rest = minimizedRef.current.filter((x) => x !== id);
    if (rest.length !== minimizedRef.current.length) savePins(sessionRef.current, rest, MIN_KEY);
    withMotion(() => {
      setPinned(next);
      setMinimized(rest);
    });
  }, [keepFocus]);

  const minimize = useCallback((id: string) => {
    keepFocus(id, "button");
    const next = [...minimizedRef.current.filter((x) => x !== id), id];
    const pins = pinnedRef.current.filter((x) => x !== id);
    savePins(sessionRef.current, next, MIN_KEY);
    savePins(sessionRef.current, pins);
    withMotion(() => {
      setMinimized(next);
      setPinned(pins);
    });
  }, [keepFocus]);

  const restore = useCallback((id: string) => {
    keepFocus(id, ".ctl-min");
    const next = minimizedRef.current.filter((x) => x !== id);
    savePins(sessionRef.current, next, MIN_KEY);
    reveal.current = { id, instant: true };
    withMotion(() => setMinimized(next));
  }, [keepFocus]);

  const close = useCallback((id: string) => {
    keepFocus(id, "button", '[data-testid="drawer-more"]');
    withMotion(() => {
      setExpanded((p) => {
        const n = new Set(p);
        n.delete(id);
        return n;
      });
      setDismissed((p) => new Set(p).add(id));
    });
  }, [keepFocus]);

  const pulse = useCallback((ids: string[]) => {
    setFlash(new Set(ids));
    clearTimeout(ranking.current.flashTimer);
    ranking.current.flashTimer = window.setTimeout(() => setFlash(new Set()), ORDER_FLASH_MS);
  }, []);

  const toggleExpand = useCallback((id: string) => {
    if (tasksRef.current.some((t) => t.id === id)) {
      setOpenTasks((p) => {
        const n = new Set(p);
        if (!n.delete(id)) n.add(id);
        return n;
      });
      return;
    }
    keepFocus(id, ".ctl-close");
    reveal.current = { id, instant: false };
    withMotion(() =>
      setExpanded((p) => {
        const n = new Set(p);
        n.delete(id);
        return n.add(id);
      })
    );
  }, [keepFocus]);

  const reorderPins = useCallback((ids: string[]) => {
    const shown = new Set(ids);
    const next = [...ids, ...pinnedRef.current.filter((id) => !shown.has(id))];
    ranking.current.changedAt = Date.now();
    savePins(sessionRef.current, next);
    setPinned(next);
  }, []);

  const closeTask = useCallback(
    (id: string) =>
      setOpenTasks((p) => {
        if (!p.has(id)) return p;
        const n = new Set(p);
        n.delete(id);
        return n;
      }),
    []
  );
  const closeHelp = useCallback(() => setHelpOpen(false), []);

  const showParent = useCallback(
    (id: string) => {
      const target = agentsRef.current.find((a) => a.id === id);
      if (target && target.role !== "master") {
        if (minimizedRef.current.includes(id)) restore(id);
        else if (laneIdsRef.current.includes(id)) laneRef.current?.reveal(id, false);
        else if (!pinnedRef.current.includes(id) && !isActiveStatus(target.status)) toggleExpand(id);
      }
      pulse([id]);
    },
    [restore, toggleExpand, pulse]
  );

  const collapseAll = useCallback(() => {
    const finished = new Set(agentsRef.current.filter((a) => !isActiveStatus(a.status)).map((a) => a.id));
    const next = pinnedRef.current.filter((id) => !finished.has(id));
    savePins(sessionRef.current, next);
    setPinned(next);
    setExpanded(new Set());
  }, []);

  const onToggle = useCallback(
    (key: keyof Prefs) => {
      if (key === "onlyActive") setOnlyActive((v) => !v);
      else if (key === "noAnim") setNoAnim((v) => !v);
      else if (key === "light") {
        setColorMode((m) => {
          const next = nextColorMode(m);
          saveColorMode(next);
          return next;
        });
      } else enterFullscreen(!fullscreen);
    },
    [enterFullscreen, fullscreen]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFullscreen(false);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTypingTarget(e.target)) return;
      const action = shortcutAction(e.key);
      if (action === "collapseAll") collapseAll();
      else if (action === "export") {
        if (exportRef.current) {
          const link = document.createElement("a");
          link.href = exportRef.current;
          link.download = "";
          link.click();
        }
      }
      else if (action === "help") setHelpOpen((v) => !v);
      else if (action === "toggleMaster") toggleMaster();
      else if (action === "cycleView") cycleView();
      else if (action) onToggle(action);
      else return;
      e.preventDefault();
    };
    const onFs = () => {
      if (!document.fullscreenElement) setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFs);
    };
  }, [onToggle, collapseAll, toggleMaster, cycleView]);

  const counts = { active: 0, done: 0, failed: 0, unknown: 0 };
  for (const a of agents) {
    if (a.status === "done") counts.done += 1;
    else if (a.status === "failed") counts.failed += 1;
    else if (a.status === "unknown") counts.unknown += 1;
    else if (isActiveStatus(a.status)) counts.active += 1;
  }
  for (const task of tasks) if (task.status === "failed") counts.failed += 1;

  const listed = visibleSessions(st.sessions, st.project);
  const effective = st.sessionKey ?? newestActive(listed)?.key ?? null;
  const slash = st.sessionKey ? st.sessionKey.indexOf("/") : -1;
  const exportHref =
    st.sessionKey && slash > 0
      ? `/api/export/${encodeURIComponent(st.sessionKey.slice(0, slash))}/${encodeURIComponent(st.sessionKey.slice(slash + 1))}`
      : null;
  exportRef.current = exportHref;
  const lastEventAt = st.summary?.lastActivityAt ?? st.sessionsLastEventAt;

  const pinnedAgents = pick(layout.pinnedIds);
  const laneAgents = pick(orderedLaneIds);
  const runningTasks = tasks.filter((t) => isActiveStatus(t.status));
  const finishedAgents = pick(layout.finishedIds);
  const finishedTasks = tasks.filter((t) => !isActiveStatus(t.status));
  const finished = finishedOrder([...finishedAgents, ...finishedTasks], st.finishedAt);
  const docked = pick(layout.dockIds);
  const parentOf = (task: { parentId?: string | null }) => (task.parentId ? (byId.get(task.parentId) ?? (st.master?.id === task.parentId ? st.master : null)) : null);
  const dockCount = docked.length + runningTasks.length;
  const rail = masterMin && !fullscreen;
  const reserved = (dockCount > 0 ? DOCK_WIDTH : 0) + (rail ? MASTER_RAIL_WIDTH + (dockCount > 0 ? DRAWER_GAP : 0) : 0);
  const usefulView = usefulRows(pinnedAgents.length, laneAgents.length, (columns, pinnedColumns) => !columnWidths(columns, viewportWidth, !fullscreen && !masterMin, reserved, pinnedColumns).overflow);
  const targetRows = effectiveRows(preferredRows, usefulView);
  const viewRows: ViewRows = targetRows >= heldRows ? targetRows : heldRows;
  viewRef.current = { shown: viewRows, useful: usefulView };
  useEffect(() => {
    if (targetRows === heldRows) return;
    if (targetRows > heldRows) {
      setHeldRows(targetRows);
      return;
    }
    const timer = setTimeout(() => setHeldRows(targetRows), ROWS_HOLD_MS);
    return () => clearTimeout(timer);
  }, [targetRows, heldRows]);
  const widths = columnWidths(gridColumns(pinnedAgents.length, viewRows) + gridColumns(laneAgents.length, viewRows), viewportWidth, !fullscreen && !masterMin, reserved, gridColumns(pinnedAgents.length, viewRows));
  const idle = st.summary !== null && layout.activeCount === 0 && pinnedAgents.length + laneAgents.length === 0 && docked.length === 0;
  useEffect(() => {
    if (!idle) {
      setRested(false);
      return;
    }
    const timer = setTimeout(() => setRested(true), MASTER_WIDE_HOLD_MS);
    return () => clearTimeout(timer);
  }, [idle, st.sessionKey]);
  const settled = st.summary !== null && readyAt.current > 0 && Date.now() - readyAt.current > READY_REST_MS;
  const masterWide = idle && !rail && !fullscreen && (rested || !settled);
  useEffect(() => {
    readyAt.current = st.summary !== null ? Date.now() : 0;
  }, [st.sessionKey, st.summary !== null]);
  const sourceBroken = st.source !== null && !st.source.ok;
  const noSessions = st.source !== null && st.source.ok && st.sessions.length === 0;
  const hasSession = st.summary !== null;
  const sessionMissing = !sourceBroken && !noSessions && !hasSession && st.loaded && st.manualKey !== null && !st.sessions.some((s) => s.key === st.manualKey);
  const drawerShown = !onlyActive && finished.length > 0 && hasSession && !sourceBroken && !noSessions;
  const drawerPressed = openTasks.size > 0 ? new Set([...expanded, ...openTasks]) : expanded;
  const emptyText =
    agents.length === 0 ? t("app.noAgents") : docked.length > 0 ? t("app.allMinimized", { n: docked.length }) : t("app.noActive");

  const motionScope = hasSession && !sourceBroken && !noSessions ? `${st.sessionKey}|${viewportWidth}|${fullscreen}` : "";
  const arrangement = `${layout.pinnedIds.join(",")}|${laneKey}|${widths.colWidth}|${viewRows}`;
  const arranged = useRef(arrangement);
  if (arranged.current !== arrangement) captureMotion();
  useLayoutEffect(() => {
    arranged.current = arrangement;
    playMotion(motionScope);
  });

  let right: React.ReactNode;
  if (sourceBroken && st.source) right = <SourceError source={st.source} />;
  else if (noSessions) right = <NoSessions />;
  else if (sessionMissing) right = <SessionMissing onAuto={() => selectSession(null)} />;
  else if (!hasSession) right = <div className="quiet-hint">{t("app.connecting")}</div>;
  else
    right = (
      <>
        <PinnedGroup agents={pinnedAgents} colWidth={widths.colWidth} maxWidth={laneAgents.length > 0 ? widths.pinnedMax : undefined} rows={viewRows} expanded={expanded} flash={flash} offset={st.clockOffset} onTogglePin={togglePin} onClose={close} onMinimize={minimize} onReorder={reorderPins} />
        {laneAgents.length > 0 || pinnedAgents.length === 0 ? (
          <Lane
            ref={laneRef}
            agents={laneAgents}
            colWidth={widths.colWidth}
            rows={viewRows}
            expanded={expanded}
            leaving={leaving}
            flash={flash}
            offset={st.clockOffset}
            emptyText={emptyText}
            onTogglePin={togglePin}
            onClose={close}
            onMinimize={minimize}
          />
        ) : null}
      </>
    );

  return (
    <div className={`app${fullscreen ? " app-full" : ""}`} data-only-active={onlyActive} data-rows={viewRows} data-rows-max={usefulView} data-rows-preferred={preferredRows}>
      {fullscreen ? null : (
        <Header
          sessions={listed}
          allSessions={st.sessions}
          projectKey={st.project}
          manualKey={st.manualKey}
          effectiveKey={effective}
          online={st.online}
          counts={counts}
          lastEventAt={lastEventAt}
          now={now}
          offset={st.clockOffset}
          prefs={{ onlyActive, noAnim, fullscreen, light: theme === "light" }}
          colorMode={colorMode}
          summary={st.summary}
          quota={st.quota}
          onProject={selectProject}
          onSession={selectSession}
          onToggle={onToggle}
          viewRows={viewRows}
          viewMax={usefulView}
          onCycleView={cycleView}
          helpOpen={helpOpen}
          onHelp={() => setHelpOpen((v) => !v)}
        />
      )}
      <main className="main">
        {fullscreen || sourceBroken || noSessions || sessionMissing ? null : <MasterTile master={st.master} summary={st.summary} width={rail ? MASTER_RAIL_WIDTH : masterWide ? wideMasterWidth(viewportWidth) : widths.masterWidth} wide={masterWide} glide={settled} flash={st.master !== null && flash.has(st.master.id)} minimized={rail} onToggle={toggleMaster} />}
        <div
          className="right"
          onPointerOver={(e) => {
            attention.current.hover = (e.target as HTMLElement).closest<HTMLElement>('[data-testid="agent-tile"]')?.dataset["agentId"] ?? null;
          }}
          onPointerLeave={() => {
            attention.current.hover = null;
          }}
          onFocus={(e) => {
            attention.current.focus = (e.target as HTMLElement).closest<HTMLElement>('[data-testid="agent-tile"]')?.dataset["agentId"] ?? null;
          }}
          onBlur={() => {
            attention.current.focus = null;
          }}
        >
          {right}
        </div>
        {dockCount > 0 && hasSession && !sourceBroken && !noSessions ? <Dock agents={docked} tasks={runningTasks} offset={st.clockOffset} openTasks={openTasks} parentOf={parentOf} onRestore={restore} onToggleTask={toggleExpand} onCloseTask={closeTask} onParent={showParent} /> : null}
      </main>
      {drawerShown ? (
        <FinishedDrawer key={st.sessionKey ?? effective ?? "none"} agents={finished} expandedIds={drawerPressed} onToggle={toggleExpand} />
      ) : null}
      {drawerShown ? <TaskCardDetails tasks={finishedTasks} open={openTasks} offset={st.clockOffset} parentOf={parentOf} onClose={closeTask} onParent={showParent} /> : null}
      <Pets />
      {helpOpen ? <HelpOverlay onClose={closeHelp} /> : null}
      {fullscreen ? (
        <button type="button" className="exit-full" onClick={() => enterFullscreen(false)}>
          {t("app.exitFullscreen")}
        </button>
      ) : null}
    </div>
  );
}
