import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../shared/protocol";

class FakeSource {
  static all: FakeSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private readonly handlers = new Map<string, Array<(ev: { data: string }) => void>>();

  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }

  addEventListener(name: string, handler: (ev: { data: string }) => void): void {
    this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler]);
  }

  close(): void {
    this.closed = true;
  }

  emit(name: string, data: unknown): void {
    for (const handler of this.handlers.get(name) ?? []) handler({ data: JSON.stringify(data) });
  }
}

function sess(key: string, o: Partial<SessionSummary>): SessionSummary {
  return {
    key,
    projectKey: "p1",
    projectName: "P1",
    sessionId: key,
    active: true,
    masterStatus: "running",
    agentCount: 0,
    counts: { queued: 0, running: 0, waiting: 0, done: 0, failed: 0, unknown: 0 },
    ...o
  };
}

function snapshot(summary: SessionSummary) {
  const master = { id: "master", role: "master", agentType: "", title: "m", status: "running", order: 0, lineCount: 0, toolCount: 0, lines: [] };
  return { sessionKey: summary.key, detail: { summary, master, agents: [] } };
}

describe("auto session after a reconnect of the keyless stream", () => {
  beforeAll(() => {
    vi.stubGlobal("window", { addEventListener: () => undefined });
    vi.stubGlobal("location", { hash: "", pathname: "/", search: "" });
    vi.stubGlobal("history", { replaceState: () => undefined });
    vi.stubGlobal("EventSource", FakeSource);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("returns to the session with the newest prompt when the server hands out another default", async () => {
    const { startCockpit } = await import("../../web/src/store");
    const a = sess("p1/a", { lastPromptAt: 100, lastActivityAt: 100 });
    const b = sess("p1/b", { lastPromptAt: 50, lastActivityAt: 200 });
    const sessions = { source: { ok: true, path: "/data" }, sessions: [b, a] };

    startCockpit();
    const first = FakeSource.all[0] as FakeSource;
    expect(first.url).toBe("/api/stream");
    first.emit("sessions", sessions);
    first.emit("snapshot", snapshot(a));
    first.emit("sessions", sessions);
    expect(FakeSource.all, "the server default matches the client rule, the keyless stream stays").toHaveLength(1);

    first.emit("sessions", sessions);
    first.emit("snapshot", snapshot(b));
    expect(FakeSource.all, "the client asks for its own choice again").toHaveLength(2);
    expect(first.closed).toBe(true);
    expect((FakeSource.all[1] as FakeSource).url).toBe(`/api/stream?session=${encodeURIComponent("p1/a")}`);

    const second = FakeSource.all[1] as FakeSource;
    second.emit("sessions", sessions);
    second.emit("snapshot", snapshot(a));
    second.emit("sessions", sessions);
    expect(FakeSource.all, "no reconnect loop").toHaveLength(2);
  });
});
