import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../../shared/protocol";
import { pickAutoSession, visibleSessions } from "../../web/src/store";

function sess(key: string, o: Partial<SessionSummary> = {}): SessionSummary {
  return {
    key,
    projectKey: "p1",
    projectName: "P1",
    sessionId: key,
    active: false,
    masterStatus: "unknown",
    agentCount: 0,
    counts: { queued: 0, running: 0, waiting: 0, done: 0, failed: 0, unknown: 0 },
    ...o
  };
}

describe("pickAutoSession", () => {
  it("returns undefined for an empty list", () => {
    expect(pickAutoSession([], null)).toBeUndefined();
  });

  it("picks the greatest lastPromptAt on first load", () => {
    const list = [sess("a", { lastPromptAt: 10 }), sess("b", { lastPromptAt: 30 }), sess("c", { lastPromptAt: 20 })];
    expect(pickAutoSession(list, null)?.key).toBe("b");
  });

  it("falls back to lastActivityAt, then list order", () => {
    expect(pickAutoSession([sess("a", { lastActivityAt: 5 }), sess("b", { lastActivityAt: 9 })], null)?.key).toBe("b");
    expect(pickAutoSession([sess("a"), sess("b")], null)?.key).toBe("a");
  });

  it("keeps the current session on ties", () => {
    const list = [sess("a", { lastPromptAt: 10 }), sess("b", { lastPromptAt: 10 })];
    expect(pickAutoSession(list, "b")?.key).toBe("b");
    expect(pickAutoSession(list, "a")?.key).toBe("a");
  });

  it("does not switch on mere activity or activity flags", () => {
    const list = [
      sess("a", { lastPromptAt: 10, lastActivityAt: 11 }),
      sess("b", { lastPromptAt: 5, lastActivityAt: 999, active: true })
    ];
    expect(pickAutoSession(list, "a")?.key).toBe("a");
  });

  it("switches on a strictly newer prompt", () => {
    const list = [sess("a", { lastPromptAt: 10 }), sess("b", { lastPromptAt: 11 })];
    expect(pickAutoSession(list, "a")?.key).toBe("b");
  });

  it("respects the project filter and ignores a current key outside the list", () => {
    const all = [
      sess("a", { projectKey: "p1", lastPromptAt: 10 }),
      sess("b", { projectKey: "p2", lastPromptAt: 50 }),
      sess("c", { projectKey: "p1", lastPromptAt: 20 })
    ];
    const visible = visibleSessions(all, "p1");
    expect(pickAutoSession(visible, "b")?.key).toBe("c");
    expect(pickAutoSession(visible, null)?.key).toBe("c");
  });
});
