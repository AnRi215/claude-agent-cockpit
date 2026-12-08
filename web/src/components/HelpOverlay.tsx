import { useEffect, useRef } from "react";
import type { AgentStatus, StreamLine } from "../../../shared/protocol";
import { STATUS_INFO, agentColorIndex, roleFor, type RoleLabel } from "../format";
import type { ToolState } from "../highlight";
import { LANGS, setLang, useLang, useT, type TextKey } from "../i18n";
import { OTHER_KEYS, SHORTCUTS, isTypingTarget, shortcutAction } from "../shortcuts";
import { AGENT_COLOR_COUNT } from "../theme";
import { PinIcon } from "./PinIcon";
import { LineRow } from "./StreamView";

const ROLES: ReadonlyArray<{ role: RoleLabel; tone: string; text: TextKey }> = [
  { role: roleFor({ role: "master", agentType: "" }), tone: "help-tone-master", text: "help.role.master" },
  { role: roleFor({ role: "agent", agentType: "general-purpose" }), tone: `ag-${agentColorIndex(1)}`, text: "help.role.agent" },
  { role: roleFor({ role: "agent", agentType: "general-purpose", workflowId: "w" }), tone: `ag-${agentColorIndex(2)}`, text: "help.role.worker" },
  { role: roleFor({ role: "agent", agentType: "Explore" }), tone: `ag-${agentColorIndex(3)}`, text: "help.role.explore" },
  { role: roleFor({ role: "agent", agentType: "Plan" }), tone: `ag-${agentColorIndex(4)}`, text: "help.role.plan" },
  { role: roleFor({ role: "agent", agentType: "task", kind: "task" }), tone: "help-tone-task", text: "help.role.task" }
];

const STATUS_TEXT: ReadonlyArray<{ status: AgentStatus; text: TextKey }> = [
  { status: "running", text: "help.st.running" },
  { status: "waiting", text: "help.st.waiting" },
  { status: "queued", text: "help.st.queued" },
  { status: "done", text: "help.st.done" },
  { status: "failed", text: "help.st.failed" },
  { status: "unknown", text: "help.st.unknown" }
];

function sample(text: string): ReadonlyArray<{ line: StreamLine; state?: ToolState }> {
  return [
    { line: { seq: 1, ts: 0, kind: "text", text } },
    { line: { seq: 2, ts: 0, kind: "tool", tool: "Bash", text: "Bash npm test" }, state: "done" },
    { line: { seq: 3, ts: 0, kind: "result", text: "42 passed, 0 failed (1.8s)" } },
    { line: { seq: 4, ts: 0, kind: "tool", tool: "Edit", text: "Edit web/src/theme.ts" }, state: "done" },
    { line: { seq: 5, ts: 0, kind: "result", text: '-  accent: "#d97757",\n+  accent: "#e2866a",' } },
    { line: { seq: 6, ts: 0, kind: "tool", tool: "Write", text: "Write dist/out.json" }, state: "error" },
    { line: { seq: 7, ts: 0, kind: "error", text: "Permission denied" } }
  ];
}

const QUOTA_SAMPLES: ReadonlyArray<{ level: "ok" | "warn" | "hot"; pct: number; text: TextKey }> = [
  { level: "ok", pct: 42, text: "help.quota.ok" },
  { level: "warn", pct: 76, text: "help.quota.warn" },
  { level: "hot", pct: 91, text: "help.quota.hot" }
];

const STATUSLINE_COMMAND = "node hooks/install-hooks.mjs --statusline --target <project>/.claude/settings.local.json --apply";

const SWATCHES = Array.from({ length: AGENT_COLOR_COUNT }, (_, i) => agentColorIndex(i + 1));

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function Section({ title, wide = false, children }: { title: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <section className={`help-sec${wide ? " help-wide" : ""}`} aria-label={title}>
      <h3 className="help-h">{title}</h3>
      {children}
    </section>
  );
}

function Mark({ state }: { state: ToolState | "text" }) {
  return (
    <span className={state === "text" ? "ln-text" : `ln-tool tool-${state}`} aria-hidden="true">
      <span className="ln-mark">⏺</span>
    </span>
  );
}

function LangSwitch() {
  const lang = useLang();
  const t = useT();
  return (
    <div className="help-lang" role="group" aria-label={t("help.lang")} data-testid="help-lang">
      {LANGS.map((l, i) => (
        <span key={l} className="help-lang-item">
          {i > 0 ? (
            <span className="help-lang-sep" aria-hidden="true">
              |
            </span>
          ) : null}
          <button type="button" className="help-lang-btn" lang={l} aria-pressed={lang === l} data-lang={l} onClick={() => setLang(l)}>
            {l.toUpperCase()}
          </button>
        </span>
      ))}
    </div>
  );
}

export function HelpOverlay({ onClose }: { onClose: () => void }) {
  const windowRef = useRef<HTMLDivElement>(null);
  const t = useT();

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    windowRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      const box = windowRef.current;
      if (!box) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "Tab") {
        const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)];
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = at === -1 ? (e.shiftKey ? items.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + items.length) % items.length;
        e.preventDefault();
        items[next]?.focus();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !isTypingTarget(e.target) && shortcutAction(e.key) === "help") {
        e.preventDefault();
        onClose();
      }
      e.stopPropagation();
    };
    const onDown = (e: PointerEvent) => e.stopPropagation();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      const back = opener?.isConnected && opener !== document.body ? opener : document.querySelector<HTMLElement>('[data-testid="help-toggle"]');
      back?.focus();
    };
  }, [onClose]);

  return (
    <div
      className="help-backdrop"
      data-testid="help-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="help-window" ref={windowRef} role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby="help-title" data-testid="help-overlay">
        <div className="help-head">
          <h2 className="help-title" id="help-title">
            {t("help.title")}
          </h2>
          <span className="rule" aria-hidden="true" />
          <LangSwitch />
          <button type="button" className="ctl-btn ctl-close help-close" aria-label={t("help.close")} title={t("help.closeTitle")} onClick={onClose}>
            <span aria-hidden="true">[×]</span>
          </button>
        </div>
        <div className="help-body" tabIndex={0} aria-label={t("help.content")}>
          <Section title={t("help.roles")}>
            <dl className="help-list help-roles">
              {ROLES.map((r) => (
                <div key={r.role} className="help-row" data-testid="help-role">
                  <dt className={r.tone}>
                    <span className="chip" translate="no">
                      {r.role}
                    </span>
                  </dt>
                  <dd>{t(r.text)}</dd>
                </div>
              ))}
            </dl>
            <div className="help-swatches" aria-hidden="true">
              {SWATCHES.map((n) => (
                <span key={n} className={`help-swatch ag-${n}`} />
              ))}
            </div>
          </Section>

          <Section title={t("help.status")}>
            <dl className="help-list help-status-list">
              {STATUS_TEXT.map(({ status, text }) => (
                <div key={status} className="help-row">
                  <dt className={`help-status status-${status}`}>
                    <span className="status-glyph" aria-hidden="true">
                      {STATUS_INFO[status].icon}
                    </span>
                    <span>{STATUS_INFO[status].line}</span>
                  </dt>
                  <dd>{t(text)}</dd>
                </div>
              ))}
              <div className="help-row" data-testid="help-fail">
                <dt className="help-status help-fail">
                  <span className="status-glyph" aria-hidden="true">
                    ✕
                  </span>
                  <span>{t("help.fail.label")}</span>
                </dt>
                <dd>{t("help.fail.text")}</dd>
              </div>
            </dl>
          </Section>

          <Section title={t("help.stream")} wide>
            <div className="help-stream">
              <div className="help-sample" aria-hidden="true">
                {sample(t("help.sample.text")).map(({ line, state }) => (
                  <LineRow key={line.seq} line={line} fresh={false} state={state} />
                ))}
              </div>
              <ul className="help-legend">
                <li>
                  <Mark state="text" /> {t("help.lg.text")}
                </li>
                <li>
                  <Mark state="done" /> {t("help.lg.done")} <Mark state="error" /> {t("help.lg.error")} <Mark state="active" /> {t("help.lg.active")}
                </li>
                <li>
                  <span className="help-glyph">⎿</span> {t("help.lg.result")}
                </li>
                <li>
                  <span className="row row-add help-inline">+</span> <span className="row row-del help-inline">−</span> {t("help.lg.diff")}
                </li>
                <li>
                  <span className="tk tk-path">{t("help.lg.path")}</span> <span className="tk tk-code">`code`</span> <span className="tk tk-num">42</span>
                </li>
                <li>
                  <span className="tool-bash">
                    <span className="ln-name">Bash</span>
                  </span>{" "}
                  {t("help.lg.bash")}
                </li>
              </ul>
            </div>
          </Section>

          <Section title={t("help.controls")} wide>
            <dl className="help-list help-controls">
              <div className="help-row">
                <dt>
                  <span className="help-ctl">
                    [<PinIcon pinned={false} />]
                  </span>
                </dt>
                <dd>{t("help.ctl.pin")}</dd>
              </div>
              <div className="help-row">
                <dt>
                  <span className="help-ctl">[—]</span>
                </dt>
                <dd>{t("help.ctl.min")}</dd>
              </div>
              <div className="help-row">
                <dt>
                  <span className="help-ctl">[×]</span>
                </dt>
                <dd>{t("help.ctl.close")}</dd>
              </div>
              <div className="help-row">
                <dt>{t("help.ctl.card")}</dt>
                <dd>{t("help.ctl.cardText")}</dd>
              </div>
              <div className="help-row">
                <dt>{t("help.ctl.stack")}</dt>
                <dd>
                  <span className="help-more">{t("help.ctl.more")}</span> {t("help.ctl.moreText")}
                </dd>
              </div>
              <div className="help-row">
                <dt>{t("help.ctl.drag")}</dt>
                <dd>{t("help.ctl.dragText")}</dd>
              </div>
              <div className="help-row">
                <dt>{t("help.ctl.row")}</dt>
                <dd>{t("help.ctl.rowText")}</dd>
              </div>
              <div className="help-row">
                <dt className="help-tone-task">
                  <span className="chip">TASK</span>
                </dt>
                <dd>{t("help.ctl.task")}</dd>
              </div>
            </dl>
            <p className="help-note" data-testid="help-auto">
              <span className="help-auto">{t("header.auto")}</span>: {t("help.auto")}
            </p>
          </Section>

          <Section title={t("help.quota")} wide>
            <div className="help-quota" data-testid="help-quota">
              <p className="help-note">{t("help.quota.tokens")}</p>
              <p className="help-note">{t("help.quota.bars")}</p>
              <dl className="help-list help-quota-list">
                {QUOTA_SAMPLES.map((q) => (
                  <div key={q.level} className="help-row">
                    <dt>
                      <span className={`quota quota-${q.level}`} aria-hidden="true">
                        <span className="quota-label">5h</span>
                        <span className="quota-bar">
                          <span className="quota-fill" style={{ width: `${q.pct}%` }} />
                        </span>
                        <span className="quota-pct">{q.pct}&thinsp;%</span>
                      </span>
                    </dt>
                    <dd>{t(q.text)}</dd>
                  </div>
                ))}
              </dl>
              <p className="help-note">{t("help.quota.setup")}</p>
              <code className="help-cmd" translate="no">
                {STATUSLINE_COMMAND}
              </code>
              <p className="help-note">{t("help.quota.stale")}</p>
            </div>
          </Section>

          <Section title={t("help.keys")} wide>
            <dl className="help-list help-keys" data-testid="help-keys">
              {SHORTCUTS.map((s) => (
                <div key={s.action} className="help-row">
                  <dt>
                    {s.keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </dt>
                  <dd>{t(s.label)}</dd>
                </div>
              ))}
              {OTHER_KEYS.map((k) => (
                <div key={k.label} className="help-row">
                  <dt>
                    <kbd>{typeof k.keys === "string" ? k.keys : t(k.keys.text)}</kbd>
                  </dt>
                  <dd>{t(k.label)}</dd>
                </div>
              ))}
            </dl>
            <p className="help-note" data-testid="help-view-note">
              <kbd>v</kbd> {t("help.viewNote")}
            </p>
          </Section>
        </div>
      </div>
    </div>
  );
}
