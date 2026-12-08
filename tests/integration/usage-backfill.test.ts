import { renameSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { rm, truncate, utimes } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig, type Config } from "../../server/src/config.js";
import { Debug } from "../../server/src/debug.js";
import { Scanner } from "../../server/src/scanner.js";
import { Store } from "../../server/src/store.js";
import { scanHeadUsage } from "../../server/src/usage-backfill.js";
import { agentPath, makeTmp, masterPath, metaPath, writeLines, writeMeta } from "./helpers.js";

process.env["COCKPIT_LOG"] = "silent";

let root: string;
let config: Config;
let store: Store;
let scanner: Scanner;

function mk(tailBytes: number): void {
  config = loadConfig({ COCKPIT_DATA_DIR: root, COCKPIT_POLL_MS: "50", COCKPIT_INITIAL_TAIL_BYTES: String(tailBytes) });
  const debug = new Debug();
  store = new Store(config, debug);
  scanner = new Scanner(config, store, debug);
}

beforeEach(async () => {
  root = await makeTmp();
  mk(1024);
});

afterEach(async () => {
  await scanner.stop();
  await rm(root, { recursive: true, force: true });
});

/** Assistant line carrying usage. Ids and numbers have fixed width, so every line has the same byte length. */
function uLine(id: string, output: number, ts = Date.now()): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: new Date(ts).toISOString(),
    cwd: "/work/alpha",
    message: {
      role: "assistant",
      id,
      model: "claude-test",
      content: [{ type: "text", text: "p".repeat(40) }],
      usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 100, cache_creation_input_tokens: 1 }
    }
  });
}

/** Claude Code writes one line per content block with the same id: pairs (output 10, then 50). */
function pairs(count: number, prefix = "msg_"): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `${prefix}${String(i).padStart(5, "0")}`;
    out.push(uLine(id, 10), uLine(id, 50));
  }
  return out;
}

function lineLen(lines: string[]): number {
  expect(new Set(lines.map((l) => l.length)).size).toBe(1);
  return lines[0]!.length + 1;
}

describe("usage backfill", () => {
  // An odd number of tail lines makes the tail start on the second line of a pair, so one message
  // id straddles the boundary. 201 lines hold ~100 ids, more than the 64 remembered per agent, so
  // the straddling id has already left the bounded map when the backfill finishes.
  for (const tailLines of [51, 201]) {
    it(`counts head and tail once with a pair straddling the boundary (tail ${tailLines} lines)`, async () => {
      const lines = pairs(500);
      await writeLines(masterPath(root, "proj", "S1"), lines);
      mk(tailLines * lineLen(lines));
      await scanner.scanOnce();
      await scanner.backfillIdle();
      const d = store.getDetail("proj/S1")!;
      expect(d.master.usage).toEqual({ input: 5000, output: 25_000, cacheRead: 50_000, cacheWrite: 500 });
      expect(d.summary.usage).toEqual(d.master.usage);
    });
  }

  it("pushes the backfilled total through the batch path", async () => {
    const lines = pairs(500);
    await writeLines(masterPath(root, "proj", "S1"), lines);
    mk(51 * lineLen(lines));
    await scanner.scanOnce();
    store.drain();
    await scanner.backfillIdle();
    const b = store.drain().batches.find((x) => x.sessionKey === "proj/S1")!;
    expect(b.summary?.usage?.output).toBe(25_000);
    expect(b.agents.find((a) => a.id === "master")?.usage?.output).toBe(25_000);
  });

  it("covers subagent files", async () => {
    await writeLines(masterPath(root, "proj", "S1"), [uLine("m1", 7)]);
    const lines = pairs(300, "sub_");
    await writeMeta(metaPath(root, "proj", "S1", "a1"), { description: "d", agentType: "x" });
    await writeLines(agentPath(root, "proj", "S1", "a1"), lines);
    mk(51 * lineLen(lines));
    await scanner.scanOnce();
    await scanner.backfillIdle();
    const d = store.getDetail("proj/S1")!;
    expect(d.agents.find((a) => a.id === "a1")?.usage).toEqual({ input: 3000, output: 15_000, cacheRead: 30_000, cacheWrite: 300 });
    expect(d.master.usage?.output).toBe(7);
    expect(d.summary.usage?.output).toBe(15_007);
  });

  it("handles several large files at once", async () => {
    const lines = pairs(200);
    for (let i = 0; i < 6; i++) await writeLines(masterPath(root, "proj", `S${i}`), lines);
    mk(31 * lineLen(lines));
    await scanner.scanOnce();
    await scanner.backfillIdle();
    for (let i = 0; i < 6; i++) expect(store.getDetail(`proj/S${i}`)!.master.usage?.output).toBe(10_000);
  });

  it("does not backfill sessions outside the history window", async () => {
    const file = masterPath(root, "proj", "S1");
    await writeLines(file, pairs(200));
    const old = new Date(Date.now() - 100 * 3_600_000);
    await utimes(file, old, old);
    mk(1024);
    await scanner.scanOnce();
    await scanner.backfillIdle();
    expect(store.getDetail("proj/S1")).toBeNull();
  });

  it("lets the reset win when the file is truncated and rewritten during the backfill", async () => {
    const file = masterPath(root, "proj", "S1");
    await writeLines(file, pairs(500));
    mk(1024);
    await scanner.scanOnce();
    await truncate(file, 0);
    await writeLines(file, [uLine("fresh", 33)]);
    await scanner.scanOnce();
    await scanner.backfillIdle();
    expect(store.getDetail("proj/S1")!.master.usage).toEqual({ input: 10, output: 33, cacheRead: 100, cacheWrite: 1 });
  });

  it("scanHeadUsage aborts on request and on truncation", async () => {
    const file = masterPath(root, "proj", "S1");
    const lines = pairs(100);
    await writeLines(file, lines);
    const size = lines.length * lineLen(lines);
    expect(await scanHeadUsage(file, size, () => false)).toMatchObject({ total: { output: 5000 } });
    expect(await scanHeadUsage(file, size, () => true)).toBeUndefined();
    let calls = 0;
    const res = await scanHeadUsage(file, size, () => {
      if (calls++ === 0) truncateSync(file, 10);
      return false;
    });
    expect(res).toBeUndefined();
  });

  it("scanHeadUsage aborts when the file is replaced by a rename rotation mid-scan", async () => {
    const file = masterPath(root, "proj", "S1");
    // More than two 1-MiB read chunks, so the rotation happens between chunks.
    const lines = pairs(5000);
    await writeLines(file, lines);
    const size = lines.length * lineLen(lines);
    expect(size).toBeGreaterThan(2 * 1024 * 1024);
    expect(await scanHeadUsage(file, size, () => false)).toMatchObject({ total: { output: 5000 * 50 } });
    let calls = 0;
    const res = await scanHeadUsage(file, size, () => {
      if (calls++ === 1) {
        // Rotate: move the open file away and put a same-sized new file at the path.
        renameSync(file, file + ".old");
        writeFileSync(file, lines.join("\n") + "\n");
      }
      return false;
    });
    expect(calls).toBeGreaterThan(1);
    expect(res).toBeUndefined();
  });

  it("scanHeadUsage aborts when the file is removed mid-scan", async () => {
    const file = masterPath(root, "proj", "S1");
    const lines = pairs(5000);
    await writeLines(file, lines);
    const size = lines.length * lineLen(lines);
    let calls = 0;
    const res = await scanHeadUsage(file, size, () => {
      if (calls++ === 1) unlinkSync(file);
      return false;
    });
    expect(res).toBeUndefined();
  });
});
