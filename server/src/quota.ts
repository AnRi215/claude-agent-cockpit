import type { QuotaEvent, QuotaWindow } from "../../shared/protocol.js";

const MAX_RESETS_AT_SEC = 32_503_680_000;

export interface StatuslineInput {
  hasRateLimits: boolean;
  fiveHour?: QuotaWindow;
  sevenDay?: QuotaWindow;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseWindow(v: unknown): QuotaWindow | undefined {
  if (!isObj(v)) return undefined;
  const pct = v["used_percentage"];
  const resets = v["resets_at"];
  if (typeof pct !== "number" || !Number.isFinite(pct)) return undefined;
  if (typeof resets !== "number" || !Number.isFinite(resets) || resets <= 0 || resets > MAX_RESETS_AT_SEC) return undefined;
  return { usedPct: Math.min(100, Math.max(0, pct)), resetsAt: Math.round(resets * 1000) };
}

export function parseStatusline(input: unknown): StatuslineInput | null {
  if (!isObj(input)) return null;
  const limits = input["rate_limits"];
  if (!isObj(limits)) return { hasRateLimits: false };
  const out: StatuslineInput = { hasRateLimits: true };
  const five = parseWindow(limits["five_hour"]);
  const seven = parseWindow(limits["seven_day"]);
  if (five) out.fiveHour = five;
  if (seven) out.sevenDay = seven;
  if (!five && !seven) out.hasRateLimits = false;
  return out;
}

export function currentQuota(q: QuotaEvent | null, now: number): QuotaEvent | null {
  if (!q) return null;
  const out: QuotaEvent = { receivedAt: q.receivedAt };
  if (q.fiveHour && q.fiveHour.resetsAt > now) out.fiveHour = q.fiveHour;
  if (q.sevenDay && q.sevenDay.resetsAt > now) out.sevenDay = q.sevenDay;
  return out.fiveHour || out.sevenDay ? out : null;
}

function pctText(w: QuotaWindow): string {
  return `${Math.round(w.usedPct)} %`;
}

export function statuslineText(input: StatuslineInput | null): string {
  const parts = ["Cockpit"];
  if (input?.fiveHour) parts.push(`5h ${pctText(input.fiveHour)}`);
  if (input?.sevenDay) parts.push(`7d ${pctText(input.sevenDay)}`);
  return parts.join(" · ");
}

export class QuotaStore {
  private value: QuotaEvent | null = null;
  private rev = 0;

  constructor(private readonly clock: () => number = Date.now) {}

  get revision(): number {
    return this.rev;
  }

  update(input: StatuslineInput): boolean {
    if (!input.hasRateLimits) return false;
    const next: QuotaEvent = { receivedAt: this.clock() };
    if (input.fiveHour) next.fiveHour = { ...input.fiveHour };
    if (input.sevenDay) next.sevenDay = { ...input.sevenDay };
    this.value = next;
    this.rev += 1;
    return true;
  }

  current(now: number = this.clock()): QuotaEvent | null {
    return currentQuota(this.value, now);
  }
}
