import type { QuotaEvent, QuotaWindow, TokenUsage } from "../../../shared/protocol";
import { agoText } from "../format";
import { useLang, useT, type Lang, type Translate } from "../i18n";
import { formatTokens, formatTokensFull, quotaLevel, quotaPercent, quotaView, usageTotal } from "../quota";
import { useTick } from "../ticker";

export function usageTitle(t: Translate, lang: Lang, usage: TokenUsage, scope: "session" | "agent"): string {
  const total = formatTokensFull(usageTotal(usage), lang);
  const head = scope === "session" ? t("usage.sessionTitle", { total }) : t("usage.agentTitle", { total });
  const breakdown = t("usage.breakdown", {
    input: formatTokensFull(usage.input, lang),
    output: formatTokensFull(usage.output, lang),
    cacheRead: formatTokensFull(usage.cacheRead, lang),
    cacheWrite: formatTokensFull(usage.cacheWrite, lang)
  });
  return `${head}\n${breakdown}`;
}

export function UsageAmount({ usage, className = "" }: { usage: TokenUsage | undefined; className?: string }) {
  const t = useT();
  const lang = useLang();
  if (!usage || usageTotal(usage) <= 0) return null;
  return (
    <span className={`sub-usage ${className}`.trim()} data-testid="agent-usage" title={usageTitle(t, lang, usage, "agent")}>
      {t("usage.tokens", { n: formatTokens(usageTotal(usage), lang) })}
    </span>
  );
}

const resetFormats = new Map<string, Intl.DateTimeFormat>();

function resetText(ts: number, now: number, lang: Lang): string {
  const sameDay = new Date(ts).toDateString() === new Date(now).toDateString();
  const key = `${lang}-${sameDay}`;
  let f = resetFormats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(lang, sameDay ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    resetFormats.set(key, f);
  }
  return f.format(ts);
}

function Bar({ id, label, name, w, now, stale, staleText }: { id: string; label: string; name: string; w: QuotaWindow; now: number; stale: boolean; staleText: string }) {
  const t = useT();
  const lang = useLang();
  const pct = quotaPercent(w.usedPct);
  const level = quotaLevel(w.usedPct);
  const title = [t("quota.title", { name, pct, reset: resetText(w.resetsAt, now, lang) }), stale ? staleText : "", t("quota.source")].filter(Boolean).join("\n");
  return (
    <span className={`quota quota-${level}`} data-testid={`quota-${id}`} data-level={level} data-pct={pct} title={title}>
      <span className="quota-label">{label}</span>
      <span className="quota-bar" role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span className="quota-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="quota-pct">{pct}&thinsp;%</span>
    </span>
  );
}

export function HeaderUsage({ usage, quota, offset }: { usage: TokenUsage | undefined; quota: QuotaEvent | null; offset: number }) {
  useTick();
  const t = useT();
  const lang = useLang();
  const now = Date.now() + offset;
  const view = quotaView(quota, now);
  const total = usageTotal(usage);
  if (total <= 0 && !view) return null;
  const tokenTitle = [usage && total > 0 ? usageTitle(t, lang, usage, "session") : "", view ? "" : t("quota.setupHint")].filter(Boolean).join("\n");
  const staleText = view ? t("quota.stale", { ago: agoText(view.receivedAt, now, lang) }) : "";
  return (
    <>
      <span className="sep" aria-hidden="true">
        │
      </span>
      <div className={`usage${view?.stale ? " usage-stale" : ""}`} data-testid="header-usage" data-quota={view ? (view.stale ? "stale" : "fresh") : "none"}>
        {total > 0 ? (
          <span className="usage-total" data-testid="session-usage" title={tokenTitle} aria-label={`${t("usage.sessionLabel")}: ${formatTokensFull(total, lang)}`}>
            {t("usage.tokens", { n: formatTokens(total, lang) })}
          </span>
        ) : (
          <span className="usage-total usage-empty" title={tokenTitle}>
            {t("usage.tokens", { n: "0" })}
          </span>
        )}
        {view?.fiveHour || view?.sevenDay ? (
          <span className="dot" aria-hidden="true">
            ·
          </span>
        ) : null}
        {view?.fiveHour ? <Bar id="5h" label={t("quota.fiveHour")} name={t("quota.fiveHourName")} w={view.fiveHour} now={now} stale={view.stale} staleText={staleText} /> : null}
        {view?.sevenDay ? <Bar id="7d" label={t("quota.sevenDay")} name={t("quota.sevenDayName")} w={view.sevenDay} now={now} stale={view.stale} staleText={staleText} /> : null}
        {view?.stale ? (
          <span className="quota-age" data-testid="quota-age">
            {staleText}
          </span>
        ) : null}
      </div>
      </>
  );
}
