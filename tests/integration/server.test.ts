import http from "node:http";
import net from "node:net";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BatchEvent, SessionDetail, SessionsEvent, SnapshotEvent } from "../../shared/protocol.js";
import { buildApp, type BuiltApp } from "../../server/src/app.js";
import { loadConfig } from "../../server/src/config.js";
import {
  agentPath,
  appendLines,
  makeTmp,
  masterPath,
  metaPath,
  promptLine,
  textLine,
  toolResultLine,
  toolUseLine,
  waitFor,
  writeLines,
  writeMeta
} from "./helpers.js";
import { SseClient } from "./sse-client.js";

process.env["COCKPIT_LOG"] = "silent";

let root: string;
let built: BuiltApp;
let port: number;
let clients: SseClient[] = [];

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on("error", reject);
  });
}

async function start(env: Record<string, string> = {}): Promise<void> {
  port = await freePort();
  const config = loadConfig({
    COCKPIT_DATA_DIR: root,
    COCKPIT_LISTEN_HOST: "127.0.0.1",
    COCKPIT_LISTEN_PORT: String(port),
    COCKPIT_PORT: String(port),
    COCKPIT_POLL_MS: "50",
    COCKPIT_STATIC_DIR: root + "/no-static",
    ...env
  });
  built = await buildApp(config);
  await built.app.listen({ host: "127.0.0.1", port });
}

function sse(path: string): SseClient {
  const c = new SseClient(port, path);
  clients.push(c);
  return c;
}

function url(path: string): string {
  return `http://127.0.0.1:${port}${path}`;
}

function post(
  path: string,
  body: string | Buffer,
  headers: Record<string, string> = { "content-type": "application/json" }
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { Host: `127.0.0.1:${port}`, ...headers, "content-length": Buffer.byteLength(body) }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
      }
    );
    let failure: Error | undefined;
    req.on("error", (e) => {
      failure = e;
    });
    req.on("close", () => {
      if (failure && !req.res) reject(failure);
    });
    req.end(body);
  });
}

function hookBody(event: string, extra: Record<string, unknown> = {}, session = "S1"): string {
  return JSON.stringify({
    hook_event_name: event,
    session_id: session,
    transcript_path: `/h/.claude/projects/proj/${session}.jsonl`,
    cwd: "/work/alpha",
    ...extra
  });
}

beforeEach(async () => {
  root = await makeTmp();
  clients = [];
});

afterEach(async () => {
  for (const c of clients) c.close();
  await built.close();
  await rm(root, { recursive: true, force: true });
});

describe("REST", () => {
  it("exposes background tasks in /api/session and counts them in /api/debug", async () => {
    const t = Date.now() - 60_000;
    const input = { command: "npm test", description: "Run tests", run_in_background: true };
    const notice = (id: string, st: string): string =>
      JSON.stringify({
        type: "user",
        timestamp: new Date(t + 5000).toISOString(),
        message: { role: "user", content: `<task-notification><task-id>${id}</task-id><status>${st}</status></task-notification>` }
      });
    await writeLines(masterPath(root, "proj", "S1"), [
      promptLine("start", t),
      toolUseLine("tu1", "Bash", input, t + 1000),
      toolResultLine("tu1", "Command running in background with ID: bk1. Output is being written to: /x", t + 1500),
      toolUseLine("tu2", "Bash", input, t + 2000),
      toolResultLine("tu2", "Command running in background with ID: bk2. Output is being written to: /x", t + 2500),
      notice("bk2", "failed")
    ]);
    await start();
    await built.scanner.scanOnce();
    const detail = (await (await fetch(url("/api/session/proj/S1"))).json()) as SessionDetail;
    const tasks = detail.agents.filter((a) => a.kind === "task");
    expect(tasks.map((a) => [a.id, a.status, a.parentId, a.command, a.title])).toEqual([
      ["task:bk1", "running", "master", "npm test", "Run tests"],
      ["task:bk2", "failed", "master", "npm test", "Run tests"]
    ]);
    expect(detail.summary.agentCount).toBe(0);
    const dbg = (await (await fetch(url("/api/debug"))).json()) as Record<string, Record<string, number>>;
    expect(dbg["backgroundTasks"]).toMatchObject({ running: 1, failed: 1 });
    expect(JSON.stringify(dbg)).not.toContain("npm test");
  });

  it("serves health, sessions, session detail and 404", async () => {
    await writeLines(masterPath(root, "proj", "S1"), [promptLine("hello there")]);
    await start();
    await built.scanner.scanOnce();
    expect(await (await fetch(url("/api/health"))).json()).toEqual({ ok: true });
    const sessions = (await (await fetch(url("/api/sessions"))).json()) as SessionsEvent;
    expect(sessions.source.ok).toBe(true);
    expect(sessions.sessions[0]?.key).toBe("proj/S1");
    const detail = (await (await fetch(url("/api/session/proj/S1"))).json()) as SessionDetail;
    expect(detail.master.lines[0]?.text).toBe("hello there");
    expect((await fetch(url("/api/session/proj/NOPE"))).status).toBe(404);
  });

  it("exposes lastPromptAt from typed master prompts only", async () => {
    const t = Date.now() - 60_000;
    await writeLines(masterPath(root, "proj", "S1"), [
      promptLine("typed prompt", t),
      JSON.stringify({ type: "user", timestamp: new Date(t + 5000).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "ok" }] } }),
      promptLine("<system-reminder>injected</system-reminder>", t + 9000)
    ]);
    await writeLines(masterPath(root, "proj", "S2"), [textLine("only assistant", t)]);
    await start();
    await built.scanner.scanOnce();
    const sessions = (await (await fetch(url("/api/sessions"))).json()) as SessionsEvent;
    const s1 = sessions.sessions.find((s) => s.key === "proj/S1");
    const s2 = sessions.sessions.find((s) => s.key === "proj/S2");
    expect(s1?.lastPromptAt).toBe(t);
    expect(s2?.lastPromptAt).toBeUndefined();
  });

  it("serves the built-in fallback page when the UI is not built", async () => {
    await start();
    const res = await fetch(url("/"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const text = await res.text();
    expect(text).toContain("Oberfläche nicht gebaut");
    expect(text).not.toContain("<script");
    expect((await fetch(url("/some/deep/link"))).status).toBe(200);
    expect((await fetch(url("/api/unknown"))).status).toBe(404);
    expect((await fetch(url("/missing.js"))).status).toBe(404);
  });
});

describe("SSE", () => {
  it("sends hello, sessions, snapshot, then batches with increasing ids", async () => {
    const f = masterPath(root, "proj", "S1");
    await writeLines(f, [promptLine("first prompt")]);
    await writeMeta(metaPath(root, "proj", "S1", "a1"), { agentType: "general-purpose", description: "Worker" });
    await writeLines(agentPath(root, "proj", "S1", "a1"), [textLine("agent start")]);
    await start();
    await built.scanner.scanOnce();
    built.scanner.start();

    const c = sse("/api/stream");
    await c.connect();
    expect(c.status).toBe(200);
    expect(c.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expect(c.headers["cache-control"]).toBe("no-cache, no-transform");
    expect(c.headers["x-accel-buffering"]).toBe("no");
    expect(c.headers["content-security-policy"]).toBeTruthy();
    await c.waitFor((e) => e.event === "snapshot");
    expect(c.events.slice(0, 3).map((e) => e.event)).toEqual(["hello", "sessions", "snapshot"]);
    const snap = c.events[2]!.data as SnapshotEvent;
    expect(snap.sessionKey).toBe("proj/S1");
    expect(snap.detail?.agents[0]?.title).toBe("Worker");
    expect(snap.detail?.master.lines[0]?.text).toBe("first prompt");

    await appendLines(f, [textLine("master line A"), textLine("master line B")]);
    await appendLines(agentPath(root, "proj", "S1", "a1"), [toolUseLine("t1", "Grep", { pattern: "TODO" })]);
    const seen: string[] = [];
    await c.waitFor((e) => {
      if (e.event === "batch") {
        const b = e.data as BatchEvent;
        for (const l of b.lines) for (const x of l.lines) seen.push(`${l.agentId}:${x.text}`);
      }
      return seen.length >= 3;
    });
    expect(seen).toContain("master:master line A");
    expect(seen).toContain("master:master line B");
    expect(seen).toContain("a1:Grep TODO");
    const ids = c.events.map((e) => e.id!);
    for (let i = 1; i < ids.length; i++) expect(ids[i]!).toBeGreaterThan(ids[i - 1]!);
    expect(ids[0]).toBe(1);
  });

  it("does not duplicate lines between snapshot and batches", async () => {
    const f = masterPath(root, "proj", "S1");
    await writeLines(f, [promptLine("p"), textLine("one")]);
    await start();
    await built.scanner.scanOnce();
    const c = sse("/api/stream?session=proj/S1");
    await c.connect();
    await c.waitFor((e) => e.event === "snapshot");
    await appendLines(f, [textLine("two")]);
    built.scanner.start();
    await c.waitFor((e) => e.event === "batch");
    await new Promise((r) => setTimeout(r, 300));
    const texts = c.events
      .filter((e) => e.event === "batch")
      .flatMap((e) => (e.data as BatchEvent).lines.flatMap((l) => l.lines.map((x) => x.text)));
    expect(texts).toEqual(["two"]);
  });

  it("sends a snapshot when a not yet existing session appears", async () => {
    await start();
    built.scanner.start();
    const c = sse("/api/stream?session=proj/LATE");
    await c.connect();
    await c.waitFor((e) => e.event === "snapshot");
    expect((c.events.find((e) => e.event === "snapshot")!.data as SnapshotEvent).detail).toBeNull();
    await writeLines(masterPath(root, "proj", "LATE"), [promptLine("late one")]);
    const second = await c.waitFor((e) => e.event === "snapshot" && (e.data as SnapshotEvent).detail !== null, 5000);
    expect((second.data as SnapshotEvent).sessionKey).toBe("proj/LATE");
  });

  it("auto-selects a session that appears later when no session param is given", async () => {
    await start();
    built.scanner.start();
    const c = sse("/api/stream");
    await c.connect();
    await c.waitFor((e) => e.event === "snapshot");
    await writeLines(masterPath(root, "proj", "S9"), [promptLine("new")]);
    const s = await c.waitFor((e) => e.event === "snapshot" && (e.data as SnapshotEvent).detail !== null);
    expect((s.data as SnapshotEvent).sessionKey).toBe("proj/S9");
  });

  it("announces removed sessions", async () => {
    const f = masterPath(root, "proj", "S1");
    await writeLines(f, [promptLine("p")]);
    await start();
    await built.scanner.scanOnce();
    built.scanner.start();
    const c = sse("/api/stream?session=proj/S1");
    await c.connect();
    await c.waitFor((e) => e.event === "snapshot");
    await rm(f);
    await c.waitFor((e) => e.event === "batch" && (e.data as BatchEvent).sessionRemoved === true);
  });

  it("delivers lines of an agent that reappears after it was removed", async () => {
    const f = masterPath(root, "proj", "S1");
    await writeLines(f, [promptLine("p")]);
    const a = agentPath(root, "proj", "S1", "a1");
    await writeLines(a, [textLine("old 1"), textLine("old 2"), textLine("old 3")]);
    await start();
    await built.scanner.scanOnce();
    const c = sse("/api/stream?session=proj/S1");
    await c.connect();
    await c.waitFor((e) => e.event === "snapshot");
    await rm(a);
    await built.scanner.scanOnce();
    await c.waitFor((e) => e.event === "batch" && (e.data as BatchEvent).removedAgentIds.includes("a1"));
    const from = c.events.length;
    await writeLines(a, [textLine("new 1")]);
    await built.scanner.scanOnce();
    await c.waitFor(
      (e) =>
        (e.event === "batch" && (e.data as BatchEvent).lines.some((l) => l.agentId === "a1" && l.lines.some((x) => x.text === "new 1"))) ||
        (e.event === "snapshot" && ((e.data as SnapshotEvent).detail?.agents.some((x) => x.id === "a1" && x.lines.some((l) => l.text === "new 1")) ?? false)),
      3000,
      from
    );
  });

  it("tracks client count and cleans up on close", async () => {
    await start();
    const c = sse("/api/stream");
    await c.connect();
    await c.waitFor((e) => e.event === "hello");
    expect(built.debug.sseClients).toBe(1);
    c.close();
    await waitFor(() => built.debug.sseClients === 0);
  });
});

describe("hook endpoint", () => {
  beforeEach(async () => {
    await writeLines(masterPath(root, "proj", "S1"), [promptLine("start", Date.now() - 60_000)]);
    await start({ COCKPIT_POLL_MS: "60000" });
    await built.scanner.scanOnce();
  });

  it("answers 200 with an empty body for everything", async () => {
    const cases: Array<[string, string | Buffer, Record<string, string>?]> = [
      ["valid", hookBody("PreToolUse", { tool_name: "Read", tool_input: { file_path: "/x" } })],
      ["invalid json", "{not json"],
      ["array", "[1,2]"],
      ["unknown event", hookBody("TotallyNewEvent")],
      ["missing fields", JSON.stringify({ foo: 1 })],
      ["empty", ""],
      ["plain text", "hello", { "content-type": "text/plain" }],
      ["no content type", hookBody("Notification"), {}],
      ["bad types", JSON.stringify({ hook_event_name: 5, session_id: {} })],
      ["oversize", JSON.stringify({ hook_event_name: "Notification", session_id: "S1", message: "x".repeat(1_300_000) })]
    ];
    for (const [name, body, headers] of cases) {
      const res = await post("/hook?src=cockpit", body, headers);
      expect(res.status, name).toBe(200);
      expect(res.body, name).toBe("");
      expect(res.headers["content-type"], name).toBeUndefined();
    }
    const dbg = (await (await fetch(url("/api/debug"))).json()) as Record<string, Record<string, number>>;
    expect(dbg["hookEvents"]?.["PreToolUse"]).toBe(1);
    expect(dbg["hookRejected"]?.["json"]).toBeGreaterThanOrEqual(1);
    expect(dbg["hookRejected"]?.["size"]).toBe(1);
  });

  it("PreToolUse sets currentAction within a second, before the transcript has the line", async () => {
    const t0 = Date.now();
    const res = await post(
      "/hook?src=cockpit",
      hookBody("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "tu77" })
    );
    expect(res.status).toBe(200);
    const detail = (await (await fetch(url("/api/session/proj/S1"))).json()) as SessionDetail;
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(detail.master.currentAction).toBe("Bash: npm test");
    expect(detail.master.status).toBe("running");
    expect(detail.master.lines.some((l) => l.text.includes("npm test"))).toBe(false);
  });

  it("hook SubagentStart creates an agent, helper events are ignored", async () => {
    await post("/hook", hookBody("SubagentStart", { agent_id: "agent-q1", agent_type: "web-fetch" }));
    await post("/hook", hookBody("SubagentStart", { agent_id: "agent-h1", agent_type: "" }));
    await post("/hook", hookBody("SubagentStop", { agent_id: "agent-h2" }));
    const detail = (await (await fetch(url("/api/session/proj/S1"))).json()) as SessionDetail;
    expect(detail.agents.map((a) => a.id)).toEqual(["q1"]);
    expect(built.debug.ignoredHelperAgents).toBe(2);
  });

  it("a hook triggers a debounced scan of the session", async () => {
    await appendLines(masterPath(root, "proj", "S1"), [textLine("appended while polling is slow")]);
    await post("/hook", hookBody("PostToolUse", { tool_use_id: "x" }));
    const found = await waitFor(
      () => built.store.getDetail("proj/S1")?.master.lines.some((l) => l.text.includes("appended while")),
      2000
    );
    expect(found).toBe(true);
  });
});

describe("debug endpoint", () => {
  it("has counters but no transcript text, paths or project names", async () => {
    const marker = "UNIQUE-MARKER-9f3a7c-secret-text";
    await writeLines(masterPath(root, "-Users-someone-proj-name", "S1"), [
      promptLine(marker, Date.now(), "/work/very-private-project"),
      textLine(marker),
      "{broken"
    ]);
    await writeLines(agentPath(root, "-Users-someone-proj-name", "S1", "a1"), [textLine(marker)]);
    await start();
    await built.scanner.scanOnce();
    await post("/hook", hookBody("Stop"));
    const raw = await (await fetch(url("/api/debug"))).text();
    const dbg = JSON.parse(raw) as Record<string, unknown>;
    expect(raw).not.toContain(marker);
    expect(raw).not.toContain(root);
    expect(raw).not.toContain("very-private-project");
    expect(raw).not.toContain("someone");
    for (const k of [
      "skippedLines",
      "ignoredHelperAgents",
      "hookEvents",
      "hookRejected",
      "finishSources",
      "lastScanAt",
      "lastScanDurationMs",
      "scanCount",
      "sseClients",
      "errors",
      "sessions",
      "agentsByStatus",
      "source"
    ]) {
      expect(dbg, k).toHaveProperty(k);
    }
    expect(dbg["sessions"]).toBe(1);
    expect(dbg["skippedLines"]).toEqual({ json: 1 });
    expect(dbg["source"]).toEqual({ ok: true });
    expect(dbg["scanCount"] as number).toBeGreaterThanOrEqual(1);
  });
});
