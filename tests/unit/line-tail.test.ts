import { appendFile, mkdtemp, rename, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LineTail } from "../../server/src/line-tail.js";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cockpit-tail-"));
  file = join(dir, "t.jsonl");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("LineTail", () => {
  it("reports missing files", async () => {
    const t = new LineTail(file, { initialTailBytes: 1000 });
    expect(await t.read()).toEqual({ lines: [], reset: false, missing: true });
  });

  it("emits only terminated lines and keeps partial carry", async () => {
    await writeFile(file, 'one\ntwo\npar');
    const t = new LineTail(file, { initialTailBytes: 1000 });
    expect((await t.read()).lines).toEqual(["one", "two"]);
    await appendFile(file, "tial\nthree\n");
    expect((await t.read()).lines).toEqual(["partial", "three"]);
    expect((await t.read()).lines).toEqual([]);
  });

  it("strips CR and skips empty lines", async () => {
    await writeFile(file, "a\r\n\nb\r\n");
    const t = new LineTail(file, { initialTailBytes: 1000 });
    expect((await t.read()).lines).toEqual(["a", "b"]);
  });

  it("handles a multibyte character split across writes", async () => {
    const bytes = Buffer.from("héllo wörld ✓\n", "utf8");
    const cut = bytes.indexOf(0xc3) + 1;
    await writeFile(file, bytes.subarray(0, cut));
    const t = new LineTail(file, { initialTailBytes: 1000 });
    expect((await t.read()).lines).toEqual([]);
    await appendFile(file, bytes.subarray(cut));
    expect((await t.read()).lines).toEqual(["héllo wörld ✓"]);
    const emoji = Buffer.from("x😀y\n", "utf8");
    await appendFile(file, emoji.subarray(0, 3));
    expect((await t.read()).lines).toEqual([]);
    await appendFile(file, emoji.subarray(3));
    expect((await t.read()).lines).toEqual(["x😀y"]);
  });

  it("detects truncation", async () => {
    await writeFile(file, "aaaa\nbbbb\ncccc\n");
    const t = new LineTail(file, { initialTailBytes: 1000 });
    await t.read();
    await truncate(file, 0);
    await appendFile(file, "n1\n");
    const r = await t.read();
    expect(r.reset).toBe(true);
    expect(r.lines).toEqual(["n1"]);
  });

  it("detects rotation by inode", async () => {
    await writeFile(file, "x\n");
    const t = new LineTail(file, { initialTailBytes: 1000 });
    await t.read();
    await rename(file, join(dir, "old.jsonl"));
    await writeFile(file, "yyyyyyyyyy\nz\n");
    const r = await t.read();
    expect(r.reset).toBe(true);
    expect(r.lines).toEqual(["yyyyyyyyyy", "z"]);
  });

  it("reads only the tail of a big file and drops the partial first line", async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line-${String(i).padStart(4, "0")}`);
    await writeFile(file, lines.join("\n") + "\n");
    const t = new LineTail(file, { initialTailBytes: 100 });
    const r = await t.read();
    expect(r.reset).toBe(false);
    expect(r.lines.length).toBeGreaterThan(5);
    expect(r.lines.length).toBeLessThan(15);
    expect(r.lines.at(-1)).toBe("line-0199");
    for (const l of r.lines) expect(l).toMatch(/^line-\d{4}$/);
    await appendFile(file, "more\n");
    expect((await t.read()).lines).toEqual(["more"]);
  });

  it("keeps the first line of the tail when the tail starts exactly at a line boundary", async () => {
    await writeFile(file, "aaaa\nbbbb\ncccc\n");
    const t = new LineTail(file, { initialTailBytes: 10 });
    expect((await t.read()).lines).toEqual(["bbbb", "cccc"]);
  });

  it("drops an oversized carry and counts it", async () => {
    const t = new LineTail(file, { initialTailBytes: 10_000_000, maxCarryBytes: 1000 });
    await writeFile(file, "x".repeat(5000));
    expect((await t.read()).lines).toEqual([]);
    expect(t.dropped).toBe(1);
    await appendFile(file, "yyy\nnext\n");
    expect((await t.read()).lines).toEqual(["next"]);
  });

  it("reports the line boundary of a skipped head once, and nothing for small files", async () => {
    await writeFile(file, "aaaa\nbbbb\ncccc\ndddd\n");
    const t = new LineTail(file, { initialTailBytes: 10 });
    const r = await t.read();
    expect(r.lines).toEqual(["cccc", "dddd"]);
    expect(r.headEnd).toBe(10);
    await appendFile(file, "eeee\n");
    expect((await t.read()).headEnd).toBeUndefined();
    expect((await new LineTail(file, { initialTailBytes: 1000 }).read()).headEnd).toBeUndefined();
  });
});
