import { describe, expect, it } from "vitest";
import { QUOTA_STALE_MS, formatTokens, formatTokensFull, quotaLevel, quotaPercent, quotaView, sameUsage, usageTotal } from "../../web/src/quota";

const NOW = 1_800_000_000_000;

describe("quotaLevel", () => {
  it("is green below 70, orange from 70 to 84, red from 85", () => {
    expect(quotaLevel(0)).toBe("ok");
    expect(quotaLevel(69)).toBe("ok");
    expect(quotaLevel(69.4)).toBe("ok");
    expect(quotaLevel(70)).toBe("warn");
    expect(quotaLevel(84)).toBe("warn");
    expect(quotaLevel(84.4)).toBe("warn");
    expect(quotaLevel(85)).toBe("hot");
    expect(quotaLevel(100)).toBe("hot");
    expect(quotaLevel(250)).toBe("hot");
  });

  it("uses the same rounding as the displayed percent", () => {
    expect(quotaPercent(84.6)).toBe(85);
    expect(quotaLevel(84.6)).toBe("hot");
    expect(quotaPercent(69.5)).toBe(70);
    expect(quotaLevel(69.5)).toBe("warn");
    expect(quotaPercent(Number.NaN)).toBe(0);
    expect(quotaPercent(-3)).toBe(0);
  });
});

describe("quotaView", () => {
  const q = { receivedAt: NOW, fiveHour: { usedPct: 40, resetsAt: NOW + 60_000 }, sevenDay: { usedPct: 12, resetsAt: NOW + 600_000 } };

  it("is fresh right after receipt and stale after 15 minutes", () => {
    const later = { receivedAt: NOW, fiveHour: { usedPct: 1, resetsAt: NOW + 2 * QUOTA_STALE_MS } };
    expect(quotaView(q, NOW)?.stale).toBe(false);
    expect(quotaView(later, NOW + QUOTA_STALE_MS)?.stale).toBe(false);
    expect(quotaView(later, NOW + QUOTA_STALE_MS + 1)?.stale).toBe(true);
  });

  it("drops windows after their reset time and returns null when none is left", () => {
    expect(quotaView(q, NOW + 60_000)).toEqual({ receivedAt: NOW, stale: false, sevenDay: q.sevenDay });
    expect(quotaView(q, NOW + 600_000)).toBeNull();
    expect(quotaView(null, NOW)).toBeNull();
    expect(quotaView({ receivedAt: NOW }, NOW)).toBeNull();
  });
});

describe("token numbers", () => {
  it("formats compactly per language", () => {
    expect(formatTokens(0, "en")).toBe("0");
    expect(formatTokens(999, "de")).toBe("999");
    expect(formatTokens(1000, "en")).toBe("1k");
    expect(formatTokens(12_345, "en")).toBe("12.3k");
    expect(formatTokens(12_345, "de")).toBe("12,3k");
    expect(formatTokens(123_456, "de")).toBe("123k");
    expect(formatTokens(999_960, "en")).toBe("1M");
    expect(formatTokens(1_234_567, "de")).toBe("1,2M");
    expect(formatTokens(48_000_000, "en")).toBe("48M");
    expect(formatTokens(2_500_000_000, "en")).toBe("2.5B");
    expect(formatTokens(Number.NaN, "en")).toBe("0");
  });

  it("formats full numbers with grouping", () => {
    expect(formatTokensFull(1_234_567, "de")).toBe("1.234.567");
    expect(formatTokensFull(1_234_567, "en")).toBe("1,234,567");
  });

  it("sums and compares usage", () => {
    const u = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
    expect(usageTotal(u)).toBe(10);
    expect(usageTotal(undefined)).toBe(0);
    expect(sameUsage(u, { ...u })).toBe(true);
    expect(sameUsage(u, { ...u, output: 3 })).toBe(false);
    expect(sameUsage(undefined, undefined)).toBe(true);
    expect(sameUsage(u, undefined)).toBe(false);
  });
});
