import { mkdir, rm, truncate, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig, type Config } from "../../server/src/config.js";
import { Debug } from "../../server/src/debug.js";
import { Scanner } from "../../server/src/scanner.js";
import { Store } from "../../server/src/store.js";
import {
  agentPath,
  appendLines,
  makeTmp,
  masterPath,
  metaPath,
  promptLine,
  textLine,
  toolUseLine,
  writeLines,
  writeMeta
} from "./helpers.js";

process.env["COCKPIT_LOG"] = "silent";

let root: string;
let config: Config;
let store: Store;
let debug: Debug;
let scanner: Scanner;

function mk(env: Record<string, string> = {}): void {
  config = loadConfig({ COCKPIT_DATA_DIR: root, COCKPIT_POLL_MS: "50", ...env });
  debug = new Debug();
  store = new Store(config, debug);
  scanner = new Scanner(config, store, debug);
}

beforeEach(async () => {
  root = await makeTmp();
  mk();
});

afterEach(async () => {
  await scanner.stop();
  await rm(root, { recursive: true, force: true });
});

describe("source state", () => {
  it("reports missing root", async () => {
    await rm(root, { recursive: true, force: true });
    await scanner.scanOnce();
    expect(scanner.getSource()).toMatchObject({ ok: false, code: "missing" });
  });

  it("reports an empty root as error but a project without sessions as ok", async () => {
    await scanner.scanOnce();
    expect(scanner.getSource()).toMatchObject({ ok: false, code: "empty" });
    await mkdir(join(root, "proj"));
    await scanner.scanOnce();
    expect(scanner.getSource()).toMatchObject({ ok: true });
  });

  it("is ok with a session, and keeps the label", async () => {
    mk({ COCKPIT_SOURCE_LABEL: "/host/path" });
    await writeLines(masterPath(root, "proj", "S1"), [promptLine("hi")]);
    await scanner.scanOnce();
    expect(scanner.getSource()).toEqual({ ok: true, path: "/host/path" });
  });
});

describe("discovery", () => {
  it("finds master, agents, meta and workflow agents with journal", async () => {
    await writeLines(masterPath(root, "-w-alpha", "S1"), [promptLine("Build it"), toolUseLine("tu1", "Agent", { description: "Explore" })]);
    await writeMeta(metaPath(root, "-w-alpha", "S1", "a1"), { agentType: "general-purpose", description: "Explore", toolUseId: "tu1", spawnDepth: 1 });
    await writeLines(agentPath(root, "-w-alpha", "S1", "a1"), [textLine("looking"), toolUseLine("t2", "Read", { file_path: "/work/alpha/x.ts" })]);
    await writeMeta(metaPath(root, "-w-alpha", "S1", "w1", "wf_1-2"), { agentType: "web-fetch", description: "WF", workflowPhase: "gather" });
    await writeLines(agentPath(root, "-w-alpha", "S1", "w1", "wf_1-2"), [textLine("wf text")]);
    await writeLines(join(root, "-w-alpha", "S1", "subagents", "workflows", "wf_1-2", "journal.jsonl"), [
      JSON.stringify({ type: "plan", agentId: "w2", key: "k", label: "Planned", phase: "gather" }),
      JSON.stringify({ type: "result", agentId: "w1", key: "k", result: "ok" })
    ]);
    await scanner.scanOnce();
    const d = store.getDetail("-w-alpha/S1")!;
    expect(d.summary.projectName).toBe("alpha");
    expect(d.summary.title).toBe("Build it");
    expect(d.master.lines.map((l) => l.kind)).toEqual(["user", "tool"]);
    expect(d.agents.map((a) => a.id).sort()).toEqual(["a1", "w1", "w2"]);
    const a1 = d.agents.find((a) => a.id === "a1")!;
    expect(a1.title).toBe("Explore");
    expect(a1.currentAction).toBe("Read x.ts");
    expect(a1.status).toBe("running");
    const w1 = d.agents.find((a) => a.id === "w1")!;
    expect(w1.workflowId).toBe("wf_1-2");
    expect(w1.status).toBe("done");
    expect(w1.finishSource).toBe("journal-result");
    expect(w1.workflowPhase).toBe("gather");
    const w2 = d.agents.find((a) => a.id === "w2")!;
    expect(w2.status).toBe("queued");
    expect(w2.title).toBe("Planned");
  });

  it("handles 150 agents in one session", async () => {
    await writeLines(masterPath(root, "p", "S1"), [promptLine("go")]);
    for (let i = 0; i < 150; i++) {
      await writeMeta(metaPath(root, "p", "S1", `ag${i}`), { agentType: "general-purpose", description: `Task ${i}` });
      await writeLines(agentPath(root, "p", "S1", `ag${i}`), [textLine(`line ${i}`)]);
    }
    const t0 = Date.now();
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.agents).toHaveLength(150);
    await scanner.scanOnce();
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("grows files incrementally and waits for complete lines", async () => {
    const f = masterPath(root, "p", "S1");
    await writeLines(f, [promptLine("start")]);
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.master.lineCount).toBe(1);
    await appendLines(f, [textLine("second")]);
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.master.lineCount).toBe(2);
    const half = textLine("third");
    const { appendFile } = await import("node:fs/promises");
    await appendFile(f, half.slice(0, 20));
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.master.lineCount).toBe(2);
    await appendFile(f, half.slice(20) + "\n");
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.master.lineCount).toBe(3);
    expect(debug.skippedLines["json"]).toBeUndefined();
  });

  it("counts broken lines without failing", async () => {
    await writeLines(masterPath(root, "p", "S1"), [promptLine("start"), "{broken", '{"type":"system"}', "[]"]);
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.master.lineCount).toBe(1);
    expect(debug.skippedLines).toEqual({ json: 1, shape: 1 });
  });

  it("retries an invalid meta.json after it is fixed", async () => {
    await writeLines(masterPath(root, "p", "S1"), [promptLine("x")]);
    const mp = metaPath(root, "p", "S1", "a1");
    await mkdir(join(root, "p", "S1", "subagents"), { recursive: true });
    await writeFile(mp, '{"agentType":"gen');
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.agents).toEqual([]);
    await writeFile(mp, JSON.stringify({ agentType: "general-purpose", description: "Fixed" }));
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.agents[0]?.title).toBe("Fixed");
  });
});

describe("rotation and deletion", () => {
  it("handles truncate and rewrite", async () => {
    const f = masterPath(root, "p", "S1");
    await writeLines(f, [promptLine("old prompt one"), textLine("old text number two"), textLine("old text number three")]);
    await scanner.scanOnce();
    store.drain();
    await truncate(f, 0);
    await writeLines(f, [textLine("n")]);
    await scanner.scanOnce();
    const d = store.getDetail("p/S1")!;
    expect(d.master.lines.map((l) => l.text)).toEqual(["n"]);
    expect(d.master.lineCount).toBe(1);
    expect(store.drain().resnapshot).toEqual(["p/S1"]);
  });

  it("removes a deleted session", async () => {
    const f = masterPath(root, "p", "S1");
    await writeLines(f, [promptLine("a")]);
    await writeLines(masterPath(root, "p", "S2"), [promptLine("b")]);
    await scanner.scanOnce();
    expect(store.sessionCount).toBe(2);
    await rm(f);
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")).toBeNull();
    expect(store.getDetail("p/S2")).not.toBeNull();
    expect(store.drain().batches.some((b) => b.sessionKey === "p/S1" && b.sessionRemoved)).toBe(true);
  });
});

describe("isolation and history", () => {
  it("keeps two projects with concurrent sessions apart", async () => {
    await writeLines(masterPath(root, "-w-alpha", "S1"), [promptLine("alpha job", Date.now(), "/work/alpha")]);
    await writeLines(masterPath(root, "-w-beta", "S1"), [promptLine("beta job", Date.now(), "/work/beta")]);
    await writeLines(agentPath(root, "-w-alpha", "S1", "x1"), [textLine("alpha agent")]);
    await writeLines(agentPath(root, "-w-beta", "S1", "x1"), [textLine("beta agent")]);
    await writeLines(agentPath(root, "-w-beta", "S1", "x2"), [textLine("beta agent 2")]);
    await scanner.scanOnce();
    const a = store.getDetail("-w-alpha/S1")!;
    const b = store.getDetail("-w-beta/S1")!;
    expect(a.summary.projectName).toBe("alpha");
    expect(b.summary.projectName).toBe("beta");
    expect(a.agents.map((x) => x.lines[0]?.text)).toEqual(["alpha agent"]);
    expect(b.agents.map((x) => x.lines[0]?.text)).toEqual(["beta agent", "beta agent 2"]);
    expect(a.master.lines[0]?.text).toBe("alpha job");
  });

  it("ignores sessions older than historyHours and loads them when they grow", async () => {
    const f = masterPath(root, "p", "OLD");
    await writeLines(f, [promptLine("ancient")]);
    await mkdir(join(root, "p", "OLD", "subagents"), { recursive: true });
    await writeLines(agentPath(root, "p", "OLD", "a1"), [textLine("old agent")]);
    const old = new Date(Date.now() - 48 * 3600 * 1000);
    for (const p of [f, agentPath(root, "p", "OLD", "a1"), join(root, "p", "OLD", "subagents"), join(root, "p", "OLD")]) {
      await utimes(p, old, old);
    }
    await writeLines(masterPath(root, "p", "NEW"), [promptLine("fresh")]);
    await scanner.scanOnce();
    expect(store.sessionKeys()).toEqual(["p/NEW"]);
    expect(scanner.getSource().ok).toBe(true);
    await appendLines(f, [textLine("woke up")]);
    await scanner.scanOnce();
    await scanner.scanNow("p/OLD");
    expect(store.hasSession("p/OLD")).toBe(true);
  });

  it("unloads a tracked session once all its files are older than historyHours", async () => {
    const f = masterPath(root, "p", "S1");
    const a = agentPath(root, "p", "S1", "a1");
    await writeLines(f, [promptLine("hello")]);
    await writeLines(a, [textLine("agent")]);
    await writeLines(masterPath(root, "p", "S2"), [promptLine("other")]);
    await scanner.scanOnce();
    expect(store.hasSession("p/S1")).toBe(true);
    store.drain();
    const old = new Date(Date.now() - 48 * 3600 * 1000);
    for (const p of [f, a]) await utimes(p, old, old);
    await scanner.scanOnce();
    expect(store.hasSession("p/S1")).toBe(false);
    expect(store.hasSession("p/S2")).toBe(true);
    expect(store.drain().batches.some((b) => b.sessionKey === "p/S1" && b.sessionRemoved)).toBe(true);
    await appendLines(f, [textLine("back")]);
    await scanner.scanNow("p/S1");
    expect(store.hasSession("p/S1")).toBe(true);
  });

  it("keeps a tracked session while one of its agent files is recent", async () => {
    const f = masterPath(root, "p", "S1");
    await writeLines(f, [promptLine("hello")]);
    await writeLines(agentPath(root, "p", "S1", "a1"), [textLine("agent")]);
    await scanner.scanOnce();
    const old = new Date(Date.now() - 48 * 3600 * 1000);
    await utimes(f, old, old);
    await scanner.scanOnce();
    expect(store.hasSession("p/S1")).toBe(true);
  });

  it("uses file mtime for activity of historic files and now for growth", async () => {
    const f = masterPath(root, "p", "S1");
    await writeLines(f, [promptLine("hello", Date.now() - 3600_000)]);
    const t = new Date(Date.now() - 600_000);
    await utimes(f, t, t);
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.master.status).toBe("waiting");
    await appendLines(f, [textLine("alive", Date.now() - 3_000_000)]);
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.master.status).toBe("running");
  });

  it("scanNow(sessionKey) picks up changes quickly and polling start/stop works", async () => {
    const f = masterPath(root, "p", "S1");
    await writeLines(f, [promptLine("start")]);
    scanner.start();
    await new Promise((r) => setTimeout(r, 150));
    expect(store.hasSession("p/S1")).toBe(true);
    await scanner.stop();
    await appendLines(f, [textLine("x")]);
    await scanner.scanNow("p/S1");
    expect(store.getDetail("p/S1")!.master.lineCount).toBe(2);
  });
});

describe("agent removal", () => {
  it("removes an agent when transcript and meta disappear and reports it in the batch", async () => {
    await writeLines(masterPath(root, "p", "S1"), [promptLine("start")]);
    await writeMeta(metaPath(root, "p", "S1", "a1"), { agentType: "general-purpose", description: "x" });
    await writeLines(agentPath(root, "p", "S1", "a1"), [textLine("hi")]);
    await writeLines(agentPath(root, "p", "S1", "a2"), [textLine("hi")]);
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.agents.map((a) => a.id).sort()).toEqual(["a1", "a2"]);
    store.drain();

    await rm(agentPath(root, "p", "S1", "a1"));
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.agents.map((a) => a.id).sort()).toEqual(["a1", "a2"]);

    await rm(metaPath(root, "p", "S1", "a1"));
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.agents.map((a) => a.id)).toEqual(["a2"]);
    const batch = store.drain().batches.find((b) => b.sessionKey === "p/S1")!;
    expect(batch.removedAgentIds).toEqual(["a1"]);

    await rm(join(root, "p", "S1", "subagents"), { recursive: true, force: true });
    await scanner.scanOnce();
    expect(store.getDetail("p/S1")!.agents).toEqual([]);
    expect(store.drain().batches.find((b) => b.sessionKey === "p/S1")!.removedAgentIds).toEqual(["a2"]);
  });
});
