import { describe, expect, it } from "vitest";
import { computeStatus, type StatusInput } from "../../server/src/status.js";

const th = { runningMs: 15_000, pendingToolMs: 300_000, unknownMs: 1_800_000 };
const base: StatusInput = { finished: false, failed: false, hasLines: true, lastActivityAt: 1_000_000, pendingTools: 0, now: 1_000_000 };

describe("computeStatus", () => {
  it("queued when no lines, unknown after unknownMs", () => {
    expect(computeStatus({ ...base, hasLines: false, lastActivityAt: undefined, knownSince: 1_000_000 }, th)).toBe("queued");
    expect(computeStatus({ ...base, hasLines: false, lastActivityAt: undefined, knownSince: 1_000_000, now: 1_000_000 + 1_800_001 }, th)).toBe("unknown");
    expect(computeStatus({ ...base, hasLines: false, lastActivityAt: undefined }, th)).toBe("queued");
  });

  it("moves running -> waiting -> unknown with silence", () => {
    expect(computeStatus({ ...base, now: 1_000_000 + 14_999 }, th)).toBe("running");
    expect(computeStatus({ ...base, now: 1_000_000 + 15_000 }, th)).toBe("waiting");
    expect(computeStatus({ ...base, now: 1_000_000 + 1_799_999 }, th)).toBe("waiting");
    expect(computeStatus({ ...base, now: 1_000_000 + 1_800_000 }, th)).toBe("unknown");
  });

  it("stays running while a tool is pending, until pendingToolMs", () => {
    expect(computeStatus({ ...base, pendingTools: 1, now: 1_000_000 + 120_000 }, th)).toBe("running");
    expect(computeStatus({ ...base, pendingTools: 1, now: 1_000_000 + 300_000 }, th)).toBe("waiting");
  });

  it("done and failed override everything", () => {
    expect(computeStatus({ ...base, finished: true }, th)).toBe("done");
    expect(computeStatus({ ...base, finished: true, failed: true, now: 9e9 }, th)).toBe("failed");
    expect(computeStatus({ ...base, finished: true, hasLines: false, lastActivityAt: undefined }, th)).toBe("done");
  });

  it("is unknown for lines without activity time", () => {
    expect(computeStatus({ ...base, lastActivityAt: undefined }, th)).toBe("unknown");
  });
});
