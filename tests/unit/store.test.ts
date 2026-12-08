import { beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../server/src/config.js";
import { Debug } from "../../server/src/debug.js";
import { Store, USAGE_IDS_PER_AGENT } from "../../server/src/store.js";
import {
  parseHookPayload,
  parseTranscriptLine,
  type TranscriptRecord
} from "../../server/src/transcript-adapter.js";

let now = 1_000_000_000_000;
let debug: Debug;
let store: Store;
const KEY = "proj/S1";

const config = loadConfig({ COCKPIT_MAX_LINES_AGENT: "5", COCKPIT_MAX_LINE_CHARS: "50", COCKPIT_MAX_TEXT_CHARS: "50" });

function recs(...lines: unknown[]): TranscriptRecord[] {
  return lines.flatMap((l) => parseTranscriptLine(JSON.stringify(l)).records);
}

function assistant(content: unknown[], extra: Record<string, unknown> = {}): unknown {
  return { type: "assistant", timestamp: new Date(now).toISOString(), message: { content }, ...extra };
}

function toolUse(id: string, name: string, input: unknown): unknown {
  return assistant([{ type: "tool_use", id, name, input }]);
}

function toolResult(id: string, text: string, isError = false): unknown {
  return {
    type: "user",
    timestamp: new Date(now).toISOString(),
    message: { content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: isError }] }
  };
}

function hook(o: Record<string, unknown>): void {
  const p = parseHookPayload({
    session_id: "S1",
    transcript_path: "/h/.claude/projects/proj/S1.jsonl",
    ...o
  });
  if (!p) throw new Error("bad hook");
  store.applyHook(p);
}

function agentStatus(id: string): string | undefined {
  return store.getDetail(KEY)?.agents.find((a) => a.id === id)?.status;
}

beforeEach(() => {
  now = 1_000_000_000_000;
  debug = new Debug();
  store = new Store(config, debug, () => now);
  store.ensureSession("proj", "S1", now);
});

describe("helper agents", () => {
  it("never creates an agent from SubagentStop alone", () => {
    hook({ hook_event_name: "SubagentStop", agent_id: "h1", agent_type: "" });
    expect(store.getDetail(KEY)?.agents).toEqual([]);
    expect(debug.ignoredHelperAgents).toBe(1);
  });

  it("never creates an agent from SubagentStart with empty type", () => {
    hook({ hook_event_name: "SubagentStart", agent_id: "h2", agent_type: "" });
    expect(store.getDetail(KEY)?.agents).toEqual([]);
  });

  it("creates an agent from SubagentStart with a type", () => {
    hook({ hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose" });
    const d = store.getDetail(KEY);
    expect(d?.agents.map((a) => a.id)).toEqual(["a1"]);
    expect(d?.agents[0]?.agentType).toBe("general-purpose");
    expect(d?.agents[0]?.status).toBe("running");
  });
});

describe("finish signals", () => {
  it("SubagentStop finishes a known agent", () => {
    hook({ hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "t" });
    hook({ hook_event_name: "SubagentStop", agent_id: "a1" });
    const a = store.getDetail(KEY)?.agents[0];
    expect(a?.status).toBe("done");
    expect(a?.finishSource).toBe("hook-subagent-stop");
    expect(a?.endedAt).toBe(now);
  });

  it("applies SubagentStop that arrived before the agent was known", () => {
    hook({ hook_event_name: "SubagentStop", agent_id: "a1" });
    store.ensureAgent(KEY, "a1", undefined, now);
    expect(agentStatus("a1")).toBe("done");
  });

  it("master tool_result finishes agent by meta.toolUseId", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu1", "Agent", { description: "D" })), now);
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "D", finished: false }, now);
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "D", toolUseId: "tu1", finished: false }, now);
    expect(agentStatus("a1")).toBe("queued");
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolResult("tu1", "all done")), now);
    expect(agentStatus("a1")).toBe("done");
    expect(store.getDetail(KEY)?.agents[0]?.finishSource).toBe("master-tool-result");
  });

  it("master tool_result before meta is remembered", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu1", "Task", { description: "D" }), toolResult("tu1", "done", true)), now);
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", toolUseId: "tu1", finished: false }, now);
    expect(agentStatus("a1")).toBe("failed");
  });

  it("async launch ack does not finish the agent", () => {
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", toolUseId: "tu1", finished: false }, now);
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs(toolUse("tu1", "Agent", {}), toolResult("tu1", "Async agent launched successfully, working in the background")),
      now
    );
    expect(agentStatus("a1")).toBe("queued");
  });

  it("task notification finishes, also before the agent is known", () => {
    const note = (id: string, st: string): unknown => ({
      type: "user",
      message: { content: `<task-notification><task-id>${id}</task-id><status>${st}</status></task-notification>` }
    });
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", finished: false }, now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("a1", "completed")), now);
    expect(agentStatus("a1")).toBe("done");
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("a2", "killed")), now);
    store.ingestMeta(KEY, "a2", undefined, { agentType: "t", description: "", finished: false }, now);
    expect(agentStatus("a2")).toBe("failed");
  });

  it("handback in an agent transcript finishes it", () => {
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "tool_use", id: "x", name: "SubagentHandback", input: {} }])), now);
    expect(agentStatus("a1")).toBe("done");
  });

  it("meta finished and journal result finish", () => {
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", finished: true }, now);
    expect(agentStatus("a1")).toBe("done");
    store.ingestJournal(KEY, "wf_1", [{ agentId: "a2", label: "L", finished: false, failed: false }], now);
    expect(agentStatus("a2")).toBe("queued");
    expect(store.getDetail(KEY)?.agents.find((a) => a.id === "a2")?.title).toBe("L");
    store.ingestJournal(KEY, "wf_1", [{ agentId: "a2", finished: true, failed: true }], now);
    expect(agentStatus("a2")).toBe("failed");
  });

  it("a resumed agent becomes active again and finishes with the next handback", () => {
    const handback = (): unknown => assistant([{ type: "tool_use", id: `h${now}`, name: "SubagentHandback", input: {} }]);
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "text", text: "work" }]), handback()), now);
    expect(agentStatus("a1")).toBe("done");
    now += 60_000;
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs({ type: "user", timestamp: new Date(now).toISOString(), message: { content: "follow-up" } }), now);
    expect(agentStatus("a1")).toBe("running");
    expect(store.getDetail(KEY)?.agents[0]?.endedAt).toBeUndefined();
    expect(debug.resumedAgents).toBe(1);
    now += 30_000;
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(handback()), now);
    expect(agentStatus("a1")).toBe("done");
    expect(store.getDetail(KEY)?.agents[0]?.endedAt).toBe(now);
  });

  it("history read in one pass ends with the last finish after a resume", () => {
    const t0 = now;
    const at = (ms: number) => new Date(t0 + ms).toISOString();
    const lines = [
      { type: "assistant", timestamp: at(0), message: { content: [{ type: "text", text: "a" }] } },
      { type: "assistant", timestamp: at(1000), message: { content: [{ type: "tool_use", id: "h1", name: "SubagentHandback", input: {} }] } },
      { type: "user", timestamp: at(60_000), message: { content: "again" } },
      { type: "assistant", timestamp: at(61_000), message: { content: [{ type: "text", text: "b" }] } }
    ];
    now = t0 + 120_000;
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(...lines), t0);
    expect(agentStatus("a1")).not.toBe("done");
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs({ type: "assistant", timestamp: at(119_000), message: { content: [{ type: "tool_use", id: "h2", name: "SubagentHandback", input: {} }] } }), now);
    expect(agentStatus("a1")).toBe("done");
  });

  it("journal-result stays final", () => {
    store.ingestJournal(KEY, "wf_1", [{ agentId: "a1", label: "L", finished: true, failed: false }], now);
    now += 60_000;
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1", workflowId: "wf_1" }, recs(assistant([{ type: "text", text: "late" }])), now);
    expect(agentStatus("a1")).toBe("done");
  });

  it("an interim notification keeps an agent that waits on its own background work active", () => {
    const note = (st: string, summary: string): unknown => ({
      type: "user",
      timestamp: new Date(now).toISOString(),
      message: { content: `<task-notification><task-id>a1</task-id><status>${st}</status><summary>${summary}</summary></task-notification>` }
    });
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "text", text: "work" }])), now);
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", finished: true }, now);
    expect(agentStatus("a1")).toBe("done");
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("completed", "Agent \"X\" is waiting on its own background work")), now);
    expect(agentStatus("a1")).not.toBe("done");
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "d", finished: true }, now);
    expect(agentStatus("a1")).not.toBe("done");
    now += 30_000;
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("completed", "Agent \"X\" finished")), now);
    expect(agentStatus("a1")).toBe("done");
  });

  it("an interim notification read before the agent exists still blocks meta finished", () => {
    const note = (st: string, summary: string): unknown => ({
      type: "user",
      timestamp: new Date(now).toISOString(),
      message: { content: `<task-notification><task-id>a9</task-id><status>${st}</status><summary>${summary}</summary></task-notification>` }
    });
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("completed", "Agent done"), note("completed", "Agent is waiting on its own background work")), now);
    store.ingestMeta(KEY, "a9", undefined, { agentType: "t", description: "", finished: true }, now);
    expect(agentStatus("a9")).not.toBe("done");
  });

  it("keeps long prose longer than tool lines", () => {
    const big = new Store(loadConfig({ COCKPIT_MAX_LINE_CHARS: "50", COCKPIT_MAX_TEXT_CHARS: "300" }), new Debug(), () => now);
    big.ensureSession("proj", "S1", now);
    const prose = "w".repeat(250);
    big.ingestTranscript(KEY, { kind: "master" }, recs(assistant([{ type: "text", text: prose }]), toolResult("t1", "r".repeat(250))), now);
    const lines = big.getDetail(KEY)?.master.lines ?? [];
    expect(lines.find((l) => l.kind === "text")?.text).toBe(prose);
    expect(lines.find((l) => l.kind === "result")?.text.length).toBe(50);
  });

  it("meta-finished is resumable by later lines", () => {
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", finished: true }, now);
    now += 60_000;
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "text", text: "late" }])), now);
    expect(agentStatus("a1")).not.toBe("done");
  });

  it("agent finish is sticky even with new lines", () => {
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", finished: true }, now);
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "text", text: "more" }])), now);
    expect(agentStatus("a1")).toBe("done");
  });
});

describe("master", () => {
  it("Stop finishes master, a new user prompt resets", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs({ type: "user", cwd: "/w/alpha", message: { content: "first prompt" } }), now);
    expect(store.getDetail(KEY)?.master.status).toBe("running");
    hook({ hook_event_name: "Stop" });
    expect(store.getDetail(KEY)?.master.status).toBe("done");
    store.ingestTranscript(KEY, { kind: "master" }, recs({ type: "user", message: { content: "second" } }), now);
    expect(store.getDetail(KEY)?.master.status).toBe("running");
    hook({ hook_event_name: "SessionEnd" });
    expect(store.getDetail(KEY)?.master.finishSource).toBe("hook-session-end");
  });

  it("builds session summary from cwd and first prompt", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs({ type: "user", cwd: "/w/alpha", message: { content: "x".repeat(200) } }, { type: "user", message: { content: "later" } }), now);
    const s = store.listSessions()[0];
    expect(s?.projectName).toBe("alpha");
    expect(s?.title).toBe("x".repeat(80));
    expect(s?.projectPath).toBe("/w/alpha");
    expect(s?.active).toBe(true);
  });
});

describe("hooks update current action and pending tools", () => {
  it("PreToolUse sets currentAction and keeps running through silence", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs({ type: "user", cwd: "/w", message: { content: "p" } }), now);
    hook({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "/w/a.ts" }, tool_use_id: "t9" });
    expect(store.getDetail(KEY)?.master.currentAction).toBe("Read a.ts");
    now += 60_000;
    store.tick(now);
    expect(store.getDetail(KEY)?.master.status).toBe("running");
    hook({ hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: "t9" });
    now += 20_000;
    store.tick(now);
    expect(store.getDetail(KEY)?.master.status).toBe("waiting");
  });

  it("queues hooks for a session not yet known", () => {
    const p = parseHookPayload({
      hook_event_name: "PreToolUse",
      session_id: "S2",
      transcript_path: "/x/proj/S2.jsonl",
      tool_name: "Grep",
      tool_input: { pattern: "TODO" }
    });
    store.applyHook(p!);
    store.ensureSession("proj", "S2", now);
    expect(store.getDetail("proj/S2")?.master.currentAction).toBe("Grep TODO");
  });
});

describe("status over time", () => {
  it("goes queued -> running -> waiting -> unknown", () => {
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", finished: false }, now);
    expect(agentStatus("a1")).toBe("queued");
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "text", text: "hi" }])), now);
    expect(agentStatus("a1")).toBe("running");
    now += 16_000;
    expect(store.tick(now)).toBeGreaterThan(0);
    expect(agentStatus("a1")).toBe("waiting");
    now += 1_800_000;
    store.tick(now);
    expect(agentStatus("a1")).toBe("unknown");
  });

  it("pending tool keeps running", () => {
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(toolUse("t1", "Bash", { command: "sleep 100" })), now);
    now += 100_000;
    store.tick(now);
    expect(agentStatus("a1")).toBe("running");
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(toolResult("t1", "ok")), now);
    now += 100_000;
    store.tick(now);
    expect(agentStatus("a1")).toBe("waiting");
  });
});

describe("order and lines", () => {
  it("assigns stable order at first sight", () => {
    store.ensureAgent(KEY, "z", undefined, now);
    store.ensureAgent(KEY, "a", undefined, now);
    store.ensureAgent(KEY, "m", undefined, now);
    store.ingestMeta(KEY, "a", undefined, { agentType: "t", description: "", finished: false }, now);
    store.ingestTranscript(KEY, { kind: "agent", agentId: "z" }, recs(assistant([{ type: "text", text: "x" }])), now);
    const d = store.getDetail(KEY)!;
    expect(d.agents.map((a) => a.id)).toEqual(["z", "a", "m"]);
    expect(d.agents.map((a) => a.order)).toEqual([1, 2, 3]);
  });

  it("keeps a ring buffer with increasing seq and truncation", () => {
    const lines = Array.from({ length: 8 }, (_, i) => assistant([{ type: "text", text: `t${i} ` + "y".repeat(100) }]));
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(...lines), now);
    const a = store.getDetail(KEY)!.agents[0]!;
    expect(a.lines.map((l) => l.seq)).toEqual([4, 5, 6, 7, 8]);
    expect(a.lineCount).toBe(8);
    expect(a.truncatedHead).toBe(true);
    expect(a.lines[0]?.text.length).toBe(50);
    expect(a.lines[0]?.text.endsWith("…")).toBe(true);
  });

  it("drain returns appended lines and agent metas once", () => {
    store.drain();
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "text", text: "hello" }])), now);
    const d = store.drain();
    const b = d.batches.find((x) => x.sessionKey === KEY)!;
    expect(b.agents.map((a) => a.id)).toContain("a1");
    expect(b.lines[0]?.lines[0]?.text).toBe("hello");
    expect(d.sessionsChanged).toBe(true);
    expect(store.drain().batches).toEqual([]);
  });

  it("title falls back description > label > type > id", () => {
    store.ensureAgent(KEY, "abcdefghijk", undefined, now);
    expect(store.getDetail(KEY)!.agents[0]!.title).toBe("agent-abcdefg");
    store.ingestMeta(KEY, "abcdefghijk", undefined, { agentType: "web-fetch", description: "", finished: false }, now);
    expect(store.getDetail(KEY)!.agents[0]!.title).toBe("web-fetch");
    store.ingestMeta(KEY, "abcdefghijk", undefined, { agentType: "web-fetch", description: "Do X", finished: false }, now);
    expect(store.getDetail(KEY)!.agents[0]!.title).toBe("Do X");
  });

  it("removeSession emits a removal batch", () => {
    store.drain();
    store.removeSession(KEY);
    expect(store.getDetail(KEY)).toBeNull();
    expect(store.drain().batches).toEqual([{ sessionKey: KEY, agents: [], lines: [], removedAgentIds: [], sessionRemoved: true }]);
  });

  it("counts tools and uses line timestamps for startedAt", () => {
    const ts = now - 5000;
    store.ingestTranscript(
      KEY,
      { kind: "agent", agentId: "a1" },
      recs({ type: "assistant", timestamp: new Date(ts).toISOString(), message: { content: [{ type: "tool_use", id: "t", name: "Read", input: { file_path: "/x" } }] } }),
      now
    );
    const a = store.getDetail(KEY)!.agents[0]!;
    expect(a.toolCount).toBe(1);
    expect(a.startedAt).toBe(ts);
    expect(a.currentAction).toBe("Read /x");
  });
});

describe("orphan hook queue", () => {
  function orphan(session: string, i: number, size: number): void {
    const p = parseHookPayload({
      hook_event_name: "PreToolUse",
      session_id: session,
      transcript_path: `/h/.claude/projects/proj/${session}.jsonl`,
      tool_name: "Bash",
      tool_use_id: `tu${i}`,
      agent_id: "ghost",
      tool_input: { command: "x".repeat(size) }
    });
    if (!p) throw new Error("bad hook");
    store.applyHook(p);
  }

  it("stays bounded and drops large inputs", () => {
    for (let i = 0; i < 5000; i += 1) orphan(`fake${i % 500}`, i, 100_000);
    expect(store.pendingHookCount()).toBeLessThanOrEqual(2000);
    expect(JSON.stringify(store.pendingHookSnapshot()).length).toBeLessThan(2_000_000);
    expect(debug.hookRejected["queue-full"]).toBeGreaterThan(0);
  });

  it("evicts expired entries on enqueue", () => {
    for (let i = 0; i < 100; i += 1) orphan(`old${i}`, i, 10);
    expect(store.pendingHookCount()).toBe(100);
    now += 31_000;
    orphan("fresh", 1, 10);
    expect(store.pendingHookCount()).toBe(1);
  });
});

describe("autostart config", () => {
  it("classifies the autostart value", () => {
    expect(loadConfig({}).autostart).toBe("off");
    expect(loadConfig({ COCKPIT_AUTOSTART: "" }).autostart).toBe("off");
    expect(loadConfig({ COCKPIT_AUTOSTART: "true" }).autostart).toBe("on");
    expect(loadConfig({ COCKPIT_AUTOSTART: "false" }).autostart).toBe("on-unexpected-value");
    expect(new Debug().snapshot({ sessions: 0, agentsByStatus: { queued: 0, running: 0, waiting: 0, done: 0, failed: 0, unknown: 0 }, source: { ok: true } })["autostart"]).toBe("off");
  });
});

describe("lastPromptAt", () => {
  const T = (offset: number): string => new Date(now + offset).toISOString();
  const userLine = (content: unknown, offset: number, extra: Record<string, unknown> = {}): unknown => ({
    type: "user",
    timestamp: T(offset),
    message: { content },
    ...extra
  });
  const prompt = (): number | undefined => store.getSummary(KEY)?.lastPromptAt;

  it("is unset without a typed prompt", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(assistant([{ type: "text", text: "hi" }])), now);
    expect(prompt()).toBeUndefined();
  });

  it("uses the record timestamp of a typed string prompt", () => {
    now += 10_000;
    store.ingestTranscript(KEY, { kind: "master" }, recs(userLine("Hallo", -5000)), now);
    expect(prompt()).toBe(now - 5000);
  });

  it("accepts text blocks", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(userLine([{ type: "text", text: "Hallo" }], 0)), now);
    expect(prompt()).toBe(now);
  });

  it("ignores tool_result, isMeta, task-notification, system-reminder, local command and compaction records", () => {
    const c = [
      toolResult("t1", "ok"),
      userLine("meta text", 0, { isMeta: true }),
      userLine("<task-notification><task-id>x</task-id><status>completed</status></task-notification>", 0),
      userLine("<system-reminder>r</system-reminder>", 0),
      userLine("<local-command-stdout>o</local-command-stdout>", 0),
      userLine("<local-command-caveat>c</local-command-caveat>", 0),
      userLine("This session is being continued from a previous conversation", 0)
    ];
    store.ingestTranscript(KEY, { kind: "master" }, recs(...c), now);
    expect(prompt()).toBeUndefined();
  });

  it("ignores prompts in subagent transcripts and keeps the maximum", () => {
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(userLine("sub prompt", 0)), now);
    expect(prompt()).toBeUndefined();
    now += 5000;
    store.ingestTranscript(KEY, { kind: "master" }, recs(userLine("one", -1000)), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(userLine("older", -1500)), now);
    expect(prompt()).toBe(now - 1000);
  });
});

describe("background tasks", () => {
  const bgInput = { command: "npm run build", description: "Build bundle", run_in_background: true };
  const ack = (id: string): string => `Command running in background with ID: ${id}. Output is being written to: /x`;
  const note = (id: string, st: string, extra = ""): unknown => ({
    type: "user",
    timestamp: new Date(now).toISOString(),
    message: { content: `<task-notification><task-id>${id}</task-id><status>${st}</status>${extra}</task-notification>` }
  });
  const task = (id: string) => store.getDetail(KEY)?.agents.find((a) => a.id === `task:${id}`);

  it("start is only a task after the id ack, then running", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu1", "Bash", bgInput)), now);
    expect(store.getDetail(KEY)?.agents).toHaveLength(0);
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolResult("tu1", ack("b1"))), now);
    const t = task("b1");
    expect(t).toMatchObject({
      kind: "task",
      parentId: "master",
      command: "npm run build",
      description: "Build bundle",
      title: "Build bundle",
      status: "running"
    });
    expect(t?.lines).toEqual([]);
    now += 60_000;
    store.tick();
    expect(task("b1")?.status).toBe("running");
  });

  it("title falls back to the command and parent is the starting agent", () => {
    store.ingestTranscript(
      KEY,
      { kind: "agent", agentId: "a1" },
      recs(toolUse("tu1", "Bash", { command: "make all", run_in_background: true }), toolResult("tu1", ack("b2"))),
      now
    );
    expect(task("b2")).toMatchObject({ title: "make all", parentId: "a1" });
  });

  it("notification finishes as done or failed with timestamps and a summary line", () => {
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs(toolUse("tu1", "Bash", bgInput), toolResult("tu1", ack("b1")), toolUse("tu2", "Bash", bgInput), toolResult("tu2", ack("b2"))),
      now
    );
    const started = task("b1")?.startedAt;
    now += 5000;
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("b1", "completed", "<summary>All good</summary>"), note("b2", "failed")), now);
    expect(task("b1")).toMatchObject({ status: "done", failed: false, startedAt: started, finishSource: "task-notification" });
    expect(task("b1")?.endedAt).toBe(now);
    expect(task("b1")?.lines.map((l) => [l.kind, l.text])).toEqual([["system", "All good"]]);
    expect(task("b2")).toMatchObject({ status: "failed", failed: true });
    expect(task("b2")?.lines).toEqual([]);
  });

  it("non-zero exit code fails a completed task", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu1", "Bash", bgInput), toolResult("tu1", ack("b1"))), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("b1", "completed", "<exit-code>1</exit-code>")), now);
    expect(task("b1")?.status).toBe("failed");
  });

  it("notification before the ack finishes the task once it is created", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu1", "Bash", bgInput)), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("b1", "completed")), now);
    expect(task("b1")).toBeUndefined();
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolResult("tu1", ack("b1"))), now);
    expect(task("b1")?.status).toBe("done");
  });

  it("unknown notification ids create no task, and unrelated results are ignored", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("zz", "completed")), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu1", "Bash", bgInput), toolResult("tu1", "no id here")), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolResult("tuX", ack("b9"))), now);
    expect(store.getDetail(KEY)?.agents).toHaveLength(0);
  });

  it("background agents are not counted as tasks", () => {
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs(toolUse("tu1", "Agent", { description: "d", run_in_background: true }), toolResult("tu1", "Async agent launched successfully. agentId: a1")),
      now
    );
    expect(store.taskCounts().running).toBe(0);
  });

  it("tasks stay out of agent counts but are counted in taskCounts", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu1", "Bash", bgInput), toolResult("tu1", ack("b1"))), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu2", "Bash", bgInput), toolResult("tu2", ack("b2"))), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(note("b2", "completed")), now);
    const d = store.getDetail(KEY)!;
    expect(d.summary.agentCount).toBe(0);
    expect(d.summary.counts.running).toBe(0);
    expect(store.agentCounts().running).toBe(0);
    expect(store.taskCounts()).toMatchObject({ running: 1, done: 1 });
  });

  it("caps tasks per session and evicts finished ones first", () => {
    for (let i = 0; i < 205; i += 1) {
      store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse(`tu${i}`, "Bash", bgInput), toolResult(`tu${i}`, ack(`b${i}`))), now);
      if (i === 3) store.ingestTranscript(KEY, { kind: "master" }, recs(note("b3", "completed")), now);
    }
    const ids = store.getDetail(KEY)!.agents.map((a) => a.id);
    expect(ids).toHaveLength(200);
    expect(ids).not.toContain("task:b3");
    expect(ids).not.toContain("task:b0");
    expect(ids).toContain("task:b5");
    expect(ids).toContain("task:b204");
    const batch = store.drain().batches[0]!;
    expect(batch.removedAgentIds.length).toBe(5);
  });
});

describe("review fixes", () => {
  const at = (t: number): string => new Date(t).toISOString();

  it("a finish read from the master before the agent file still lets later lines resume the agent", () => {
    const t0 = now;
    now = t0 + 300_000;
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs({ type: "user", timestamp: at(t0 + 10_000), message: { content: "<task-notification><task-id>a1</task-id><status>completed</status></task-notification>" } }),
      now
    );
    const mtime = t0 + 200_000;
    store.ensureAgent(KEY, "a1", undefined, mtime);
    store.ingestTranscript(
      KEY,
      { kind: "agent", agentId: "a1" },
      recs(
        { type: "assistant", timestamp: at(t0), message: { content: [{ type: "text", text: "first" }] } },
        { type: "user", timestamp: at(t0 + 100_000), message: { content: "follow-up" } },
        { type: "assistant", timestamp: at(mtime), message: { content: [{ type: "text", text: "second" }] } }
      ),
      mtime
    );
    expect(agentStatus("a1")).not.toBe("done");
    expect(debug.resumedAgents).toBe(1);
  });

  it("an agent removed and re-added before the next drain is not reported as removed and forces a snapshot", () => {
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "text", text: "old" }])), now);
    store.drain();
    store.removeAgent(KEY, "a1");
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(assistant([{ type: "text", text: "new" }])), now);
    const d = store.drain();
    expect(d.batches.find((b) => b.sessionKey === KEY)?.removedAgentIds).toEqual([]);
    expect(d.resnapshot).toEqual([KEY]);
  });

  it("an agent finished by journal or meta before its transcript is read ends at its last line, not at scan time", () => {
    const t0 = now;
    now = t0 + 3_600_000;
    store.ingestJournal(KEY, "wf_1", [{ agentId: "a1", label: "L", finished: true, failed: false }], t0 + 10_000);
    store.ingestMeta(KEY, "a2", undefined, { agentType: "t", description: "", finished: true }, t0 + 10_000);
    for (const id of ["a1", "a2"]) {
      store.ingestTranscript(
        KEY,
        { kind: "agent", agentId: id },
        recs(
          { type: "assistant", timestamp: at(t0), message: { content: [{ type: "text", text: "a" }] } },
          { type: "assistant", timestamp: at(t0 + 5000), message: { content: [{ type: "text", text: "b" }] } }
        ),
        t0 + 10_000
      );
      const a = store.getDetail(KEY)!.agents.find((x) => x.id === id)!;
      expect(a.status).toBe("done");
      expect(a.startedAt).toBe(t0);
      expect(a.endedAt).toBe(t0 + 5000);
    }
  });

  it("a pending finish keeps its own end time instead of the file time", () => {
    const t0 = now;
    now = t0 + 300_000;
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs({ type: "user", timestamp: at(t0 + 10_000), message: { content: "<task-notification><task-id>a1</task-id><status>completed</status></task-notification>" } }),
      now
    );
    store.ensureAgent(KEY, "a1", undefined, t0 + 12_000);
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs({ type: "assistant", timestamp: at(t0), message: { content: [{ type: "text", text: "x" }] } }), t0 + 12_000);
    const a = store.getDetail(KEY)!.agents[0]!;
    expect(a.status).toBe("done");
    expect(a.startedAt).toBe(t0);
    expect(a.endedAt).toBe(t0 + 10_000);
  });

  it("a sync agent whose final answer mentions working in the background is still finished", () => {
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", toolUseId: "tu1", finished: false }, now);
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs(toolUse("tu1", "Agent", { description: "d" }), toolResult("tu1", "Done. The dev server keeps working in the background on port 3000.")),
      now
    );
    expect(agentStatus("a1")).toBe("done");
  });

  it("the async launch ack of a background agent does not finish it", () => {
    store.ingestMeta(KEY, "a1", undefined, { agentType: "t", description: "", toolUseId: "tu1", finished: false }, now);
    store.ingestMeta(KEY, "a2", undefined, { agentType: "t", description: "", toolUseId: "tu2", finished: false }, now);
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs(
        toolUse("tu1", "Agent", { description: "d" }),
        toolResult("tu1", "  Async agent launched successfully.\nagentId: a1\nThe agent is working in the background."),
        toolUse("tu2", "Agent", { description: "d", run_in_background: true }),
        toolResult("tu2", "Launched. agentId: a2. The agent is now working in the background; you will be notified.")
      ),
      now
    );
    expect(agentStatus("a1")).toBe("queued");
    expect(agentStatus("a2")).toBe("queued");
  });

  it("a running task becomes unknown when its session stays silent past unknownMs, and running again on activity", () => {
    const bg = { command: "npm run dev", run_in_background: true };
    store.ingestTranscript(KEY, { kind: "master" }, recs(toolUse("tu1", "Bash", bg), toolResult("tu1", "Command running in background with ID: b1. Output")), now);
    const task = () => store.getDetail(KEY)!.agents.find((a) => a.id === "task:b1")!;
    expect(task().status).toBe("running");
    now += config.unknownMs - 1000;
    store.tick(now);
    expect(task().status).toBe("running");
    now += 2000;
    store.tick(now);
    expect(task().status).toBe("unknown");
    store.ingestTranscript(KEY, { kind: "master" }, recs(assistant([{ type: "text", text: "back" }])), now);
    store.tick(now);
    expect(task().status).toBe("running");
    hook({ hook_event_name: "SessionEnd" });
    store.tick(now);
    expect(task().status).toBe("unknown");
  });

  it("a task loaded from an old transcript after a restart is not shown as running", () => {
    const old = now - config.unknownMs - 60_000;
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs(
        { type: "assistant", timestamp: at(old), message: { content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "x", run_in_background: true } }] } },
        { type: "user", timestamp: at(old), message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "Command running in background with ID: b1." }] } }
      ),
      old
    );
    expect(store.getDetail(KEY)!.agents.find((a) => a.id === "task:b1")!.status).toBe("unknown");
    expect(store.taskCounts().unknown).toBe(1);
  });

  it("ignores numeric timestamps outside the valid date range", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs({ type: "assistant", timestamp: 1e20, message: { content: [{ type: "text", text: "x" }] } }), now);
    const m = store.getDetail(KEY)!.master;
    expect(Number.isNaN(new Date(m.lines[0]!.ts).getTime())).toBe(false);
    expect(Number.isNaN(new Date(m.startedAt!).getTime())).toBe(false);
  });
});

describe("resume after finish", () => {
  const at = (t: number): string => new Date(t).toISOString();
  const AG = { kind: "agent" as const, agentId: "a1" };
  const note = (t: number, st: string): unknown => ({
    type: "user",
    timestamp: at(t),
    message: { content: `<task-notification><task-id>a1</task-id><status>${st}</status></task-notification>` }
  });
  const status = () => store.getDetail(KEY)!.agents.find((a) => a.id === "a1")!;
  let t0 = 0;

  function finishedByHandback(): void {
    t0 = now;
    store.ingestTranscript(
      KEY,
      AG,
      recs(
        { type: "assistant", timestamp: at(t0), message: { content: [{ type: "text", text: "work" }] } },
        { type: "assistant", timestamp: at(t0 + 1000), message: { content: [{ type: "tool_use", id: "h1", name: "SubagentHandback", input: {} }] } }
      ),
      t0
    );
    expect(status().status).toBe("done");
    now = t0 + 60_000;
  }

  it("wakes on a delivered isMeta user message", () => {
    finishedByHandback();
    store.ingestTranscript(KEY, AG, recs({ type: "user", isMeta: true, timestamp: at(now), message: { content: "message from parent" } }), now);
    expect(status().status).toBe("running");
    expect(status().endedAt).toBeUndefined();
  });

  it("wakes on a thinking-only assistant record", () => {
    finishedByHandback();
    store.ingestTranscript(KEY, AG, recs({ type: "assistant", timestamp: at(now), message: { content: [{ type: "thinking", thinking: "" }] } }), now);
    expect(status().status).toBe("running");
  });

  it("wakes on a queued_command attachment and on a user record with non-text blocks", () => {
    finishedByHandback();
    store.ingestTranscript(KEY, AG, recs({ type: "attachment", timestamp: at(now), attachment: { type: "queued_command", prompt: "go on" } }), now);
    expect(status().status).toBe("running");
    store.ingestTranscript(KEY, AG, recs({ type: "assistant", timestamp: at(now + 1000), message: { content: [{ type: "tool_use", id: "h2", name: "SubagentHandback", input: {} }] } }), now);
    expect(status().status).toBe("done");
    now += 60_000;
    store.ingestTranscript(KEY, AG, recs({ type: "user", timestamp: at(now), message: { content: [{ type: "image", source: {} }] } }), now);
    expect(status().status).toBe("running");
  });

  it("does not wake on late tool results, own task notifications or lines within the grace", () => {
    finishedByHandback();
    store.ingestTranscript(KEY, AG, recs({ type: "assistant", timestamp: at(t0 + 1500), message: { content: [{ type: "thinking", thinking: "" }] } }), now);
    expect(status().status).toBe("done");
    store.ingestTranscript(KEY, AG, recs(toolResult("h1", "ok")), now);
    expect(status().status).toBe("done");
    store.ingestTranscript(
      KEY,
      AG,
      recs({ type: "user", timestamp: at(now), message: { content: "<task-notification><task-id>bx</task-id><status>completed</status></task-notification>" } }),
      now
    );
    expect(status().status).toBe("done");
    expect(store.getSummary(KEY)).toBeDefined();
  });

  it("a failed agent resumed later ends as done with the second notification", () => {
    t0 = now;
    store.ingestTranscript(KEY, AG, recs({ type: "assistant", timestamp: at(t0), message: { content: [{ type: "text", text: "w" }] } }), t0);
    store.ingestTranscript(KEY, { kind: "master" }, recs(note(t0 + 5000, "failed")), t0 + 5000);
    expect(status().status).toBe("failed");
    const t2 = t0 + 3_600_000;
    now = t2 + 200_000;
    store.ingestTranscript(
      KEY,
      AG,
      recs(
        { type: "user", isMeta: true, timestamp: at(t2), message: { content: "continue" } },
        { type: "assistant", timestamp: at(t2 + 30_000), message: { content: [{ type: "thinking", thinking: "" }] } },
        { type: "assistant", timestamp: at(t2 + 180_000), message: { content: [{ type: "text", text: "done now" }] } }
      ),
      t2 + 180_000
    );
    expect(status().status).not.toBe("failed");
    store.ingestTranscript(KEY, { kind: "master" }, recs(note(t2 + 181_000, "completed")), now);
    expect(status()).toMatchObject({ status: "done", failed: false, finishSource: "task-notification", endedAt: t2 + 181_000 });
  });

  it("a later notification re-finishes an agent that has lines after its end even if the wake was missed", () => {
    t0 = now;
    store.ingestTranscript(KEY, AG, recs({ type: "assistant", timestamp: at(t0), message: { content: [{ type: "text", text: "w" }] } }), t0);
    store.ingestTranscript(KEY, { kind: "master" }, recs(note(t0 + 5000, "failed")), t0 + 5000);
    const t2 = t0 + 3_600_000;
    now = t2 + 200_000;
    store.ingestTranscript(KEY, AG, recs(toolResult("late", "x")), now);
    const shifted = recs(toolResult("late2", "y")).map((r) => (r.type === "line_meta" ? { ...r, ts: t2 + 100_000 } : r));
    store.ingestTranscript(KEY, AG, shifted, now);
    expect(status().status).toBe("failed");
    store.ingestTranscript(KEY, { kind: "master" }, recs(note(t2 + 181_000, "completed")), now);
    expect(status()).toMatchObject({ status: "done", failed: false, endedAt: t2 + 181_000 });
  });

  it("an old failure read again after a resume does not override the resumed run", () => {
    t0 = now;
    store.ingestTranscript(KEY, AG, recs({ type: "assistant", timestamp: at(t0), message: { content: [{ type: "text", text: "w" }] } }), t0);
    store.ingestTranscript(KEY, { kind: "master" }, recs(note(t0 + 5000, "failed")), t0 + 5000);
    const t2 = t0 + 3_600_000;
    now = t2 + 10_000;
    store.ingestTranscript(KEY, AG, recs({ type: "assistant", timestamp: at(t2), message: { content: [{ type: "text", text: "again" }] } }), now);
    expect(status().status).toBe("running");
    store.ingestTranscript(KEY, { kind: "master" }, recs(note(t0 + 5000, "failed")), now);
    expect(status().status).toBe("running");
    store.ingestTranscript(KEY, { kind: "master" }, recs(note(t2 + 5000, "completed")), now);
    expect(status()).toMatchObject({ status: "done", endedAt: t2 + 5000 });
  });
});


describe("token usage", () => {
  const withUsage = (id: string | undefined, input: number, output: number, cacheRead = 0, cacheWrite = 0, content: unknown[] = [{ type: "text", text: "t" }]): unknown => ({
    type: "assistant",
    timestamp: new Date(now).toISOString(),
    message: {
      ...(id === undefined ? {} : { id }),
      model: "m",
      content,
      usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite }
    }
  });

  it("counts one API response once even when split over several lines, keeping the last usage", () => {
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs(
        withUsage("msg_a", 10, 5, 1000, 200, [{ type: "thinking", thinking: "" }]),
        withUsage("msg_a", 10, 50, 1000, 200, [{ type: "text", text: "x" }]),
        withUsage("msg_a", 10, 80, 1000, 200, [{ type: "tool_use", id: "t1", name: "Read", input: {} }]),
        withUsage("msg_b", 1, 2, 3, 4)
      ),
      now
    );
    const d = store.getDetail(KEY)!;
    expect(d.master.usage).toEqual({ input: 11, output: 82, cacheRead: 1003, cacheWrite: 204 });
    expect(d.summary.usage).toEqual({ input: 11, output: 82, cacheRead: 1003, cacheWrite: 204 });
  });

  it("dedupes across separate reads of the same file", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(withUsage("msg_a", 10, 5)), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(withUsage("msg_a", 10, 9)), now);
    expect(store.getDetail(KEY)!.master.usage).toEqual({ input: 10, output: 9, cacheRead: 0, cacheWrite: 0 });
  });

  it("counts lines without message id each time", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(withUsage(undefined, 1, 1), withUsage(undefined, 1, 1)), now);
    expect(store.getDetail(KEY)!.master.usage).toEqual({ input: 2, output: 2, cacheRead: 0, cacheWrite: 0 });
  });

  it("keeps usage per agent and sums master plus agents in the session summary", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(withUsage("m1", 100, 10, 5000, 0)), now);
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(withUsage("x1", 20, 30, 400, 50)), now);
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a2" }, recs(withUsage("x1", 1, 2, 3, 4)), now);
    const d = store.getDetail(KEY)!;
    expect(d.agents.find((a) => a.id === "a1")?.usage).toEqual({ input: 20, output: 30, cacheRead: 400, cacheWrite: 50 });
    expect(d.agents.find((a) => a.id === "a2")?.usage).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });
    expect(d.summary.usage).toEqual({ input: 121, output: 42, cacheRead: 5403, cacheWrite: 54 });
    expect(store.listSessions()[0]?.usage).toEqual(d.summary.usage);
  });

  it("sends usage in batches", () => {
    store.drain();
    store.ingestTranscript(KEY, { kind: "agent", agentId: "a1" }, recs(withUsage("x1", 2, 3)), now);
    const b = store.drain().batches.find((x) => x.sessionKey === KEY)!;
    expect(b.agents.find((a) => a.id === "a1")?.usage).toEqual({ input: 2, output: 3, cacheRead: 0, cacheWrite: 0 });
    expect(b.summary?.usage).toEqual({ input: 2, output: 3, cacheRead: 0, cacheWrite: 0 });
  });

  it("omits usage when nothing was counted, and background tasks never carry usage", () => {
    store.ingestTranscript(
      KEY,
      { kind: "master" },
      recs(toolUse("bg1", "Bash", { command: "sleep 100", run_in_background: true }), toolResult("bg1", "Command running in background with ID: b77. Output is being written to: /tmp/x")),
      now
    );
    const d = store.getDetail(KEY)!;
    expect(d.master.usage).toBeUndefined();
    expect(d.summary.usage).toBeUndefined();
    const task = d.agents.find((a) => a.kind === "task");
    expect(task).toBeDefined();
    expect(task?.usage).toBeUndefined();
  });

  it("starts over when the file is re-read from the beginning", () => {
    store.ingestTranscript(KEY, { kind: "master" }, recs(withUsage("m1", 10, 10)), now);
    store.resetTarget(KEY, { kind: "master" });
    expect(store.getDetail(KEY)!.master.usage).toBeUndefined();
    store.ingestTranscript(KEY, { kind: "master" }, recs(withUsage("m1", 10, 10)), now);
    expect(store.getDetail(KEY)!.master.usage).toEqual({ input: 10, output: 10, cacheRead: 0, cacheWrite: 0 });
  });

  it("keeps the dedupe memory bounded without losing totals", () => {
    const n = USAGE_IDS_PER_AGENT * 4;
    const lines = Array.from({ length: n }, (_, i) => withUsage(`msg_${i}`, 1, 1));
    store.ingestTranscript(KEY, { kind: "master" }, recs(...lines), now);
    store.ingestTranscript(KEY, { kind: "master" }, recs(withUsage(`msg_${n - 1}`, 1, 5)), now);
    expect(store.getDetail(KEY)!.master.usage).toEqual({ input: n, output: n + 4, cacheRead: 0, cacheWrite: 0 });
  });
});
