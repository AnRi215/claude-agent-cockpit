import { describe, expect, it } from "vitest";
import {
  classifyPath,
  isTypedPrompt,
  isAsyncLaunchAck,
  isAgentLaunchAck,
  parseHookPayload,
  parseJournalLine,
  parseMetaJson,
  parseBackgroundAck,
  parseTaskNotification,
  parseTranscriptLine,
  parseUsage,
  projectNameFrom,
  summarizeTool
} from "../../server/src/transcript-adapter.js";

const J = (o: unknown): string => JSON.stringify(o);

describe("parseTranscriptLine", () => {
  it("parses assistant text, thinking and tool_use", () => {
    const r = parseTranscriptLine(
      J({
        type: "assistant",
        timestamp: "2026-11-30T10:00:00.000Z",
        cwd: "/work/alpha",
        agentId: "agent-abc",
        message: {
          model: "m1",
          content: [
            { type: "thinking", thinking: "hmm" },
            { type: "text", text: "Hello" },
            { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/work/alpha/src/app.ts" } },
            { type: "weird", x: 1 }
          ]
        }
      })
    );
    expect(r.ok).toBe(true);
    expect(r.records).toEqual([
      { type: "line_meta", ts: Date.parse("2026-11-30T10:00:00.000Z"), cwd: "/work/alpha", model: "m1", agentId: "abc" },
      { type: "text", role: "assistant", text: "Hello" },
      { type: "tool_use", toolUseId: "t1", name: "Read", summary: "Read src/app.ts" },
      { type: "thinking", count: 1 },
      { type: "wake" }
    ]);
  });

  it("parses user prompt string and block text", () => {
    const a = parseTranscriptLine(J({ type: "user", message: { role: "user", content: "do it" } }));
    expect(a.records).toEqual([{ type: "user_prompt", text: "do it" }, { type: "wake" }]);
    const b = parseTranscriptLine(J({ type: "user", message: { content: [{ type: "text", text: "x" }] } }));
    expect(b.records).toEqual([{ type: "user_prompt", text: "x" }, { type: "wake" }]);
  });

  it("parses tool_result with string and array content", () => {
    const a = parseTranscriptLine(
      J({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok", is_error: false }] } })
    );
    expect(a.records).toEqual([{ type: "tool_result", toolUseId: "t1", isError: false, text: "ok" }]);
    const b = parseTranscriptLine(
      J({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "t2", is_error: true, content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }
          ]
        }
      })
    );
    expect(b.records).toEqual([{ type: "tool_result", toolUseId: "t2", isError: true, text: "a\nb" }]);
  });

  it("detects task notifications and handback", () => {
    const n = parseTranscriptLine(
      J({
        type: "user",
        message: { content: "<task-notification><task-id>abc</task-id><status>completed</status></task-notification>" }
      })
    );
    expect(n.records).toEqual([{ type: "task_notification", taskId: "abc", status: "done", failed: false }]);
    const h = parseTranscriptLine(
      J({ type: "assistant", message: { content: [{ type: "tool_use", id: "h", name: "SubagentHandback", input: {} }] } })
    );
    expect(h.records).toEqual([{ type: "handback" }, { type: "wake" }]);
  });

  it("reports broken and half-written json", () => {
    expect(parseTranscriptLine("{not json")).toEqual({ ok: false, errorClass: "json", records: [] });
    expect(parseTranscriptLine('{"type":"assistant","message":{"content":[{"type":"te')).toMatchObject({
      ok: false,
      errorClass: "json"
    });
  });

  it("reports shape errors", () => {
    expect(parseTranscriptLine("[]")).toMatchObject({ ok: false, errorClass: "shape" });
    expect(parseTranscriptLine('{"a":1}')).toMatchObject({ ok: false, errorClass: "shape" });
    expect(parseTranscriptLine('{"type":"user"}')).toMatchObject({ ok: false, errorClass: "shape" });
  });

  it("ignores unknown types without error", () => {
    for (const t of ["system", "summary", "attachment", "file-history-snapshot", "queue-operation", "brand-new"]) {
      expect(parseTranscriptLine(J({ type: t, attachment: { type: "other" } }))).toEqual({ ok: true, records: [] });
      expect(parseTranscriptLine(J({ type: t, foo: 1 }))).toEqual({ ok: true, records: [] });
    }
  });

  it("caps very large texts", () => {
    const r = parseTranscriptLine(J({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(200000) }] } }));
    const rec = r.records[0];
    expect(rec && rec.type === "text" && rec.text.length).toBe(65536);
  });

  it("does not make a prompt out of isMeta lines", () => {
    const r = parseTranscriptLine(J({ type: "user", isMeta: true, message: { content: "meta" } }));
    expect(r.records).toEqual([{ type: "wake" }]);
  });
});

describe("summarizeTool", () => {
  it("summarizes common tools", () => {
    expect(summarizeTool("Read", { file_path: "/w/a/src/x.ts" }, "/w/a")).toBe("Read src/x.ts");
    expect(summarizeTool("Read", { file_path: "/other/x.ts" }, "/w/a")).toBe("Read /other/x.ts");
    expect(summarizeTool("Bash", { command: "npm test\nsecond" })).toBe("Bash: npm test second");
    expect(summarizeTool("Grep", { pattern: "TODO" })).toBe("Grep TODO");
    expect(summarizeTool("WebFetch", { url: "https://example.invalid/x" })).toBe("WebFetch example.invalid/x");
    expect(summarizeTool("Agent", { description: "Look around" })).toBe("Agent: Look around");
    expect(summarizeTool("Task", { description: "Look" })).toBe("Agent: Look");
    expect(summarizeTool("Custom", null)).toBe("Custom");
  });

  it("limits length", () => {
    expect(summarizeTool("Bash", { command: "x".repeat(500) }).length).toBeLessThanOrEqual(120);
  });
});

describe("async ack and task notification", () => {
  it("detects async launch acks", () => {
    expect(isAsyncLaunchAck("Async agent launched successfully")).toBe(true);
    expect(isAsyncLaunchAck("It is working in the background")).toBe(true);
    expect(isAsyncLaunchAck("final answer")).toBe(false);
  });

  it("maps statuses", () => {
    const mk = (s: string): string => `<task-notification><task-id>a1</task-id><status>${s}</status></task-notification>`;
    expect(parseTaskNotification(mk("completed"))).toEqual({ taskId: "a1", status: "done", failed: false });
    for (const s of ["failed", "killed", "error", "cancelled"]) {
      expect(parseTaskNotification(mk(s))).toEqual({ taskId: "a1", status: "failed", failed: true });
    }
    expect(parseTaskNotification(mk("running"))).toBeNull();
    expect(parseTaskNotification("nothing")).toBeNull();
  });
});

describe("parseMetaJson", () => {
  it("parses full meta", () => {
    const r = parseMetaJson(
      J({ agentType: "general-purpose", description: "D", model: "m", toolUseId: "t", spawnDepth: 1, workflowPhase: "p", name: "n", finished: true, extra: 1 })
    );
    expect(r).toEqual({
      ok: true,
      meta: { agentType: "general-purpose", description: "D", model: "m", toolUseId: "t", spawnDepth: 1, workflowPhase: "p", name: "n", finished: true }
    });
  });

  it("handles finished variants", () => {
    expect(parseMetaJson(J({ agentType: "a" })).meta?.finished).toBe(false);
    expect(parseMetaJson(J({ finished: 1764500000 })).meta?.finished).toBe(true);
    expect(parseMetaJson(J({ finished: "2026-11-30T10:00:00Z" })).meta?.finished).toBe(true);
    expect(parseMetaJson(J({ finished: false })).meta?.finished).toBe(false);
    expect(parseMetaJson(J({ finished: 0 })).meta?.finished).toBe(false);
  });

  it("rejects invalid json", () => {
    expect(parseMetaJson("{oops").ok).toBe(false);
    expect(parseMetaJson("[]").ok).toBe(false);
  });
});

describe("parseJournalLine", () => {
  it("parses planning and result lines", () => {
    expect(parseJournalLine(J({ type: "plan", agentId: "a1", key: "k", label: "L", phase: "p1" }))).toEqual({
      agentId: "a1",
      label: "L",
      phase: "p1",
      finished: false,
      failed: false
    });
    expect(parseJournalLine(J({ type: "result", agentId: "a1", key: "k", result: "fine" }))).toMatchObject({
      finished: true,
      failed: false
    });
    expect(parseJournalLine(J({ agentId: "agent-a2", result: { error: "boom" } }))).toMatchObject({
      agentId: "a2",
      finished: true,
      failed: true
    });
    expect(parseJournalLine(J({ agentId: "a3", result: { isError: true } }))?.failed).toBe(true);
  });

  it("ignores lines without agentId or broken", () => {
    expect(parseJournalLine(J({ type: "x", key: "k" }))).toBeNull();
    expect(parseJournalLine("nope")).toBeNull();
  });
});

describe("parseHookPayload", () => {
  const base = {
    hook_event_name: "PreToolUse",
    session_id: "S1",
    transcript_path: "/sim/home/.claude/projects/-sim-home-proj/S1.jsonl",
    cwd: "/work",
    tool_name: "Read",
    tool_input: { file_path: "/work/a.ts" },
    tool_use_id: "tu1"
  };

  it("normalizes a payload", () => {
    expect(parseHookPayload({ ...base, agent_id: "agent-abc", agent_type: "general-purpose", unknown: 5 })).toEqual({
      event: "PreToolUse",
      sessionId: "S1",
      projectDir: "-sim-home-proj",
      sessionKey: "-sim-home-proj/S1",
      agentId: "abc",
      agentType: "general-purpose",
      toolName: "Read",
      toolInput: { file_path: "/work/a.ts" },
      toolUseId: "tu1",
      cwd: "/work"
    });
    expect(parseHookPayload({ ...base, agent_id: "plain" })?.agentId).toBe("plain");
  });

  it("rejects bad input", () => {
    expect(parseHookPayload(null)).toBeNull();
    expect(parseHookPayload("x")).toBeNull();
    expect(parseHookPayload({ session_id: "S" })).toBeNull();
    expect(parseHookPayload({ hook_event_name: 5, session_id: "S" })).toBeNull();
    expect(parseHookPayload({ hook_event_name: "Stop" })).toBeNull();
  });

  it("rejects path traversal and invalid segments", () => {
    expect(parseHookPayload({ ...base, transcript_path: "/a/../../etc/S1.jsonl" })).toBeNull();
    expect(parseHookPayload({ ...base, transcript_path: "/a/b$c/S1.jsonl" })).toBeNull();
    expect(parseHookPayload({ ...base, transcript_path: "/a/b/S 1.jsonl" })).toBeNull();
    expect(parseHookPayload({ ...base, transcript_path: "/a/b/S1.txt" })).toBeNull();
    expect(parseHookPayload({ ...base, transcript_path: 5 })).toBeNull();
  });

  it("works without transcript_path", () => {
    const p = parseHookPayload({ hook_event_name: "Stop", session_id: "S1" });
    expect(p).toEqual({ event: "Stop", sessionId: "S1" });
  });

  it("keeps empty agent_type as empty string", () => {
    expect(parseHookPayload({ ...base, hook_event_name: "SubagentStart", agent_id: "a", agent_type: "" })?.agentType).toBe("");
  });
});

describe("classifyPath", () => {
  it("classifies master and agents", () => {
    expect(classifyPath("-Users-x-p/S1.jsonl")).toEqual({ kind: "master", projectDir: "-Users-x-p", sessionId: "S1" });
    expect(classifyPath("p/S1/subagents/agent-abc.jsonl")).toEqual({ kind: "agent", projectDir: "p", sessionId: "S1", agentId: "abc" });
    expect(classifyPath("p/S1/subagents/agent-my-name_2.meta.json")).toEqual({
      kind: "agent-meta",
      projectDir: "p",
      sessionId: "S1",
      agentId: "my-name_2"
    });
  });

  it("classifies workflow paths", () => {
    expect(classifyPath("p/S1/subagents/workflows/wf_ab-12/agent-x1.jsonl")).toEqual({
      kind: "agent",
      projectDir: "p",
      sessionId: "S1",
      agentId: "x1",
      workflowId: "wf_ab-12"
    });
    expect(classifyPath("p/S1/subagents/workflows/wf_ab-12/agent-x1.meta.json")?.kind).toBe("agent-meta");
    expect(classifyPath("p/S1/subagents/workflows/wf_ab-12/journal.jsonl")).toEqual({
      kind: "journal",
      projectDir: "p",
      sessionId: "S1",
      workflowId: "wf_ab-12"
    });
  });

  it("supports nested subagents up to depth 4 and rejects deeper", () => {
    expect(classifyPath("p/S1/subagents/a/b/agent-z.jsonl")?.kind).toBe("agent");
    expect(classifyPath("p/S1/subagents/a/b/c/agent-z.jsonl")?.kind).toBe("agent");
    expect(classifyPath("p/S1/subagents/a/b/c/d/agent-z.jsonl")).toBeNull();
  });

  it("rejects everything else", () => {
    expect(classifyPath("p/S1/other/agent-z.jsonl")).toBeNull();
    expect(classifyPath("p/S1/subagents/notagent.jsonl")).toBeNull();
    expect(classifyPath("p/S1/subagents/agent-a.b.jsonl")).toBeNull();
    expect(classifyPath("p/../S1.jsonl")).toBeNull();
    expect(classifyPath("p/S1.txt")).toBeNull();
    expect(classifyPath("/p/S1.jsonl")).toBeNull();
    expect(classifyPath("p\\S1.jsonl")).toBeNull();
    expect(classifyPath("S1.jsonl")).toBeNull();
  });
});

describe("projectNameFrom", () => {
  it("prefers cwd basename", () => {
    expect(projectNameFrom("/work/alpha", "-work-alpha")).toBe("alpha");
    expect(projectNameFrom("/work/alpha/", "-x")).toBe("alpha");
  });
  it("falls back to encoded dir", () => {
    expect(projectNameFrom(undefined, "-sim-home-proj")).toBe("proj");
  });
});

import { classifyJournalLine } from "../../server/src/transcript-adapter.js";

describe("classifyJournalLine", () => {
  it("separates irrelevant lines from broken ones", () => {
    expect(classifyJournalLine('{"type":"x"}')).toBe("no-agent");
    expect(classifyJournalLine('{"type":"x","agentId":"a1b2","key":"k"}')).toBe("entry");
    expect(classifyJournalLine('{"agentId":"../x"}')).toBe("bad-id");
    expect(classifyJournalLine("{broken")).toBe("json");
  });
});

describe("isTypedPrompt", () => {
  it("accepts typed text and rejects injected or system text", () => {
    expect(isTypedPrompt("Bitte prüfe das")).toBe(true);
    expect(isTypedPrompt("  hello")).toBe(true);
    expect(isTypedPrompt("")).toBe(false);
    expect(isTypedPrompt("   ")).toBe(false);
    expect(isTypedPrompt("<task-notification><task-id>a</task-id></task-notification>")).toBe(false);
    expect(isTypedPrompt("<system-reminder>x</system-reminder>")).toBe(false);
    expect(isTypedPrompt("<local-command-stdout>out</local-command-stdout>")).toBe(false);
    expect(isTypedPrompt("<local-command-caveat>Caveat</local-command-caveat>")).toBe(false);
    expect(isTypedPrompt("This session is being continued from a previous conversation that ran out")).toBe(false);
  });
});

describe("background tasks", () => {
  const line = (content: unknown[]): string =>
    JSON.stringify({ type: "assistant", message: { content } });

  it("flags run_in_background tool_use except Agent and Task", () => {
    const bash = parseTranscriptLine(
      line([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm  run\nbuild", description: "Build", run_in_background: true } }])
    ).records[0];
    expect(bash).toMatchObject({ type: "tool_use", background: true, command: "npm run build", description: "Build" });
    const fg = parseTranscriptLine(line([{ type: "tool_use", id: "t2", name: "Bash", input: { command: "ls" } }])).records[0];
    expect(fg).not.toHaveProperty("background");
    for (const name of ["Agent", "Task"]) {
      const r = parseTranscriptLine(line([{ type: "tool_use", id: "t3", name, input: { description: "x", run_in_background: true } }])).records[0];
      expect(r).not.toHaveProperty("background");
    }
    const mon = parseTranscriptLine(line([{ type: "tool_use", id: "t4", name: "Monitor", input: { command: "tail -f x" } }])).records[0];
    expect(mon).toMatchObject({ background: true, command: "tail -f x" });
  });

  it("truncates long commands", () => {
    const r = parseTranscriptLine(
      line([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "x".repeat(500), run_in_background: true } }])
    ).records[0] as { command: string };
    expect(r.command.length).toBeLessThanOrEqual(120);
  });

  it("treats Workflow as a background start and only reads an id near the start of the acknowledgement", () => {
    const wf = parseTranscriptLine(line([{ type: "tool_use", id: "t5", name: "Workflow", input: { description: "Review" } }])).records[0];
    expect(wf).toMatchObject({ background: true });
    expect(parseBackgroundAck("Workflow started in the background. Task ID: wf_1a2b-3c4")).toBe("wf_1a2b-3c4");
    expect(parseBackgroundAck("Workflow finished: 16 agents completed.")).toBeNull();
    expect(parseBackgroundAck("x".repeat(400) + " the old task id: zz9 was reused")).toBeNull();
  });

  it("recognises agent launch acks only by their shape", () => {
    expect(isAgentLaunchAck("Async agent launched successfully. agentId: a1", false)).toBe(true);
    expect(isAgentLaunchAck("\n  async agent launched", false)).toBe(true);
    expect(isAgentLaunchAck("Final report: the build keeps working in the background.", false)).toBe(false);
    expect(isAgentLaunchAck("Final report. Async agent launched successfully earlier.", false)).toBe(false);
    expect(isAgentLaunchAck("Launched, working in the background.", true)).toBe(true);
    expect(isAgentLaunchAck("y".repeat(600) + " working in the background", true)).toBe(false);
  });

  it("extracts the task id from the acknowledgement text", () => {
    expect(parseBackgroundAck("Command running in background with ID: b8rlkhgtc. Output is being written to: /x/y")).toBe("b8rlkhgtc");
    expect(parseBackgroundAck("Monitor started. Task ID: m_12-ab")).toBe("m_12-ab");
    expect(parseBackgroundAck("started, task id bx9")).toBe("bx9");
    expect(parseBackgroundAck("ordinary output")).toBeNull();
    expect(parseBackgroundAck("Async agent launched successfully. agentId: a1, working in the background")).toBeNull();
    expect(parseBackgroundAck("with ID: ../../etc")).toBeNull();
  });

  it("parses summary and exit code from notifications", () => {
    const mk = (inner: string): string => `<task-notification><task-id>b1</task-id>${inner}</task-notification>`;
    expect(parseTaskNotification(mk("<status>completed</status><summary>Build ok</summary>"))).toEqual({
      taskId: "b1",
      status: "done",
      failed: false,
      summary: "Build ok"
    });
    expect(parseTaskNotification(mk("<status>completed</status><exit-code>2</exit-code>"))).toMatchObject({
      status: "failed",
      failed: true,
      exitCode: 2
    });
    expect(parseTaskNotification(mk("<status>completed</status><summary>Command finished (exit code 0)</summary>"))).toMatchObject({
      failed: false,
      exitCode: 0
    });
    expect(parseTaskNotification(mk("<status>killed</status>"))).toMatchObject({ status: "failed", failed: true });
    expect(parseTaskNotification(mk("<status>completed</status><summary>" + "y".repeat(500) + "</summary>"))?.summary?.length).toBe(200);
  });
});

describe("token usage", () => {
  const usageLine = (usage: unknown, id: unknown = "msg_1", content: unknown[] = [{ type: "text", text: "hi" }]) =>
    J({ type: "assistant", timestamp: "2026-11-30T10:00:00.000Z", message: { id, model: "m1", content, usage } });

  it("emits a usage record with message id for assistant lines", () => {
    const r = parseTranscriptLine(
      usageLine({ input_tokens: 12, output_tokens: 340, cache_read_input_tokens: 20000, cache_creation_input_tokens: 1500, service_tier: "standard" })
    );
    expect(r.records).toContainEqual({ type: "usage", messageId: "msg_1", usage: { input: 12, output: 340, cacheRead: 20000, cacheWrite: 1500 } });
  });

  it("defaults missing cache fields to 0 and floors fractions", () => {
    expect(parseUsage({ id: "msg_2", usage: { input_tokens: 3.7, output_tokens: 1 } })).toEqual({
      messageId: "msg_2",
      usage: { input: 3, output: 1, cacheRead: 0, cacheWrite: 0 }
    });
  });

  it("ignores lines without usable usage", () => {
    for (const u of [undefined, null, "x", [], {}, { input_tokens: "5" }, { input_tokens: -1, output_tokens: Number.NaN }]) {
      const r = parseTranscriptLine(usageLine(u));
      expect(r.records.some((x) => x.type === "usage"), JSON.stringify(u)).toBe(false);
    }
  });

  it("drops negative or non-finite single fields and caps huge values", () => {
    expect(parseUsage({ usage: { input_tokens: 5, output_tokens: -3, cache_read_input_tokens: Infinity, cache_creation_input_tokens: 1e20 } })).toEqual({
      usage: { input: 5, output: 0, cacheRead: 0, cacheWrite: 1e12 }
    });
  });

  it("omits an invalid message id but keeps the usage", () => {
    const r = parseUsage({ id: "bad id with spaces", usage: { input_tokens: 1, output_tokens: 2 } });
    expect(r).toEqual({ usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } });
    expect(parseUsage({ id: 42, usage: { input_tokens: 1 } })?.messageId).toBeUndefined();
  });

  it("never reads usage from user lines", () => {
    const r = parseTranscriptLine(J({ type: "user", message: { role: "user", content: "x", usage: { input_tokens: 9, output_tokens: 9 } } }));
    expect(r.records.some((x) => x.type === "usage")).toBe(false);
  });
});
