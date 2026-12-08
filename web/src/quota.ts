import type { QuotaEvent, QuotaWindow, TokenUsage } from "../../shared/protocol";
import type { Lang } from "./i18n";

export const QUOTA_STALE_MS = 15 * 60 * 1000;
export const QUOTA_WARN_PCT = 70;
export const QUOTA_HOT_PCT = 85;

export type QuotaLevel = "ok" | "warn" | "hot";

export function quotaPercent(usedPct: number): number {
  if (!Number.isFinite(usedPct)) return 0;
  return Math.round(Math.min(100, Math.max(0, usedPct)));
}

export function quotaLevel(usedPct: number): QuotaLevel {
  const pct = quotaPercent(usedPct);
  if (pct >= QUOTA_HOT_PCT) return "hot";
  if (pct >= QUOTA_WARN_PCT) return "warn";
  return "ok";
}

export interface QuotaView {
  fiveHour?: QuotaWindow;
  sevenDay?: QuotaWindow;
  receivedAt: number;
  stale: boolean;
}

export function quotaView(q: QuotaEvent | null | undefined, now: number): QuotaView | null {
  if (!q) return null;
  const fiveHour = q.fiveHour && q.fiveHour.resetsAt > now ? q.fiveHour : undefined;
  const sevenDay = q.sevenDay && q.sevenDay.resetsAt > now ? q.sevenDay : undefined;
  if (!fiveHour && !sevenDay) return null;
  const view: QuotaView = { receivedAt: q.receivedAt, stale: now - q.receivedAt > QUOTA_STALE_MS };
  if (fiveHour) view.fiveHour = fiveHour;
  if (sevenDay) view.sevenDay = sevenDay;
  return view;
}

export function usageTotal(u: TokenUsage | undefined): number {
  if (!u) return 0;
  return u.input + u.output + u.cacheRead + u.cacheWrite;
}

export function sameUsage(a: TokenUsage | undefined, b: TokenUsage | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;
}

const UNITS: ReadonlyArray<readonly [number, string]> = [
  [1e12, "T"],
  [1e9, "B"],
  [1e6, "M"],
  [1e3, "k"]
];

const compactFormats = new Map<string, Intl.NumberFormat>();

function numberFormat(lang: Lang, digits: number): Intl.NumberFormat {
  const key = `${lang}-${digits}`;
  let f = compactFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(lang, { maximumFractionDigits: digits, minimumFractionDigits: 0, useGrouping: true });
    compactFormats.set(key, f);
  }
  return f;
}

export function formatTokens(n: number, lang: Lang): string {
  const v = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
  if (v < 1000) return String(v);
  for (let i = UNITS.length - 1; i >= 0; i--) {
    const [size, unit] = UNITS[i]!;
    const next = UNITS[i - 1];
    const scaled = v / size;
    const digits = scaled < 100 ? 1 : 0;
    const rounded = Number(scaled.toFixed(digits));
    if (next && rounded >= 1000) continue;
    return `${numberFormat(lang, digits).format(rounded)}${unit}`;
  }
  return numberFormat(lang, 0).format(v);
}

export function formatTokensFull(n: number, lang: Lang): string {
  return numberFormat(lang, 0).format(Math.max(0, Math.floor(n)));
}
