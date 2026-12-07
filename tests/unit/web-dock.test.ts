import { describe, expect, it } from "vitest";
import { DOCK_GAP, DOCK_MARGIN, DOCK_MORE_HEIGHT, DOCK_PAD_TOP, DOCK_TAB_MIN, dockFit, dockScore, formatShortDuration, rankDock, type DockEntry } from "../../web/src/dock";

const NOW = 10_000_000;
const task = (id: string, activityAgoMs: number, over: Partial<DockEntry> = {}): DockEntry => ({ id, status: "running", keep: false, startedAt: NOW - 3_600_000, lastActivityAt: NOW - activityAgoMs, ...over });

describe("formatShortDuration", () => {
  it("is always a complete short label", () => {
    expect(formatShortDuration(0)).toBe("0s");
    expect(formatShortDuration(59_999)).toBe("59s");
    expect(formatShortDuration(60_000)).toBe("1m");
    expect(formatShortDuration(632_000)).toBe("10m");
    expect(formatShortDuration(3_599_000)).toBe("59m");
    expect(formatShortDuration(7_200_000)).toBe("2h");
    expect(formatShortDuration(99 * 3_600_000)).toBe("99h");
    expect(formatShortDuration(100 * 3_600_000)).toBe("4d");
    for (const ms of [0, 5000, 700_000, 9_000_000, 900_000_000]) expect(formatShortDuration(ms).length).toBeLessThanOrEqual(3);
  });
});

describe("dockFit", () => {
  const heightFor = (n: number) => DOCK_PAD_TOP + n * DOCK_TAB_MIN + (n - 1) * DOCK_GAP;

  it("shows everything while it fits", () => {
    expect(dockFit(heightFor(5), 5)).toEqual({ capacity: 5, overflow: false });
    expect(dockFit(heightFor(5), 2)).toEqual({ capacity: 2, overflow: false });
    expect(dockFit(0, 7)).toEqual({ capacity: 7, overflow: false });
  });

  it("reserves room for the more entry once it overflows", () => {
    const fit = dockFit(heightFor(5), 12);
    expect(fit.overflow).toBe(true);
    expect(fit.capacity).toBe(4);
    expect(DOCK_PAD_TOP + fit.capacity * (DOCK_TAB_MIN + DOCK_GAP) + DOCK_MORE_HEIGHT).toBeLessThanOrEqual(heightFor(5));
    expect(dockFit(120, 12)).toEqual({ capacity: 1, overflow: true });
  });
});

describe("dockScore", () => {
  it("weights kept entries first, recent activity next, stale ones last", () => {
    const kept = dockScore(task("a", 500_000, { keep: true }), NOW);
    const fresh = dockScore(task("b", 1000), NOW);
    const old = dockScore(task("c", 500_000), NOW);
    const newer = dockScore(task("d", 500_000, { startedAt: NOW - 60_000 }), NOW);
    const stale = dockScore(task("e", 1000, { status: "unknown" }), NOW);
    expect(kept).toBeGreaterThan(fresh);
    expect(fresh).toBeGreaterThan(newer);
    expect(newer).toBeGreaterThan(old);
    expect(old).toBeGreaterThan(stale);
  });
});

describe("rankDock", () => {
  it("fills the first view by weight and lists the rest in a stable order", () => {
    const entries = [task("old", 900_000), task("stale", 1000, { status: "unknown" }), task("fresh", 1000), task("agent", 900_000, { keep: true }), task("mid", 30_000)];
    const r = rankDock(entries, [], 3, NOW);
    expect(r.visible).toEqual(["agent", "fresh", "mid"]);
    expect(r.hidden).toEqual(["old", "stale"]);
  });

  it("keeps the shown entries in place while scores drift within the margin", () => {
    const before = [task("a", 20_000), task("b", 30_000), task("c", 40_000), task("d", 50_000)];
    const first = rankDock(before, [], 2, NOW);
    expect(first.visible).toEqual(["a", "b"]);
    const drift = [task("a", 50_000), task("b", 45_000), task("c", 40_000), task("d", 42_000)];
    expect(dockScore(drift[2] as DockEntry, NOW)).toBeGreaterThan(dockScore(drift[0] as DockEntry, NOW));
    expect(dockScore(drift[2] as DockEntry, NOW) - dockScore(drift[0] as DockEntry, NOW)).toBeLessThan(DOCK_MARGIN);
    expect(rankDock(drift, first.visible, 2, NOW).visible).toEqual(["a", "b"]);
  });

  it("swaps only the weakest slot when a hidden entry clearly wins, without reordering the others", () => {
    const first = rankDock([task("a", 20_000), task("b", 30_000), task("c", 400_000)], [], 2, NOW);
    expect(first.visible).toEqual(["a", "b"]);
    const next = rankDock([task("a", 300_000), task("b", 30_000), task("c", 500)], first.visible, 2, NOW);
    expect(next.visible).toEqual(["c", "b"]);
    expect(next.hidden).toEqual(["a"]);
  });

  it("always shows kept entries, even beyond the capacity, and drops removed ones", () => {
    const entries = [task("a", 1000), task("b", 2000), task("c", 900_000)];
    const first = rankDock(entries, [], 2, NOW);
    expect(first.visible).toEqual(["a", "b"]);
    const opened = rankDock([entries[0] as DockEntry, entries[1] as DockEntry, { ...(entries[2] as DockEntry), keep: true }], first.visible, 2, NOW);
    expect(opened.visible).toEqual(["a", "c"]);
    const allKept = entries.map((e) => ({ ...e, keep: true }));
    expect(rankDock(allKept, [], 2, NOW).visible.sort()).toEqual(["a", "b", "c"]);
    expect(rankDock([entries[1] as DockEntry], ["a", "b"], 2, NOW)).toEqual({ visible: ["b"], hidden: [] });
  });

  it("gives every entry exactly one place", () => {
    const entries = Array.from({ length: 12 }, (_, i) => task(`t${i}`, i * 15_000, { status: i % 5 === 4 ? "unknown" : "running" }));
    let shown: string[] = [];
    for (const capacity of [5, 4, 6, 1, 12]) {
      const r = rankDock(entries, shown, capacity, NOW);
      expect(r.visible).toHaveLength(capacity);
      expect([...r.visible, ...r.hidden].sort()).toEqual(entries.map((e) => e.id).sort());
      shown = r.visible;
    }
  });
});
