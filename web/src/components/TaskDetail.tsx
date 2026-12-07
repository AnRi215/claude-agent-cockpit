import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentView } from "../../../shared/protocol";
import { STATUS_INFO, lastTextLine } from "../format";
import { useT } from "../i18n";
import { isActiveStatus } from "../layout";
import { motionOff } from "../transition";
import { Runtime } from "./Runtime";

export const TASK_ANIM_MS = 170;
const CARD_GAP = 4;
const CARD_MIN_WIDTH = 220;
const EDGE = 6;

interface Props {
  task: AgentView;
  parent: AgentView | null;
  offset: number;
  open: boolean;
  anchor: "dock" | "card";
  onClose: (id: string) => void;
  onParent: (id: string) => void;
}

export function taskExitCode(text: string): string | null {
  const m = /exit(?:ed with)?[ -]?(?:code|status)?[: ]+(-?\d+)/i.exec(text);
  return m ? (m[1] as string) : null;
}

export function taskDetailId(id: string): string {
  return `task-detail-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function taskOpener(id: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>("[data-task-opener]")].find((el) => el.dataset["agentId"] === id) ?? null;
}

export function TaskDetail({ task, parent, offset, open, anchor, onClose, onParent }: Props) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  const id = task.id;

  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (motionOff()) {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => setMounted(false), TASK_ANIM_MS + 30);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const active = document.activeElement;
      const from = taskOpener(id);
      if (!active || !(active === from || ref.current?.contains(active))) return;
      e.stopPropagation();
      e.preventDefault();
      onClose(id);
      from?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, id, onClose]);

  useEffect(() => {
    if (!open || anchor !== "dock") return;
    const row = ref.current?.parentElement;
    const scroller = row?.closest<HTMLElement>(".dock-scroll");
    if (!row || !scroller) return;
    const box = row.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    const top = view.top + parseFloat(getComputedStyle(scroller).paddingTop);
    const by = box.top < top ? box.top - top : Math.max(0, Math.min(box.bottom - view.bottom, box.top - top));
    if (by !== 0) scroller.scrollBy({ top: by, behavior: motionOff() ? "instant" : "smooth" });
  }, [open, anchor]);

  useLayoutEffect(() => {
    if (anchor !== "card" || !mounted) return;
    let raf = 0;
    let last = "";
    const place = () => {
      const el = ref.current;
      if (el) {
        const from = taskOpener(id);
        const r = from?.getBoundingClientRect();
        const clip = from?.closest(".drawer-body")?.getBoundingClientRect();
        const shown = r !== undefined && r.width > 0 && (!clip || (r.top < clip.bottom && r.bottom > clip.top));
        const key = shown ? `${Math.round(r.left)}|${Math.round(r.top)}|${Math.round(r.width)}|${window.innerWidth}|${window.innerHeight}` : "";
        if (key !== last) {
          last = key;
          el.hidden = !shown;
          if (shown) {
            const width = Math.min(Math.max(r.width, CARD_MIN_WIDTH), window.innerWidth - 2 * EDGE);
            const left = Math.max(EDGE, Math.min(r.left, window.innerWidth - EDGE - width));
            const bottom = Math.max(EDGE, window.innerHeight - r.top + CARD_GAP);
            el.style.left = `${Math.round(left)}px`;
            el.style.bottom = `${Math.round(bottom)}px`;
            el.style.width = `${Math.round(width)}px`;
            el.style.setProperty("--task-room", `${Math.max(120, Math.round(window.innerHeight - bottom - EDGE))}px`);
          }
        }
      }
      raf = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(raf);
  }, [anchor, mounted, id]);

  if (!open && !mounted) return null;

  const close = () => {
    onClose(id);
    taskOpener(id)?.focus();
  };
  const info = STATUS_INFO[task.status];
  const active = isActiveStatus(task.status);
  const summary = lastTextLine(task.lines.map((l) => ({ kind: "text", text: l.text })));
  const exit = taskExitCode(summary);
  const command = task.command ?? task.title;
  const shortId = id.replace(/^task:/, "");
  const parentName = parent ? (parent.role === "master" ? "Master" : parent.title) : null;

  return (
    <div
      className={`task-detail task-detail-${anchor} task-detail-${task.status}`}
      ref={ref}
      id={taskDetailId(id)}
      role="region"
      aria-label={t("task.label", { id: shortId })}
      data-testid="task-detail"
      data-agent-id={id}
      data-status={task.status}
      data-state={open ? "open" : "closing"}
    >
      <div className="task-detail-clip">
        <div className="task-detail-box">
          <div className="task-detail-head">
            <span className="chip" translate="no">
              TASK
            </span>
            <span className="task-detail-title" translate="no">
              {shortId}
            </span>
            <span className="rule" aria-hidden="true" />
            <button type="button" className="ctl-btn ctl-close" aria-label={t("common.close")} title={t("common.closeEsc")} onClick={close}>
              <span aria-hidden="true">[×]</span>
            </button>
          </div>
          <div className="task-detail-command" data-testid="task-command" translate="no" aria-label={t("task.command")}>
            <span className="task-bang" aria-hidden="true">
              !{" "}
            </span>
            {command}
          </div>
          {task.description && task.description !== command ? <p className="task-detail-desc">{task.description}</p> : null}
          <dl className="task-detail-list">
            <dt>{t("task.status")}</dt>
            <dd className={`task-status status-${task.status}`}>
              <span aria-hidden="true">{info.icon ? `${info.icon} ` : ""}</span>
              {info.line}
            </dd>
            <dt>{!active ? t("task.duration") : task.status === "unknown" ? t("task.startedAgo") : t("task.runningFor")}</dt>
            <dd>
              <Runtime agent={task} offset={offset} />
            </dd>
            {!active ? (
              <>
                <dt>{t("task.exitCode")}</dt>
                <dd>{exit ?? (task.status === "done" ? t("task.exitByStatus") : t("common.unknown"))}</dd>
              </>
            ) : null}
            {summary ? (
              <>
                <dt>{t("task.message")}</dt>
                <dd>{summary}</dd>
              </>
            ) : null}
            <dt>{t("task.startedBy")}</dt>
            <dd>
              {parent && parentName ? (
                <button type="button" className="task-parent" data-testid="task-parent" title={t("task.showColumn")} onClick={() => onParent(parent.id)}>
                  {parentName} <span aria-hidden="true">→</span>
                </button>
              ) : (
                t("common.unknown")
              )}
            </dd>
          </dl>
          <p className="task-detail-note">{task.status === "unknown" ? t("task.unclear") : ""}
            {t("task.noOutput")}</p>
        </div>
      </div>
    </div>
  );
}

interface CardDetailsProps {
  tasks: AgentView[];
  open: ReadonlySet<string>;
  offset: number;
  parentOf: (task: AgentView) => AgentView | null;
  onClose: (id: string) => void;
  onParent: (id: string) => void;
}

export function TaskCardDetails({ tasks, open, offset, parentOf, onClose, onParent }: CardDetailsProps) {
  return (
    <>
      {tasks.map((task) => (
        <TaskDetail key={task.id} task={task} parent={parentOf(task)} offset={offset} open={open.has(task.id)} anchor="card" onClose={onClose} onParent={onParent} />
      ))}
    </>
  );
}
