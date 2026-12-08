import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { isSafeCleanTarget, runScenario, syntheticUsage, writeProbeLine } from "../../simulator/lib.mjs";
import type { SimSession } from "../../simulator/lib.mjs";

const roots: string[] = [];

function freshDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-sim-"));
  roots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function readLines(file: string): string[] {
  const text = fs.readFileSync(file, "utf8");
  const parts = text.split("\n");
  parts.pop();
  return parts;
}

type Json = Record<string, any>;

function parseAll(file: string): Json[] {
  return readLines(file).map((line) => JSON.parse(line) as Json);
}

async function run(scenario: string, extra: Record<string, unknown> = {}) {
  const target = freshDir();
  const result = await runScenario({ scenario, target, once: true, seed: 7, ...extra });
  return { target, result };
}

function agentFiles(target: string, session: SimSession) {
  const sessionDir = path.join(target, session.projectDir, session.sessionId);
  const files = fs.existsSync(sessionDir) ? walk(sessionDir) : [];
  return {
    transcripts: files.filter((f) => /agent-[A-Za-z0-9_-]+\.jsonl$/.test(f)),
    metas: files.filter((f) => /agent-[A-Za-z0-9_-]+\.meta\.json$/.test(f)),
    journals: files.filter((f) => f.endsWith("journal.jsonl"))
  };
}

describe("simulator", () => {
  it("single: layout and valid lines", async () => {
    const { target, result } = await run("single");
    expect(result.sessions).toHaveLength(1);
    const session = result.sessions[0]!;
    expect(session.projectDir).toBe("-work-alpha-shop");
    expect(session.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(session.agentIds).toHaveLength(2);
    const master = path.join(target, session.projectDir, `${session.sessionId}.jsonl`);
    const masterLines = parseAll(master);
    expect(masterLines[0]!.type).toBe("user");
    expect(masterLines.every((l) => l.isSidechain === false && l.version === "2.1.332")).toBe(true);
    const files = agentFiles(target, session);
    expect(files.transcripts).toHaveLength(2);
    expect(files.metas).toHaveLength(2);
    for (const id of session.agentIds) {
      expect(session.agentIds.every((x) => /^a[0-9a-f]{16}$/.test(x))).toBe(true);
      const lines = parseAll(path.join(target, session.projectDir, session.sessionId, "subagents", `agent-${id}.jsonl`));
      expect(lines.every((l) => l.isSidechain === true && l.agentId === id)).toBe(true);
      expect(lines[0]!.type).toBe("user");
      const meta = JSON.parse(fs.readFileSync(path.join(target, session.projectDir, session.sessionId, "subagents", `agent-${id}.meta.json`), "utf8"));
      expect(typeof meta.agentType).toBe("string");
      expect(typeof meta.description).toBe("string");
      expect(meta.toolUseId).toMatch(/^toolu_/);
      expect(meta.finished).toBeUndefined();
      const spawn = masterLines.find((l) => Array.isArray(l.message.content) && l.message.content.some((b: Json) => b.type === "tool_use" && b.id === meta.toolUseId));
      expect(spawn).toBeTruthy();
      const result2 = masterLines.find((l) => Array.isArray(l.message.content) && l.message.content.some((b: Json) => b.type === "tool_result" && b.tool_use_id === meta.toolUseId));
      expect(result2).toBeTruthy();
    }
  });

  it("team: final state has 2 done, 1 failed, 3 running", async () => {
    const { target, result } = await run("team");
    const session = result.sessions[0]!;
    expect(session.agentIds).toHaveLength(6);
    const dir = path.join(target, session.projectDir, session.sessionId, "subagents");
    const masterLines = parseAll(path.join(target, session.projectDir, `${session.sessionId}.jsonl`));
    const blocks = masterLines.flatMap((l) => (Array.isArray(l.message.content) ? (l.message.content as Json[]) : []));
    const notifications = masterLines.filter((l) => typeof l.message.content === "string" && l.message.content.includes("<task-notification>"));
    let done = 0;
    let failed = 0;
    let open = 0;
    let finishedMeta = 0;
    for (const id of session.agentIds) {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, `agent-${id}.meta.json`), "utf8"));
      if (meta.finished === true) finishedMeta++;
      const note = notifications.find((l) => l.message.content.includes(`<task-id>${id}</task-id>`));
      const syncResult = blocks.find((b) => b.type === "tool_result" && b.tool_use_id === meta.toolUseId && !/Async agent launched/.test(String(b.content)));
      if (note) {
        expect(note.message.content).toContain(`<tool-use-id>${meta.toolUseId}</tool-use-id>`);
        expect(note.message.content).toContain(`<summary>Agent "${meta.description}" finished</summary>`);
        if (note.message.content.includes("<status>failed</status>")) failed++;
        else done++;
      } else if (syncResult) done++;
      else open++;
    }
    expect({ done, failed, open, finishedMeta }).toEqual({ done: 2, failed: 1, open: 3, finishedMeta: 1 });
    const asyncStarts = blocks.filter((b) => b.type === "tool_result" && /Async agent launched successfully\. agentId: a[0-9a-f]{16}/.test(String(b.content)));
    expect(asyncStarts).toHaveLength(2);
    const failedAgent = session.agentIds.find((id) => notifications.some((l) => l.message.content.includes(`<task-id>${id}</task-id>`) && l.message.content.includes("<status>failed</status>")))!;
    const failedLines = parseAll(path.join(dir, `agent-${failedAgent}.jsonl`));
    const errors = failedLines.flatMap((l) => (Array.isArray(l.message.content) ? l.message.content : [])).filter((b: Json) => b.type === "tool_result" && b.is_error === true);
    expect(errors.length).toBeGreaterThan(0);
    const now = Date.now();
    const masterTimes = masterLines.map((l) => Date.parse(l.timestamp as string));
    expect(masterTimes[0]).toBe(Math.min(...masterTimes));
    const activeIds = session.agentIds.filter((id) => {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, `agent-${id}.meta.json`), "utf8"));
      return !notifications.some((l) => l.message.content.includes(`<task-id>${id}</task-id>`)) && !blocks.some((b) => b.type === "tool_result" && b.tool_use_id === meta.toolUseId && !/Async agent launched/.test(String(b.content)));
    });
    expect(activeIds).toHaveLength(3);
    for (const id of session.agentIds) {
      const lines = parseAll(path.join(dir, `agent-${id}.jsonl`));
      const first = Date.parse(lines[0]!.timestamp as string);
      const last = Date.parse(lines[lines.length - 1]!.timestamp as string);
      expect(first).toBeGreaterThanOrEqual(masterTimes[0]!);
      if (activeIds.includes(id)) expect(now - last).toBeLessThan(5000);
      else expect(last - first).toBeGreaterThanOrEqual(10000);
    }
  });

  it("workflow16: 4 plan agents done, 16 analyse agents in one workflow dir with journal", async () => {
    const { target, result } = await run("workflow16");
    const session = result.sessions[0]!;
    expect(session.projectDir).toBe("-work-beta-api");
    const files = agentFiles(target, session);
    expect(files.transcripts.length).toBeGreaterThanOrEqual(16);
    expect(files.transcripts).toHaveLength(20);
    const wfDirs = new Set(files.transcripts.map((f) => path.basename(path.dirname(f))));
    expect(wfDirs.size).toBe(1);
    expect([...wfDirs][0]).toMatch(/^wf_[0-9a-f]{8}-[0-9a-f]{3}$/);
    expect(files.journals).toHaveLength(1);
    const journal = parseAll(files.journals[0]!);
    expect(journal[0]).toEqual({ type: "workflow_start" });
    expect(journal.filter((j) => j.type === "agent_start")).toHaveLength(20);
    expect(journal.filter((j) => j.type === "agent_result")).toHaveLength(4);
    const metas = files.metas.map((f) => JSON.parse(fs.readFileSync(f, "utf8")) as Json);
    expect(metas.every((m) => m.workflowPhase && m.toolUseId === undefined && m.agentType && m.description)).toBe(true);
    expect(metas.filter((m) => m.agentType === "web-fetch").length).toBe(3);
    expect(metas.filter((m) => m.workflowPhase === "plan")).toHaveLength(4);
    expect(metas.filter((m) => m.workflowPhase === "analyse")).toHaveLength(16);
    const finishedIds = new Set(journal.filter((j) => j.type === "agent_result").map((j) => j.agentId));
    const analyseActive = files.metas.filter((f) => JSON.parse(fs.readFileSync(f, "utf8")).workflowPhase === "analyse" && !finishedIds.has(path.basename(f).replace(/^agent-|\.meta\.json$/g, "")));
    expect(analyseActive).toHaveLength(16);
    const openTools = analyseActive.filter((f) => {
      const lines = parseAll(f.replace(".meta.json", ".jsonl"));
      const last = lines[lines.length - 1]!;
      return last.type === "assistant" && last.message.content.some((b: Json) => b.type === "tool_use");
    });
    expect(openTools.length).toBeGreaterThanOrEqual(1);
    const masterLines = parseAll(path.join(target, session.projectDir, `${session.sessionId}.jsonl`));
    const workflowUse = masterLines.flatMap((l) => (Array.isArray(l.message.content) ? l.message.content : [])).find((b: Json) => b.type === "tool_use" && b.name === "Workflow");
    expect(workflowUse.input.description).toBeTypeOf("string");
  });

  it("workflow150: 150 agents, 130 finished", async () => {
    const { target, result } = await run("workflow150");
    const session = result.sessions[0]!;
    const files = agentFiles(target, session);
    expect(files.transcripts).toHaveLength(150);
    expect(files.metas).toHaveLength(150);
    const journal = parseAll(files.journals[0]!);
    expect(journal.filter((j) => j.type === "agent_start")).toHaveLength(150);
    expect(journal.filter((j) => j.type === "agent_result")).toHaveLength(130);
    for (const file of files.transcripts) readLines(file).forEach((l) => JSON.parse(l));
  });

  it("chaos: broken lines, two project dirs, odd files", async () => {
    const { target, result } = await run("chaos");
    expect(result.sessions).toHaveLength(3);
    const projectDirs = new Set(result.sessions.map((s) => s.projectDir));
    expect(projectDirs).toEqual(new Set(["-work-alpha-shop", "-work-gamma-tools"]));
    expect(result.sessions.filter((s) => s.projectDir === "-work-alpha-shop")).toHaveLength(2);
    let broken = 0;
    let empty = 0;
    let huge = 0;
    let unknownBlock = 0;
    let unterminated = 0;
    let noMeta = 0;
    let badMeta = 0;
    let metaOnly = 0;
    let script = 0;
    for (const session of result.sessions) {
      const files = [path.join(target, session.projectDir, `${session.sessionId}.jsonl`), ...agentFiles(target, session).transcripts];
      for (const file of files) {
        const text = fs.readFileSync(file, "utf8");
        if (!text.endsWith("\n")) unterminated++;
        if (text.includes("<script>alert(1)</script>")) script++;
        for (const line of text.split("\n")) {
          if (line.trim() === "") {
            empty++;
            continue;
          }
          if (line.length > 150000) huge++;
          try {
            const obj = JSON.parse(line) as Json;
            if (Array.isArray(obj.message?.content) && obj.message.content.some((b: Json) => b.type === "hologram" || b.type === "mystery")) unknownBlock++;
          } catch {
            broken++;
          }
        }
      }
      const { transcripts, metas } = agentFiles(target, session);
      for (const id of session.agentIds) {
        const hasT = transcripts.some((f) => f.endsWith(`agent-${id}.jsonl`));
        const metaFile = metas.find((f) => f.endsWith(`agent-${id}.meta.json`));
        if (hasT && !metaFile) noMeta++;
        if (!hasT && metaFile) metaOnly++;
        if (metaFile) {
          try {
            JSON.parse(fs.readFileSync(metaFile, "utf8"));
          } catch {
            badMeta++;
          }
        }
      }
    }
    expect(broken).toBeGreaterThanOrEqual(3);
    expect(empty).toBeGreaterThanOrEqual(1);
    expect(huge).toBeGreaterThanOrEqual(1);
    expect(unknownBlock).toBeGreaterThanOrEqual(1);
    expect(unterminated).toBeGreaterThanOrEqual(1);
    expect(noMeta).toBe(1);
    expect(badMeta).toBe(1);
    expect(metaOnly).toBe(1);
    expect(script).toBeGreaterThanOrEqual(1);
  });

  it("is deterministic for the same seed", async () => {
    const a = await run("single", { seed: 42 });
    const b = await run("single", { seed: 42 });
    expect(a.result.sessions[0]!.sessionId).toBe(b.result.sessions[0]!.sessionId);
    expect(a.result.sessions[0]!.agentIds).toEqual(b.result.sessions[0]!.agentIds);
  });

  it("contains no real user paths", async () => {
    const { target } = await run("team");
    for (const file of walk(target)) expect(fs.readFileSync(file, "utf8")).not.toContain("/Users/");
  });

  it("writeProbeLine appends a complete assistant line", async () => {
    const { target, result } = await run("single");
    const session = result.sessions[0]!;
    const agentId = session.agentIds[0]!;
    writeProbeLine({ target, projectDir: session.projectDir, sessionId: session.sessionId, agentId, text: "probe-123" });
    const lines = parseAll(path.join(target, session.projectDir, session.sessionId, "subagents", `agent-${agentId}.jsonl`));
    const last = lines[lines.length - 1]!;
    expect(last.type).toBe("assistant");
    expect(last.message.content[0].text).toBe("probe-123");
    expect(last.agentId).toBe(agentId);
    writeProbeLine({ target, projectDir: session.projectDir, sessionId: session.sessionId, text: "master-probe" });
    const masterLines = parseAll(path.join(target, session.projectDir, `${session.sessionId}.jsonl`));
    expect(masterLines[masterLines.length - 1]!.message.content[0].text).toBe("master-probe");
  });

  it("clean target safety", () => {
    expect(isSafeCleanTarget("/", "/work/x")).toBe(false);
    expect(isSafeCleanTarget("/work/x", "/work/x")).toBe(false);
    expect(isSafeCleanTarget("./sim-data", "/work/x")).toBe(true);
    expect(isSafeCleanTarget("/etc/passwd-dir", "/work/x")).toBe(false);
    expect(isSafeCleanTarget("/opt/sim-data", "/work/x")).toBe(true);
    expect(isSafeCleanTarget(path.join(os.tmpdir(), "abc"), "/work/x")).toBe(true);
  });

  it("sends hook calls with prefixed agent ids and drops helper-free transcripts", async () => {
    const received: Json[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Json);
        res.statusCode = 200;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const { target, result } = await run("single", { hookUrl: `http://127.0.0.1:${port}/hook?src=cockpit` });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const events = new Set(received.map((r) => r.hook_event_name));
    for (const name of ["SubagentStart", "SubagentStop", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]) expect(events.has(name)).toBe(true);
    const starts = received.filter((r) => r.hook_event_name === "SubagentStart");
    expect(starts.every((r) => /^agent-a[0-9a-f]{16}$/.test(r.agent_id))).toBe(true);
    const session = result.sessions[0]!;
    const helperStops = received.filter((r) => r.hook_event_name === "SubagentStop" && r.agent_type === "");
    expect(helperStops.length).toBeGreaterThanOrEqual(1);
    for (const h of helperStops) {
      const id = String(h.agent_id).replace(/^agent-/, "");
      expect(session.agentIds).not.toContain(id);
      expect(fs.existsSync(path.join(target, session.projectDir, session.sessionId, "subagents", `agent-${id}.jsonl`))).toBe(false);
    }
    expect(received.every((r) => String(r.transcript_path).startsWith("/sim/home/.claude/projects/"))).toBe(true);
  });
});

describe("simulator token usage", () => {
  it("writes plausible usage on every complete assistant line, deterministically", async () => {
    const { target, result } = await run("team");
    const session = result.sessions[0]!;
    const files = [path.join(target, session.projectDir, `${session.sessionId}.jsonl`), ...agentFiles(target, session).transcripts];
    let seen = 0;
    for (const file of files) {
      for (const line of parseAll(file)) {
        if (line.type !== "assistant") continue;
        const u = line.message.usage;
        expect(u, file).toBeDefined();
        for (const k of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) {
          expect(Number.isInteger(u[k]), k).toBe(true);
          expect(u[k], k).toBeGreaterThanOrEqual(0);
        }
        expect(u.cache_read_input_tokens).toBeGreaterThanOrEqual(9000);
        expect(u.output_tokens).toBeGreaterThan(0);
        seen += 1;
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(syntheticUsage("msg_0123456789abcdef01234567")).toEqual(syntheticUsage("msg_0123456789abcdef01234567"));
  });
});
