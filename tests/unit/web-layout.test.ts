import { describe, expect, it } from "vitest";
import { cellBox, gridCell, gridColumns, gridIndex, cycleRows, effectiveRows, usefulRows, wideMasterWidth, applyOrder, cardGrid, columnWidths, computeLayout, decayRate, laneScore, modelBias, modelTier, orderLane, type ScoreAgent, drawerCanvasHeight, drawerLayout, drawerMoves, drawerOpenHeight, finishTime, finishedOrder, laneWindow, virtualWindow, type FinishedItem, type LayoutAgent } from "../../web/src/layout";
import { agentColorIndex, agoText, displayAgentType, formatDuration, lastTextLine, roleFor, shortModel } from "../../web/src/format";

function agent(i: number, status: LayoutAgent["status"] = "running", last = i): LayoutAgent {
  return { id: `a${i}`, order: i, status, lastActivityAt: last };
}

const none = new Set<string>();

describe("computeLayout", () => {
  const base = { pinned: [] as string[], expanded: none, holding: none };

  it("keeps order stable regardless of status changes", () => {
    const a = computeLayout({ ...base, agents: [agent(2), agent(0), agent(1)] });
    const b = computeLayout({ ...base, agents: [agent(2, "waiting"), agent(0), agent(1, "queued")] });
    expect(a.laneIds).toEqual(["a0", "a1", "a2"]);
    expect(b.laneIds).toEqual(["a0", "a1", "a2"]);
  });

  it("puts every active agent in the lane without a limit and finished ones into the card file", () => {
    const agents = [...Array.from({ length: 150 }, (_, i) => agent(i)), agent(150, "done"), agent(151, "failed")];
    const r = computeLayout({ ...base, agents });
    expect(r.laneIds).toHaveLength(150);
    expect(r.activeCount).toBe(150);
    expect(r.finishedIds).toEqual(["a150", "a151"]);
    expect(r.pinnedIds).toEqual([]);
  });

  it("shows expanded and holding finished agents as lane columns", () => {
    const agents = [agent(0), agent(1, "done"), agent(2, "done"), agent(3, "failed"), agent(4, "done")];
    const r = computeLayout({ ...base, agents, expanded: new Set(["a2"]), holding: new Set(["a3"]) });
    expect(r.laneIds).toEqual(["a0", "a2", "a3"]);
    expect(r.finishedIds).toEqual(["a1", "a4"]);
  });

  it("moves pinned agents out of the lane in pin order, active or finished", () => {
    const agents = [agent(0), agent(1), agent(2), agent(3, "done")];
    const r = computeLayout({ ...base, agents, pinned: ["a3", "a1", "gone", "a1"] });
    expect(r.pinnedIds).toEqual(["a3", "a1"]);
    expect(r.laneIds).toEqual(["a0", "a2"]);
    expect(r.finishedIds).toEqual([]);
  });
});

describe("minimized agents", () => {
  it("go to the dock while active and to the cards once finished", () => {
    const agents = [agent(0), agent(1), agent(2, "done"), agent(3)];
    const r = computeLayout({ agents, pinned: ["a3"], expanded: none, holding: none, minimized: new Set(["a1", "a2", "a3"]) });
    expect(r.dockIds).toEqual(["a1"]);
    expect(r.laneIds).toEqual(["a0"]);
    expect(r.pinnedIds).toEqual(["a3"]);
    expect(r.finishedIds).toEqual(["a2"]);
  });

  it("the dock narrows the lane", () => {
    const plain = columnWidths(5, 1920);
    const docked = columnWidths(5, 1920, true, 30);
    expect(plain.laneWidth - docked.laneWidth).toBe(36);
  });
});

describe("columnWidths", () => {
  const gap = 6;

  it("derives the unit from the index-card grid", () => {
    const g = cardGrid(1440);
    expect(g).toMatchObject({ cols: 6, width: 1428 });
    expect(g.unit).toBeCloseTo(239, 5);
    expect(g.cardWidth).toBeCloseTo(233, 5);
    expect(cardGrid(1920).cols).toBe(8);
  });

  it("master spans two card units", () => {
    const w = columnWidths(1, 1920);
    expect(w.masterWidth).toBeCloseTo(2 * w.unit - gap, 5);
  });

  it("one or two columns fill the lane on normal screens, no unit is left free", () => {
    for (const vw of [1440, 1728, 1920]) {
      const one = columnWidths(1, vw);
      expect(one.colWidth).toBeCloseTo(one.laneWidth, 5);
      const two = columnWidths(2, vw);
      expect(2 * two.colWidth + gap).toBeCloseTo(Math.max(two.laneWidth, 2 * (2 * two.unit - gap) + gap), 5);
    }
    expect(columnWidths(2, 1920).overflow).toBe(false);
  });

  it("with the dock the remaining columns fill the lane up to one gap before the dock", () => {
    for (const vw of [1728, 1920]) {
      for (const n of [1, 2, 3]) {
        const w = columnWidths(n, vw, true, 30);
        const used = n * w.colWidth + (n - 1) * gap;
        if (!w.overflow) expect(used).toBeCloseTo(w.laneWidth, 5);
        expect(w.masterWidth + gap + w.laneWidth + gap + 30).toBeCloseTo(cardGrid(vw).width, 5);
      }
    }
    const three = columnWidths(3, 1920, true, 30);
    expect(three.overflow, "columns that fit without the dock give up its width instead of scrolling").toBe(false);
    expect(three.colWidth).toBeCloseTo(2 * three.unit - gap - 12, 5);
    expect(columnWidths(4, 1920, true, 30).overflow).toBe(true);
    expect(columnWidths(4, 1920, true, 30).colWidth).toBeCloseTo(2 * three.unit - gap, 5);
    const plain = columnWidths(1, 1920);
    const docked = columnWidths(1, 1920, true, 30);
    expect(plain.colWidth - docked.colWidth).toBeCloseTo(36, 5);
  });

  it("columns that fit always fill the lane exactly, on very wide screens and next to a rail or dock too", () => {
    for (const vw of [1440, 1920, 2560, 3440, 3456]) {
      for (const n of [1, 2, 3]) {
        for (const [withMaster, reserved] of [[true, 0], [true, 30], [false, 30], [false, 66]] as const) {
          const w = columnWidths(n, vw, withMaster, reserved);
          if (w.overflow) continue;
          expect(n * w.colWidth + (n - 1) * gap, `${n} columns at ${vw}`).toBeCloseTo(w.laneWidth, 5);
        }
      }
    }
    expect(columnWidths(1, 3456, false, 66).overflow).toBe(false);
  });

  it("three or more share the lane equally and never go below two units", () => {
    const w = columnWidths(3, 2560);
    expect(w.colWidth).toBeCloseTo((w.laneWidth - 2 * gap) / 3, 5);
    expect(w.colWidth).toBeGreaterThan(2 * w.unit - gap);
    expect(w.overflow).toBe(false);
    const exact = columnWidths(3, 1920);
    expect(exact.colWidth).toBeCloseTo(2 * exact.unit - gap, 5);
    expect(exact.overflow).toBe(false);
    const many = columnWidths(12, 1920);
    expect(many.colWidth).toBeCloseTo(2 * many.unit - gap, 5);
    expect(many.overflow).toBe(true);
    const narrow = columnWidths(3, 1440);
    expect(narrow.colWidth).toBeCloseTo(2 * narrow.unit - gap, 5);
    expect(narrow.overflow).toBe(true);
  });

  it("never exceeds the lane and works without the master", () => {
    const small = columnWidths(1, 900);
    expect(small.colWidth).toBeLessThanOrEqual(small.laneWidth + 0.001);
    const full = columnWidths(1, 1920, false);
    expect(full.laneWidth).toBe(1908);
  });
});

describe("laneWindow", () => {
  const base = { colWidth: 400, gap: 8, viewportWidth: 1216, overscan: 2 };

  it("renders only visible columns plus overscan", () => {
    const w = laneWindow({ ...base, count: 150, scrollLeft: 0 });
    expect(w.totalWidth).toBe(150 * 408 - 8);
    expect(w).toMatchObject({ startIndex: 0, endIndex: 5, firstVisible: 0, lastVisible: 2 });
  });

  it("windows from the scroll position", () => {
    const w = laneWindow({ ...base, count: 150, scrollLeft: 408 * 40 });
    expect(w).toMatchObject({ startIndex: 38, endIndex: 45, firstVisible: 40, lastVisible: 42 });
  });

  it("clamps at the end and handles empty lanes", () => {
    const end = laneWindow({ ...base, count: 10, scrollLeft: 99999 });
    expect(end.endIndex).toBe(10);
    expect(end.lastVisible).toBe(9);
    expect(end.firstVisible).toBe(7);
    expect(laneWindow({ ...base, count: 0, scrollLeft: 0 })).toMatchObject({ startIndex: 0, endIndex: 0, totalWidth: 0 });
  });
});

describe("virtualWindow", () => {
  it("renders only visible rows plus overscan", () => {
    const w = virtualWindow({ count: 200, width: 1040, scrollTop: 0, viewportHeight: 150, rowHeight: 30, minColWidth: 260, overscan: 2 });
    expect(w.cols).toBe(4);
    expect(w.rows).toBe(50);
    expect(w.totalHeight).toBe(1500);
    expect(w.startIndex).toBe(0);
    expect(w.endIndex).toBe(28);
  });

  it("windows from the scroll position", () => {
    const w = virtualWindow({ count: 200, width: 1040, scrollTop: 600, viewportHeight: 150, rowHeight: 30, minColWidth: 260, overscan: 1 });
    expect(w.startIndex).toBe(19 * 4);
    expect(w.endIndex).toBe(26 * 4);
  });

  it("handles tiny widths and empty lists", () => {
    expect(virtualWindow({ count: 0, width: 100, scrollTop: 0, viewportHeight: 100 }).endIndex).toBe(0);
    expect(virtualWindow({ count: 5, width: 100, scrollTop: 0, viewportHeight: 1000 }).cols).toBe(1);
  });
});

describe("format", () => {
  it("formats durations and models", () => {
    expect(formatDuration(65000)).toBe("01:05");
    expect(formatDuration(3725000)).toBe("1:02:05");
    expect(shortModel("claude-sonnet-5-5")).toBe("sonnet-5-5");
    expect(shortModel("claude-haiku-4-5-20251001")).toBe("haiku-4-5");
  });
});

import { splitAction, stripToolPrefix } from "../../web/src/format";

describe("tool text helpers", () => {
  it("strips a leading tool name", () => {
    expect(stripToolPrefix("Read", "Read tests/a.ts")).toBe("tests/a.ts");
    expect(stripToolPrefix("Bash", "Bash: npm run x")).toBe("npm run x");
    expect(stripToolPrefix("Workflow", "Workflow")).toBe("");
    expect(stripToolPrefix("Grep", "calculateTotal")).toBe("calculateTotal");
  });

  it("splits an action", () => {
    expect(splitAction("Bash: npm run x")).toEqual({ name: "Bash", rest: "npm run x" });
    expect(splitAction("Read src/a.ts")).toEqual({ name: "Read", rest: "src/a.ts" });
    expect(splitAction("Workflow")).toEqual({ name: "Workflow", rest: "" });
  });
});

describe("drawerLayout", () => {
  const base = { width: 1000, minCardWidth: 220, gap: 8 };

  it("is empty for zero cards", () => {
    const l = drawerLayout({ ...base, count: 0, expanded: false });
    expect(l).toMatchObject({ visibleCount: 0, hiddenCount: 0, showMore: false, rows: 0 });
  });

  it("uses one row for a single card", () => {
    const l = drawerLayout({ ...base, count: 1, expanded: false });
    expect(l).toMatchObject({ cols: 4, visibleCount: 1, showMore: false, rows: 1 });
  });

  it("fits exactly two rows without a more card", () => {
    const l = drawerLayout({ ...base, count: 8, expanded: false });
    expect(l).toMatchObject({ visibleCount: 8, hiddenCount: 0, showMore: false, rows: 2 });
  });

  it("replaces the last slot with a more card when two rows overflow", () => {
    const l = drawerLayout({ ...base, count: 9, expanded: false });
    expect(l).toMatchObject({ visibleCount: 7, hiddenCount: 2, showMore: true, rows: 2 });
  });

  it("shows everything when expanded", () => {
    const l = drawerLayout({ ...base, count: 50, expanded: true });
    expect(l).toMatchObject({ visibleCount: 50, hiddenCount: 0, showMore: false, rows: 13 });
  });

  it("adds a more card as soon as count exceeds capacity by one with a single column", () => {
    const l = drawerLayout({ ...base, width: 100, count: 3, expanded: false });
    expect(l).toMatchObject({ cols: 1, visibleCount: 1, hiddenCount: 2, showMore: true, rows: 2 });
    const fits = drawerLayout({ ...base, width: 100, count: 2, expanded: false });
    expect(fits).toMatchObject({ visibleCount: 2, hiddenCount: 0, showMore: false, rows: 2 });
  });

  it("expanded with few cards keeps the natural row count", () => {
    const l = drawerLayout({ ...base, count: 3, expanded: true });
    expect(l).toMatchObject({ visibleCount: 3, hiddenCount: 0, showMore: false, rows: 1 });
  });

  it("handles tiny widths", () => {
    const l = drawerLayout({ ...base, width: 100, count: 5, expanded: false });
    expect(l).toMatchObject({ cols: 1, visibleCount: 1, hiddenCount: 4, showMore: true, rows: 2 });
  });
});

describe("drawerCanvasHeight", () => {
  it("stacks rows by the peek pitch and shows the front row fully", () => {
    expect(drawerCanvasHeight(0)).toBe(0);
    expect(drawerCanvasHeight(1)).toBe(64);
    expect(drawerCanvasHeight(2)).toBe(108);
    expect(drawerCanvasHeight(6)).toBeLessThanOrEqual(300);
  });

  it("opens to whole rows within the available height", () => {
    expect(drawerOpenHeight(3, 295)).toBe(drawerCanvasHeight(3));
    expect(drawerOpenHeight(30, 295)).toBe(264);
    expect(drawerOpenHeight(30, 295) % 44).toBe(0);
    expect(drawerOpenHeight(30, 10)).toBe(44);
  });

});

describe("roleFor", () => {
  const base = { role: "agent" as const, agentType: "general-purpose" };

  it("maps existing agent data to a role label", () => {
    expect(roleFor({ role: "master", agentType: "master" })).toBe("MASTER");
    expect(roleFor(base)).toBe("AGENT");
    expect(roleFor({ ...base, agentType: "" })).toBe("AGENT");
    expect(roleFor({ ...base, workflowId: "wf-1" })).toBe("WORKER");
    expect(roleFor({ ...base, agentType: "Explore" })).toBe("EXPLORE");
    expect(roleFor({ ...base, agentType: " plan " })).toBe("PLAN");
    expect(roleFor({ ...base, agentType: "Explore", workflowId: "wf-1" })).toBe("WORKER");
    expect(roleFor({ ...base, kind: "task", agentType: "task" })).toBe("TASK");
  });

  it("cycles agent colours through eight slots", () => {
    expect([1, 2, 8, 9, 16, 17].map((n) => agentColorIndex(n))).toEqual([1, 2, 8, 1, 8, 1]);
    expect(agentColorIndex(0)).toBe(8);
    expect(agentColorIndex(-3)).toBeGreaterThanOrEqual(1);
  });
});

describe("header and card text helpers", () => {
  it("formats the last event as a relative time", () => {
    expect(agoText(null, 1000)).toBe("–");
    expect(agoText(10_000, 10_500, "de")).toBe("jetzt");
    expect(agoText(10_000, 15_000, "de")).toMatch(/^vor 5\s?(s|Sek\.?)$/);
    expect(agoText(0 + 1, 180_001, "de")).toMatch(/^vor 3\s?(min|Min\.?)$/i);
    expect(agoText(10_000, 10_500, "en")).toBe("now");
    expect(agoText(10_000, 15_000, "en")).toMatch(/^5\s?s(ec\.?)? ago$/);
  });

  it("finds the last non-empty text line", () => {
    expect(lastTextLine([{ kind: "text", text: "erste" }, { kind: "tool", text: "Read a" }, { kind: "text", text: "\n Fazit: alles gut\nmehr" }, { kind: "result", text: "x" }])).toBe("Fazit: alles gut");
    expect(lastTextLine([{ kind: "tool", text: "Read a" }])).toBe("");
  });
});

describe("lane order", () => {
  const now = 1_000_000;
  function sa(id: string, over: Partial<ScoreAgent> = {}): ScoreAgent {
    return { id, order: Number(id.slice(1)), status: "running", model: "claude-opus-5", lineCount: 10, toolCount: 3, lastActivityAt: now - 60_000, ...over };
  }
  function scores(agents: ScoreAgent[], rates: Record<string, number> = {}): Map<string, number> {
    const context = { rates: new Map(Object.entries(rates)), modelBias: modelBias(agents) };
    return new Map(agents.map((a) => [a.id, laneScore(a, now, context)]));
  }
  const fresh = (agents: ScoreAgent[], rates: Record<string, number> = {}) =>
    orderLane({ ids: agents.map((a) => a.id), scores: scores(agents, rates), previous: [], advantage: new Map(), now }).order;

  it("ranks models and decays activity", () => {
    expect(["claude-fable-5-2", "claude-opus-5", "claude-sonnet-5-5", "claude-haiku-5-5", undefined].map(modelTier)).toEqual([4, 3, 2, 1, 0]);
    expect(decayRate(8, 0, 45_000)).toBeCloseTo(4, 5);
    expect(decayRate(8, 3, 0)).toBe(11);
  });

  it("sorts idle agents behind active ones and agents without output last within their status", () => {
    const agents = [sa("a1", { lineCount: 0, toolCount: 0 }), sa("a2"), sa("a3", { lastActivityAt: now - 1000 }), sa("a4", { status: "waiting", lastActivityAt: now })];
    expect(fresh(agents, { a3: 6 })).toEqual(["a3", "a2", "a1", "a4"]);
  });

  it("status outranks activity and model", () => {
    const agents = [sa("a1", { status: "queued", model: "claude-fable-5-2", lastActivityAt: now }), sa("a2", { status: "waiting" }), sa("a3", { model: "claude-haiku-5-5" })];
    expect(fresh(agents, { a1: 50 })).toEqual(["a3", "a2", "a1"]);
  });

  it("equal models: the bias is zero and activity decides", () => {
    const agents = [sa("a1"), sa("a2"), sa("a3"), sa("a4")];
    expect([...modelBias(agents).values()]).toEqual([0, 0, 0, 0]);
    expect(fresh(agents, { a4: 9, a2: 2 })).toEqual(["a4", "a2", "a1", "a3"]);
  });

  it("mixed models: the bias only decides between similar activity", () => {
    const agents = [sa("a1", { model: "claude-haiku-5-5" }), sa("a2", { model: "claude-sonnet-5-5" }), sa("a3", { model: "claude-fable-5-2" })];
    expect(fresh(agents)).toEqual(["a3", "a2", "a1"]);
    expect(fresh(agents, { a1: 8 })).toEqual(["a1", "a3", "a2"]);
    const bias = modelBias(agents);
    expect(bias.get("a3")).toBe(1);
    expect(bias.get("a1")).toBe(0);
  });

  it("hysteresis: small differences never swap, large ones only after the hold time", () => {
    const ids = ["a1", "a2"];
    const small = orderLane({ ids, scores: new Map([["a1", 300], ["a2", 306]]), previous: ids, advantage: new Map(), now });
    expect(small.order).toEqual(ids);
    expect(small.advantage.size).toBe(0);
    const big = new Map([["a1", 300], ["a2", 340]]);
    const first = orderLane({ ids, scores: big, previous: ids, advantage: new Map(), now });
    expect(first.order).toEqual(ids);
    const early = orderLane({ ids, scores: big, previous: first.order, advantage: first.advantage, now: now + 5000 });
    expect(early.order).toEqual(ids);
    expect(early.moved).toEqual([]);
    const late = orderLane({ ids, scores: big, previous: early.order, advantage: early.advantage, now: now + 10_000 });
    expect(late.order).toEqual(["a2", "a1"]);
    expect([...late.moved].sort()).toEqual(["a1", "a2"]);
    const lost = orderLane({ ids, scores: new Map([["a1", 300], ["a2", 304]]), previous: ids, advantage: first.advantage, now: now + 5000 });
    expect(lost.advantage.size).toBe(0);
  });

  it("an agent can pass several columns in one batch after the hold time", () => {
    const ids = ["a1", "a2", "a3", "a4"];
    const sc = new Map([["a1", 310], ["a2", 300], ["a3", 300], ["a4", 360]]);
    const first = orderLane({ ids, scores: sc, previous: ids, advantage: new Map(), now });
    const later = orderLane({ ids, scores: sc, previous: first.order, advantage: first.advantage, now: now + 9000 });
    expect(later.order).toEqual(["a4", "a1", "a2", "a3"]);
    expect(later.moved.length).toBe(4);
  });

  it("a round waits for advantages that are still ripening, so changes land in one batch, but not forever", () => {
    const ids = ["a1", "a2", "a3"];
    const early = new Map([["a1", 300], ["a2", 300], ["a3", 360]]);
    const first = orderLane({ ids, scores: early, previous: ids, advantage: new Map(), now });
    const both = new Map([["a1", 300], ["a2", 340], ["a3", 400]]);
    const second = orderLane({ ids, scores: both, previous: ids, advantage: first.advantage, now: now + 5000 });
    const waiting = orderLane({ ids, scores: both, previous: ids, advantage: second.advantage, now: now + 10_000 });
    expect(waiting.order).toEqual(ids);
    const batch = orderLane({ ids, scores: both, previous: ids, advantage: waiting.advantage, now: now + 15_000 });
    expect(batch.order).toEqual(["a3", "a2", "a1"]);
    const flux = new Map(second.advantage);
    flux.set("a2>a1", now + 17_500);
    const forced = orderLane({ ids, scores: both, previous: ids, advantage: flux, now: now + 18_000 });
    expect(forced.order).toEqual(["a3", "a1", "a2"]);
  });

  it("between reorder rounds the advantage is tracked but nothing moves", () => {
    const ids = ["a1", "a2"];
    const sc = new Map([["a1", 300], ["a2", 360]]);
    const first = orderLane({ ids, scores: sc, previous: ids, advantage: new Map(), now });
    const held = orderLane({ ids, scores: sc, previous: ids, advantage: first.advantage, now: now + 30_000, reorder: false });
    expect(held.order).toEqual(ids);
    expect(held.advantage.get("a2>a1")).toBe(now);
  });

  it("locks: a hovered, focused or resting column keeps its index, others pass around it", () => {
    const ids = ["a1", "a2", "a3"];
    const sc = new Map([["a1", 300], ["a2", 300], ["a3", 380]]);
    const first = orderLane({ ids, scores: sc, previous: ids, advantage: new Map(), now });
    const around = orderLane({ ids, scores: sc, previous: first.order, advantage: first.advantage, now: now + 10_000, locked: new Set(["a2"]) });
    expect(around.order).toEqual(["a3", "a2", "a1"]);
    expect(around.moved).not.toContain("a2");
    const self = orderLane({ ids, scores: sc, previous: first.order, advantage: first.advantage, now: now + 10_000, locked: new Set(["a3"]) });
    expect(self.order).toEqual(ids);
    const all = orderLane({ ids, scores: sc, previous: first.order, advantage: first.advantage, now: now + 10_000, locked: new Set(ids) });
    expect(all.order).toEqual(ids);
  });

  it("new agents enter at their score position, reopened finished agents stay in front in click order", () => {
    const sc = new Map([["a1", 350], ["a2", 300], ["a3", 330], ["a9", 0], ["a8", 0]]);
    const r = orderLane({ ids: ["a1", "a2", "a3", "a8", "a9"], scores: sc, previous: ["a1", "a2"], advantage: new Map(), now, front: ["a9", "a8", "gone"] });
    expect(r.order).toEqual(["a9", "a8", "a1", "a3", "a2"]);
  });

  it("applyOrder keeps unknown ids at the end and drops missing ones", () => {
    expect(applyOrder(["a1", "a2", "a3"], ["a3", "gone", "a1"])).toEqual(["a3", "a1", "a2"]);
  });
});

describe("finished card order", () => {
  const items: FinishedItem[] = [
    { id: "a1", order: 1, endedAt: 1000 },
    { id: "a2", order: 2, endedAt: 5000 },
    { id: "task:x", order: 3, endedAt: 3000 },
    { id: "a4", order: 4, lastActivityAt: 4000 },
    { id: "a5", order: 5 },
    { id: "a6", order: 6, endedAt: 3000 },
    { id: "a7", order: 7, lastActivityAt: 100 }
  ];

  it("sorts newest finished first, agents and tasks merged", () => {
    expect(finishedOrder(items).map((i) => i.id)).toEqual(["a2", "a4", "a6", "task:x", "a1", "a7", "a5"]);
  });

  it("uses endedAt, then the client finish time, then the last activity", () => {
    const seen = new Map([
      ["a1", 9000],
      ["a7", 6000],
      ["a5", 4500]
    ]);
    expect(finishTime({ id: "a1", order: 1, endedAt: 1000, lastActivityAt: 7000 }, seen)).toBe(1000);
    expect(finishTime({ id: "a7", order: 7, lastActivityAt: 100 }, seen)).toBe(6000);
    expect(finishTime({ id: "a4", order: 4, lastActivityAt: 4000 }, seen)).toBe(4000);
    expect(finishTime({ id: "zz", order: 9 }, seen)).toBe(0);
    expect(finishedOrder(items, seen).map((i) => i.id)).toEqual(["a7", "a2", "a5", "a4", "a6", "task:x", "a1"]);
  });

  it("is deterministic for any input order and does not reshuffle while nothing finishes", () => {
    const expected = finishedOrder(items).map((i) => i.id);
    expect(finishedOrder([...items].reverse()).map((i) => i.id)).toEqual(expected);
    expect(finishedOrder([...items].sort((a, b) => (a.id < b.id ? 1 : -1))).map((i) => i.id)).toEqual(expected);
    expect(finishedOrder(finishedOrder(items)).map((i) => i.id)).toEqual(expected);
    const ties: FinishedItem[] = [
      { id: "b", order: 2, endedAt: 10 },
      { id: "a", order: 2, endedAt: 10 },
      { id: "c", order: 9, endedAt: 10 }
    ];
    expect(finishedOrder(ties).map((i) => i.id)).toEqual(["c", "a", "b"]);
    const input = [...items];
    finishedOrder(input);
    expect(input).toEqual(items);
  });

  it("a newly finished agent goes first and every other card keeps its relative order", () => {
    const before = finishedOrder(items).map((i) => i.id);
    const after = finishedOrder([...items, { id: "new", order: 0, endedAt: 9999 }]).map((i) => i.id);
    expect(after).toEqual(["new", ...before]);
  });
});

describe("drawer card moves", () => {
  it("a new card enters at slot 0, the others slide one slot, the row end wraps and the last visible card goes into the stack", () => {
    const prev = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const next = ["n", ...prev];
    const plan = drawerMoves(prev, next, 3, 5, 5);
    expect(plan.entered).toBe(1);
    expect(plan.moves).toEqual([
      { id: "n", from: null, to: 0, kind: "enter" },
      { id: "a", from: 0, to: 1, kind: "slide" },
      { id: "b", from: 1, to: 2, kind: "slide" },
      { id: "c", from: 2, to: 3, kind: "wrap" },
      { id: "d", from: 3, to: 4, kind: "slide" }
    ]);
    expect(plan.stacked).toEqual([{ id: "e", from: 4 }]);
  });

  it("removing a card pulls the next one out of the stack and wraps backwards", () => {
    const prev = ["a", "b", "c", "d", "e", "f", "g"];
    const next = ["b", "c", "d", "e", "f", "g"];
    const plan = drawerMoves(prev, next, 3, 5, 5);
    expect(plan.entered).toBe(0);
    expect(plan.stacked).toEqual([]);
    expect(plan.moves).toEqual([
      { id: "b", from: 1, to: 0, kind: "slide" },
      { id: "c", from: 2, to: 1, kind: "slide" },
      { id: "d", from: 3, to: 2, kind: "wrap" },
      { id: "e", from: 4, to: 3, kind: "slide" },
      { id: "f", from: 5, to: 4, kind: "unstack" }
    ]);
  });

  it("an unchanged order yields no moves and the expanded drawer never stacks", () => {
    const ids = ["a", "b", "c", "d"];
    expect(drawerMoves(ids, ids, 2, 3, 3)).toEqual({ moves: [], stacked: [], entered: 0 });
    const open = drawerMoves(ids, ["n", ...ids], 2, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    expect(open.stacked).toEqual([]);
    expect(open.moves.map((m) => m.kind)).toEqual(["enter", "slide", "wrap", "slide", "wrap"]);
  });
});

describe("grid placement", () => {
  it("a row level is only useful when the level below it would scroll", () => {
    const fit = (limit: number) => (columns: number) => columns <= limit;
    expect(usefulRows(0, 2, fit(3))).toBe(1);
    expect(usefulRows(0, 3, fit(3))).toBe(1);
    expect(usefulRows(0, 4, fit(3))).toBe(2);
    expect(usefulRows(0, 6, fit(3))).toBe(2);
    expect(usefulRows(0, 7, fit(3))).toBe(3);
    expect(usefulRows(0, 16, fit(3))).toBe(3);
    expect(usefulRows(0, 16, fit(8))).toBe(2);
    expect(usefulRows(0, 16, fit(16))).toBe(1);
    expect(usefulRows(0, 0, fit(3))).toBe(1);
    expect(usefulRows(0, 9, fit(0))).toBe(3);
    expect(usefulRows(0, 40, fit(3), 2)).toBe(2);
  });

  it("pinned and lane columns are counted separately", () => {
    const fit = (limit: number) => (columns: number) => columns <= limit;
    expect(usefulRows(1, 2, fit(3))).toBe(1);
    expect(usefulRows(1, 3, fit(3))).toBe(2);
    expect(usefulRows(1, 5, fit(3))).toBe(3);
    expect(usefulRows(3, 3, fit(3))).toBe(3);
    expect(usefulRows(2, 2, fit(2))).toBe(2);
    const seen: Array<[number, number]> = [];
    usefulRows(3, 4, (columns, pinnedColumns) => {
      seen.push([columns, pinnedColumns]);
      return false;
    });
    expect(seen).toEqual([[7, 3], [4, 2]]);
  });

  it("the effective level never exceeds the preference or the useful level", () => {
    expect(effectiveRows(3, 1)).toBe(1);
    expect(effectiveRows(3, 2)).toBe(2);
    expect(effectiveRows(3, 3)).toBe(3);
    expect(effectiveRows(2, 3)).toBe(2);
    expect(effectiveRows(1, 3)).toBe(1);
  });

  it("the key cycles only through the useful levels and does nothing when only standard is possible", () => {
    expect(cycleRows(1, 1)).toBeNull();
    expect(cycleRows(3, 1)).toBeNull();
    expect([cycleRows(1, 2), cycleRows(2, 2)]).toEqual([2, 1]);
    expect([cycleRows(1, 3), cycleRows(2, 3), cycleRows(3, 3)]).toEqual([2, 3, 1]);
    expect(cycleRows(3, 2)).toBe(1);
  });

  it("counts columns", () => {
    expect(gridColumns(0, 3)).toBe(0);
    expect(gridColumns(7, 1)).toBe(7);
    expect(gridColumns(7, 2)).toBe(4);
    expect(gridColumns(7, 3)).toBe(3);
    expect(gridColumns(6, 3)).toBe(2);
  });

  it("fills top to bottom, then left to right", () => {
    const cells = Array.from({ length: 7 }, (_, i) => gridCell(i, 7, 3));
    expect(cells.map((c) => `${c.col}:${c.row}`)).toEqual(["0:0", "0:1", "0:2", "1:0", "1:1", "1:2", "2:0"]);
    expect(cells.map((c) => c.rows)).toEqual([3, 3, 3, 3, 3, 3, 1]);
    expect(gridCell(4, 5, 2)).toEqual({ col: 2, row: 0, rows: 1 });
    expect(gridCell(3, 9, 1)).toEqual({ col: 3, row: 0, rows: 1 });
  });

  it("a partly filled column shares the full height", () => {
    expect(cellBox({ col: 0, row: 0, rows: 1 })).toEqual({ top: "0px", height: "100%" });
    expect(cellBox({ col: 0, row: 1, rows: 2 }, 6)).toEqual({ top: "calc((100% + 6px) * 1 / 2)", height: "calc((100% - 6px) / 2)" });
    expect(cellBox({ col: 0, row: 2, rows: 3 }, 6)).toEqual({ top: "calc((100% + 6px) * 2 / 3)", height: "calc((100% - 12px) / 3)" });
  });

  it("maps a pointer position back to an index", () => {
    expect(gridIndex(0.4, 0.1, 7, 3)).toBe(0);
    expect(gridIndex(0.4, 0.5, 7, 3)).toBe(1);
    expect(gridIndex(1.2, 0.9, 7, 3)).toBe(5);
    expect(gridIndex(2.5, 0.9, 7, 3)).toBe(6);
    expect(gridIndex(9, 0.9, 7, 3)).toBe(6);
    expect(gridIndex(-2, 0.7, 4, 2)).toBe(1);
    expect(gridIndex(0, 0, 0, 2)).toBe(0);
    for (let i = 0; i < 8; i++) {
      const cell = gridCell(i, 8, 3);
      expect(gridIndex(cell.col + 0.5, (cell.row + 0.5) / cell.rows, 8, 3)).toBe(i);
    }
  });

  it("the idle master takes half of the usable width", () => {
    expect(wideMasterWidth(1440)).toBeCloseTo((1440 - 12 - 6) / 2, 5);
    expect(wideMasterWidth(0)).toBe(0);
  });
});

describe("displayAgentType", () => {
  it("shortens general-purpose to general and keeps every other type", () => {
    expect(displayAgentType("general-purpose")).toBe("general");
    expect(displayAgentType("General-Purpose")).toBe("general");
    expect(displayAgentType("Explore")).toBe("Explore");
    expect(displayAgentType("Plan")).toBe("Plan");
    expect(displayAgentType("general")).toBe("general");
    expect(displayAgentType("")).toBe("");
  });

  it("does not change roles", () => {
    expect(roleFor({ role: "agent", agentType: "general-purpose" })).toBe("AGENT");
  });
});
