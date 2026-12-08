import type { QuotaEvent, SessionSummary } from "../../../shared/protocol";
import { agoText, formatClock, relativeTime } from "../format";
import { blurAfterPointer } from "../inputModality";
import { useLang, useT, type Lang } from "../i18n";
import { FeedToggle } from "../pets/Pets";
import type { ColorMode } from "../theme";
import { useTick } from "../ticker";
import { HeaderUsage } from "./Usage";

export interface Prefs {
  onlyActive: boolean;
  noAnim: boolean;
  fullscreen: boolean;
  light: boolean;
}

interface Props {
  sessions: SessionSummary[];
  allSessions: SessionSummary[];
  projectKey: string | null;
  manualKey: string | null;
  effectiveKey: string | null;
  online: boolean;
  counts: { active: number; done: number; failed: number; unknown: number };
  lastEventAt: number | null;
  now: number;
  offset: number;
  prefs: Prefs;
  onProject: (key: string | null) => void;
  onSession: (key: string | null) => void;
  onToggle: (key: keyof Prefs) => void;
  helpOpen: boolean;
  onHelp: () => void;
  viewRows?: 1 | 2 | 3;
  viewMax?: 1 | 2 | 3;
  onCycleView?: () => void;
  colorMode?: ColorMode;
  summary?: SessionSummary | null;
  quota?: QuotaEvent | null;
}

const startFormats: Record<Lang, Intl.DateTimeFormat> = {
  de: new Intl.DateTimeFormat("de", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
  en: new Intl.DateTimeFormat("en", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
};

function sessionLabel(s: SessionSummary, now: number, lang: Lang): string {
  const started = s.startedAt ? startFormats[lang].format(s.startedAt) : "";
  const parts = [s.projectName, started, s.sessionId.slice(0, 8), relativeTime(s.lastActivityAt ?? s.startedAt, now)].filter(Boolean);
  return `${s.active ? "● " : ""}${parts.join(" · ")}`;
}

const ROWS_LABEL = { 1: "header.mode1", 2: "header.mode2", 3: "header.mode3" } as const;
const COLOR_LABEL = { auto: "header.colorAuto", dark: "header.colorDark", light: "header.colorLight" } as const;

function Ago({ ts, offset }: { ts: number | null; offset: number }) {
  useTick();
  return <>{agoText(ts, Date.now() + offset)}</>;
}

function Sep() {
  return (
    <span className="sep" aria-hidden="true">
      │
    </span>
  );
}

export function Header({ sessions, allSessions, projectKey, manualKey, effectiveKey, online, counts, lastEventAt, now, offset, prefs, onProject, onSession, onToggle, helpOpen, onHelp, viewRows = 1, viewMax = 3, onCycleView, colorMode = "auto", summary = null, quota = null }: Props) {
  const lang = useLang();
  const t = useT();
  const projects = new Map<string, string>();
  for (const s of allSessions) if (!projects.has(s.projectKey)) projects.set(s.projectKey, s.projectName);
  const sessionValue = manualKey ?? "";
  const toggle = (key: keyof Prefs, hint: string, label: string, title: string, text: string) => (
    <button type="button" className="key" data-key={hint} aria-label={label} aria-pressed={prefs[key]} aria-keyshortcuts={hint} title={t("header.keyHint", { label: title, key: hint })} onClick={() => onToggle(key)}>
      {text}
    </button>
  );
  const auto = manualKey === null ? sessions.find((s) => s.key === effectiveKey) : undefined;
  const sessionHint = auto ? t("header.autoPicked", { label: sessionLabel(auto, now, lang) }) : t("header.pickSession");
  const absolute = lastEventAt ? `${t("header.lastEvent")} ${formatClock(lastEventAt)}` : t("header.noEvent");
  return (
    <header className="header">
      <h1 className="app-name" translate="no">
        Agent Cockpit
      </h1>
      <Sep />
      <nav className="crumbs" aria-label={t("header.selection")}>
        <label className="field">
          <select aria-label={t("header.project")} name="project" autoComplete="off" value={projectKey ?? ""} onChange={(e) => { onProject(e.target.value || null); blurAfterPointer(e.target); }}>
            <option value="">{t("header.allProjects")}</option>
            {[...projects.entries()].map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <span className="crumb-sep" aria-hidden="true">
          ›
        </span>
        <label className="field field-session">
          <select aria-label={t("header.session")} name="session" title={sessionHint} autoComplete="off" value={sessionValue} onChange={(e) => { onSession(e.target.value || null); blurAfterPointer(e.target); }}>
            <option value="">{t("header.auto")}</option>
            {sessions.map((s) => (
              <option key={s.key} value={s.key}>
                {sessionLabel(s, now, lang)}
              </option>
            ))}
            {manualKey && !sessions.some((s) => s.key === manualKey) ? <option value={manualKey}>{manualKey}</option> : null}
          </select>
        </label>
      </nav>
      <Sep />
      <div className="counters" data-testid="header-counters">
        <span className="cnt cnt-active">
          {counts.active}
          <span className="cnt-word"> {t("header.active")}</span>
        </span>
        <span className="dot" aria-hidden="true">
          ·
        </span>
        <span className="cnt cnt-done" title={`${counts.done} ${t("header.done")}`}>
          {counts.done}
          <span className="cnt-word"> {t("header.done")}</span>
        </span>
        <span className="dot" aria-hidden="true">
          ·
        </span>
        <span className={`cnt cnt-fail${counts.failed > 0 ? " cnt-hot" : ""}`} data-testid="header-failed" title={t("header.failedTitle", { n: counts.failed })}>
          {counts.failed}
          <span className="cnt-word"> {t("header.failed")}</span>
        </span>
        {counts.unknown > 0 ? (
          <>
            <span className="dot" aria-hidden="true">
              ·
            </span>
            <span className="cnt cnt-unk" title={`${counts.unknown} ${t("header.unknown")}`}>
              {counts.unknown}
              <span className="cnt-word"> {t("header.unknown")}</span>
            </span>
          </>
        ) : null}
      </div>
      <HeaderUsage usage={summary?.usage} quota={quota} offset={offset} />
      <Sep />
      <div className="live">
        <span className={`conn ${online ? "conn-on" : "conn-off"}`} data-testid="conn-indicator" title={effectiveKey ?? ""}>
          {online ? "● live" : "○ offline"}
        </span>
        <span className="dot" aria-hidden="true">
          ·
        </span>
        <span className="last-event" title={absolute}>
          <span className="sr-only">{t("header.lastEvent")} </span>
          <Ago ts={lastEventAt} offset={offset} />
        </span>
      </div>
      <div className="spacer" />
      <div className="toggles" role="toolbar" aria-label={t("header.toolbar")}>
        <button type="button" className="key" data-key="c" data-testid="color-toggle" data-mode={colorMode} data-theme={prefs.light ? "light" : "dark"} aria-label={t(COLOR_LABEL[colorMode])} aria-keyshortcuts="c" title={t("header.keyHint", { label: t("key.light"), key: "c" })} onClick={() => onToggle("light")}>
          {t("header.view")}
        </button>
        {onCycleView ? (
          <button type="button" className={`key${viewMax <= 1 ? " key-disabled" : ""}`} data-key="v" data-testid="view-toggle" data-rows={viewRows} data-max={viewMax} aria-label={t(ROWS_LABEL[viewRows])} aria-pressed={viewRows > 1} aria-disabled={viewMax <= 1} aria-keyshortcuts="v" title={viewMax <= 1 ? t("header.modeLocked") : t("header.keyHint", { label: t("key.view"), key: "v" })} onClick={onCycleView}>
            {t("header.mode")}
          </button>
        ) : null}
        {toggle("fullscreen", "f", t("header.fullscreenLabel"), t("header.fullscreenLabel"), t("header.fullscreen"))}
        <FeedToggle />
        <button type="button" className="key" data-key="h" data-testid="help-toggle" aria-label={t("header.helpLabel")} aria-haspopup="dialog" aria-expanded={helpOpen} aria-keyshortcuts="h ?" title={t("header.keyHint", { label: t("header.helpLabel"), key: "h" })} onClick={onHelp}>
          {t("header.help")}
        </button>
      </div>
    </header>
  );
}
