import { open, stat } from "node:fs/promises";
import type { TokenUsage } from "../../shared/protocol.js";
import { parseUsageLine, type UsageCounts } from "./transcript-adapter.js";

const CHUNK = 1024 * 1024;
const NEWLINE = 10;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const RECENT_IDS = 64;
const USAGE_MARK = Buffer.from('"usage"');
const ASSISTANT_MARK = Buffer.from('"assistant"');

export interface HeadUsage {
  total: TokenUsage;
  /** The last (at most 64) message ids of the head with their final usage, for boundary dedupe. */
  recent: Map<string, UsageCounts>;
}

function add(into: TokenUsage, u: UsageCounts, sign: 1 | -1): void {
  into.input = Math.max(0, into.input + sign * u.input);
  into.output = Math.max(0, into.output + sign * u.output);
  into.cacheRead = Math.max(0, into.cacheRead + sign * u.cacheRead);
  into.cacheWrite = Math.max(0, into.cacheWrite + sign * u.cacheWrite);
}

const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Streams bytes [0, headEnd) of a transcript and sums usage per message id (last line per id wins,
 * same rules as the live path, ids bounded to the last 64). Memory stays bounded (one chunk plus a
 * carry of at most one line). Returns undefined when aborted or when the file was truncated, removed
 * or replaced (rename rotation) meanwhile.
 */
export async function scanHeadUsage(
  path: string,
  headEnd: number,
  isAborted: () => boolean
): Promise<HeadUsage | undefined> {
  let fh;
  try {
    fh = await open(path, "r");
  } catch {
    return undefined;
  }
  try {
    const first = await fh.stat();
    if (first.size < headEnd) return undefined;
    const total: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const recent = new Map<string, UsageCounts>();
    const count = (line: Buffer): void => {
      // Cheap prefilter on raw bytes: only usage-bearing assistant lines are parsed.
      if (line.indexOf(USAGE_MARK) < 0 || line.indexOf(ASSISTANT_MARK) < 0) return;
      const rec = parseUsageLine(line.toString("utf8"));
      if (!rec) return;
      if (rec.messageId === undefined) {
        add(total, rec.usage, 1);
        return;
      }
      const seen = recent.get(rec.messageId);
      if (seen) {
        add(total, seen, -1);
        recent.delete(rec.messageId);
      }
      add(total, rec.usage, 1);
      recent.set(rec.messageId, { ...rec.usage });
      while (recent.size > RECENT_IDS) {
        const k = recent.keys().next();
        if (k.done) break;
        recent.delete(k.value);
      }
    };

    const chunk = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(1, headEnd)));
    let pos = 0;
    let carry: Buffer = Buffer.alloc(0);
    let skipping = false;
    while (pos < headEnd) {
      if (isAborted()) return undefined;
      const want = Math.min(chunk.length, headEnd - pos);
      const { bytesRead } = await fh.read(chunk, 0, want, pos);
      if (bytesRead <= 0) return undefined;
      pos += bytesRead;
      const buf: Buffer = carry.length > 0 ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
      carry = Buffer.alloc(0);
      let start = 0;
      let proceed = true;
      if (skipping) {
        const nl = buf.indexOf(NEWLINE);
        if (nl < 0) proceed = false;
        else {
          start = nl + 1;
          skipping = false;
        }
      }
      if (proceed) {
        for (;;) {
          const nl = buf.indexOf(NEWLINE, start);
          if (nl < 0) break;
          if (nl > start) count(buf.subarray(start, nl));
          start = nl + 1;
        }
        const rest = buf.length - start;
        if (rest > MAX_LINE_BYTES) skipping = true;
        else if (rest > 0) carry = Buffer.from(buf.subarray(start));
      }
      await yieldLoop();
      // Truncation or replacement while scanning: give up, the reset logic takes over. stat(path),
      // not fh.stat(): the open descriptor keeps pointing at the old file after a rename rotation,
      // so only the path tells whether it still names the file being read.
      let st;
      try {
        st = await stat(path);
      } catch {
        return undefined;
      }
      if (st.size < headEnd || st.ino !== first.ino || st.dev !== first.dev) return undefined;
    }
    if (isAborted()) return undefined;
    // headEnd is a line boundary, so a leftover carry would be an unterminated last line.
    if (carry.length > 0) count(carry);
    return { total, recent };
  } finally {
    await fh.close();
  }
}
