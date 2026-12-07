import { describe, expect, it } from "vitest";
import { PALETTES, TEXT_BG_PAIRS, contrastRatio } from "../../web/src/theme";

describe("theme contrast", () => {
  for (const name of ["dark", "light"] as const) {
    it(`${name} palette: every text/background pair is at least 4.5:1`, () => {
      const p = PALETTES[name];
      const failures = TEXT_BG_PAIRS.map(([t, b]) => ({ t, b, ratio: contrastRatio(p[t], p[b]) })).filter((r) => r.ratio < 4.5);
      expect(failures).toEqual([]);
    });
  }

  it("computes known ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
  });
});
