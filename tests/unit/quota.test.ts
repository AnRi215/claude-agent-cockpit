import { describe, expect, it } from "vitest";
import { QuotaStore, currentQuota, parseStatusline, statuslineText } from "../../server/src/quota.js";

const NOW = 1_800_000_000_000;
const inSec = (ms: number) => (NOW + ms) / 1000;

describe("parseStatusline", () => {
  it("reads both windows and converts resets_at to milliseconds", () => {
    const r = parseStatusline({
      session_id: "S",
      model: { display_name: "Opus" },
      rate_limits: { five_hour: { used_percentage: 42.4, resets_at: inSec(3_600_000) }, seven_day: { used_percentage: 18, resets_at: inSec(86_400_000) } }
    });
    expect(r).toEqual({ hasRateLimits: true, fiveHour: { usedPct: 42.4, resetsAt: NOW + 3_600_000 }, sevenDay: { usedPct: 18, resetsAt: NOW + 86_400_000 } });
  });

  it("clamps percentages to 0..100", () => {
    const r = parseStatusline({ rate_limits: { five_hour: { used_percentage: 140, resets_at: 2e9 }, seven_day: { used_percentage: -5, resets_at: 2e9 } } });
    expect(r?.fiveHour?.usedPct).toBe(100);
    expect(r?.sevenDay?.usedPct).toBe(0);
  });

  it("drops invalid windows and keeps a valid one", () => {
    for (const bad of [null, "x", {}, { used_percentage: "5", resets_at: 2e9 }, { used_percentage: 5 }, { used_percentage: Number.NaN, resets_at: 2e9 }, { used_percentage: 5, resets_at: -1 }, { used_percentage: 5, resets_at: 1e300 }]) {
      const r = parseStatusline({ rate_limits: { five_hour: bad, seven_day: { used_percentage: 7, resets_at: 2e9 } } });
      expect(r?.fiveHour, JSON.stringify(bad)).toBeUndefined();
      expect(r?.sevenDay?.usedPct).toBe(7);
    }
  });

  it("handles missing rate_limits and non-objects", () => {
    expect(parseStatusline({ session_id: "S" })).toEqual({ hasRateLimits: false });
    expect(parseStatusline({ rate_limits: { five_hour: null } })).toEqual({ hasRateLimits: false });
    for (const v of [null, 1, "x", [], true]) expect(parseStatusline(v)).toBeNull();
  });
});

describe("statuslineText", () => {
  it("prints the windows that are present", () => {
    expect(statuslineText({ hasRateLimits: true, fiveHour: { usedPct: 41.6, resetsAt: 1 }, sevenDay: { usedPct: 18, resetsAt: 1 } })).toBe("Cockpit · 5h 42 % · 7d 18 %");
    expect(statuslineText({ hasRateLimits: true, sevenDay: { usedPct: 3, resetsAt: 1 } })).toBe("Cockpit · 7d 3 %");
    expect(statuslineText({ hasRateLimits: false })).toBe("Cockpit");
    expect(statuslineText(null)).toBe("Cockpit");
  });
});

describe("quota freshness on the server", () => {
  it("drops windows whose reset time has passed", () => {
    const q = { receivedAt: NOW, fiveHour: { usedPct: 50, resetsAt: NOW + 1000 }, sevenDay: { usedPct: 10, resetsAt: NOW + 10_000 } };
    expect(currentQuota(q, NOW)).toEqual(q);
    expect(currentQuota(q, NOW + 1000)).toEqual({ receivedAt: NOW, sevenDay: q.sevenDay });
    expect(currentQuota(q, NOW + 10_000)).toBeNull();
    expect(currentQuota(null, NOW)).toBeNull();
  });

  it("keeps the last quota when an update has no rate limits", () => {
    let now = NOW;
    const store = new QuotaStore(() => now);
    expect(store.current()).toBeNull();
    expect(store.update({ hasRateLimits: true, fiveHour: { usedPct: 20, resetsAt: NOW + 60_000 } })).toBe(true);
    now += 1000;
    expect(store.update({ hasRateLimits: false })).toBe(false);
    expect(store.current()).toEqual({ receivedAt: NOW, fiveHour: { usedPct: 20, resetsAt: NOW + 60_000 } });
    expect(store.revision).toBe(1);
    store.update({ hasRateLimits: true, sevenDay: { usedPct: 5, resetsAt: NOW + 60_000 } });
    expect(store.current()).toEqual({ receivedAt: NOW + 1000, sevenDay: { usedPct: 5, resetsAt: NOW + 60_000 } });
  });
});
