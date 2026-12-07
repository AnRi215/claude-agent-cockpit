import { describe, expect, it } from "vitest";
import { cardGrid, columnWidths } from "../../web/src/layout";

const gap = 6;

describe("columnWidths with pinned columns", () => {
  it("leaves the widths alone while the pins and one lane column fit", () => {
    for (const [count, pinned] of [[3, 1], [5, 1], [12, 2]] as const) {
      const plain = columnWidths(count, 1920);
      const withPins = columnWidths(count, 1920, true, 0, pinned);
      expect(withPins.colWidth).toBeCloseTo(plain.colWidth, 5);
      expect(withPins.pinnedMax).toBeCloseTo(withPins.laneWidth - withPins.colWidth - gap, 5);
    }
    expect(columnWidths(3, 1920).pinnedMax).toBeCloseTo(columnWidths(3, 1920).laneWidth, 5);
  });

  it("shrinks all columns equally when two pins would squeeze the lane to nothing at 1440", () => {
    const starved = columnWidths(3, 1440);
    expect(starved.laneWidth - 2 * (starved.colWidth + gap)).toBeLessThan(1);
    const w = columnWidths(3, 1440, true, 0, 2);
    expect(w.colWidth).toBeCloseTo((w.laneWidth - 2 * gap) / 3, 5);
    expect(w.colWidth).toBeGreaterThanOrEqual(w.unit - gap);
    expect(w.laneWidth - 2 * (w.colWidth + gap)).toBeCloseTo(w.colWidth, 5);
    const docked = columnWidths(3, 1440, true, 30, 2);
    expect(docked.laneWidth - 2 * (docked.colWidth + gap)).toBeCloseTo(docked.colWidth, 5);
  });

  it("three pins at 1920 keep one lane column", () => {
    const w = columnWidths(8, 1920, true, 0, 3);
    expect(w.colWidth).toBeCloseTo((w.laneWidth - 3 * gap) / 4, 5);
    expect(w.laneWidth - 3 * (w.colWidth + gap)).toBeCloseTo(w.colWidth, 5);
    expect(w.overflow).toBe(true);
  });

  it("never goes below one card unit, then the pinned group is capped so one lane column stays", () => {
    const w = columnWidths(10, 1440, true, 0, 6);
    expect(w.colWidth).toBeCloseTo(w.unit - gap, 5);
    expect(w.pinnedMax).toBeCloseTo(w.laneWidth - w.colWidth - gap, 5);
    expect(w.pinnedMax).toBeLessThan(6 * (w.colWidth + gap) - gap);
    expect(w.laneWidth - w.pinnedMax - gap).toBeCloseTo(w.colWidth, 5);
  });

  it("with every column pinned the pins share the lane and may use all of it", () => {
    const w = columnWidths(3, 1440, true, 0, 3);
    expect(w.colWidth).toBeCloseTo((w.laneWidth - 2 * gap) / 3, 5);
    expect(w.pinnedMax).toBeCloseTo(w.laneWidth, 5);
    expect(w.overflow).toBe(false);
  });

  it("produces finite, non-negative widths for odd input", () => {
    for (const vw of [0, 200, 600, 1440]) {
      for (const pinned of [0, 1, 50, -3, Number.NaN]) {
        const w = columnWidths(4, vw, true, 30, pinned);
        for (const value of [w.colWidth, w.laneWidth, w.pinnedMax, w.masterWidth]) {
          expect(Number.isFinite(value)).toBe(true);
          expect(value).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});

describe("columnWidths on small viewports", () => {
  it("gives the master one unit when only two card columns fit, so the lane keeps a column", () => {
    for (const vw of [500, 600, 700]) {
      expect(cardGrid(vw).cols).toBe(2);
      const w = columnWidths(3, vw);
      expect(w.masterWidth).toBeCloseTo(w.unit - gap, 5);
      expect(w.laneWidth).toBeCloseTo(w.unit - gap, 5);
      expect(w.colWidth).toBeCloseTo(w.laneWidth, 5);
    }
  });

  it("keeps the two-unit master from three card columns on", () => {
    for (const vw of [900, 1440, 1920]) {
      const w = columnWidths(3, vw);
      expect(w.masterWidth).toBeCloseTo(2 * w.unit - gap, 5);
    }
  });
});
