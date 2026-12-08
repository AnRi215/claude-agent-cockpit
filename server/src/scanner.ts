import { readdir, readFile, stat } from "node:fs/promises";
import type { Dirent, Stats } from "node:fs";
import { join } from "node:path";
import type { SourceState } from "../../shared/protocol.js";
import type { Config } from "./config.js";
import type { Debug } from "./debug.js";
import { LineTail } from "./line-tail.js";
import { scanHeadUsage } from "./usage-backfill.js";
import type { Store, Target, UsageBackfillToken } from "./store.js";
import {
  classifyPath,
  parseJournalLine,
  classifyJournalLine,
  parseMetaJson,
  parseTranscriptLine,
  type PathInfo,
  type TranscriptRecord
} from "./transcript-adapter.js";

const FS_CONCURRENCY = 16;
const SESSION_CONCURRENCY = 4;
const BACKFILL_CONCURRENCY = 2;
const RECHECK_OLD_MS = 10_000;
const MAX_WALK_DEPTH = 4;
const DEBOUNCE_MS = 50;
const SAFE = /^[A-Za-z0-9._-]{1,255}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

interface FileEntry {
  abs: string;
  rel: string;
  info: PathInfo;
  stats: Stats;
}

interface FileState {
  size: number;
  mtimeMs: number;
  ino: number;
  tail?: LineTail;
  seen: boolean;
  backfill?: BackfillJob;
}

interface BackfillJob {
  aborted: boolean;
}

interface Track {
  key: string;
  projectDir: string;
  sessionId: string;
  files: Map<string, FileState>;
}

interface SessionRef {
  projectDir: string;
  sessionId: string;
  hasDir: boolean;
}

function errCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : "UNKNOWN";
}

function validName(name: string): boolean {
  return SAFE.test(name) && name !== "." && name !== "..";
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

export class Scanner {
  private readonly tracked = new Map<string, Track>();
  private readonly skipped = new Map<string, number>();
  private source: SourceState;
  private running = false;
  private timer: NodeJS.Timeout | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  private pendingKeys = new Set<string>();
  private pendingFull = false;
  private waiters: Array<() => void> = [];
  private stopped = false;
  private backfillActive = 0;
  private readonly backfillQueue: Array<() => void> = [];
  private readonly backfillJobs = new Set<Promise<void>>();

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly debug: Debug
  ) {
    this.source = { ok: false, code: "missing", path: config.sourceLabel };
  }

  getSource(): SourceState {
    return { ...this.source };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    const loop = (): void => {
      if (!this.running) return;
      this.exclusive(() => this.scanAll()).finally(() => {
        if (!this.running) return;
        this.timer = setTimeout(loop, this.config.pollMs);
        this.timer.unref();
      });
    };
    loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
    await this.chain;
    await this.backfillIdle();
    for (const w of this.waiters.splice(0)) w();
  }

  /** Resolves when no usage backfill is running or queued. */
  async backfillIdle(): Promise<void> {
    while (this.backfillJobs.size > 0) await Promise.all([...this.backfillJobs]);
  }

  scanOnce(): Promise<void> {
    return this.exclusive(() => this.scanAll());
  }

  scanNow(sessionKey?: string): Promise<void> {
    if (sessionKey) this.pendingKeys.add(sessionKey);
    else this.pendingFull = true;
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
      if (!this.debounceTimer) {
        this.debounceTimer = setTimeout(() => void this.runDebounced(), DEBOUNCE_MS);
        this.debounceTimer.unref();
      }
    });
  }

  private async runDebounced(): Promise<void> {
    this.debounceTimer = undefined;
    const keys = [...this.pendingKeys];
    const full = this.pendingFull;
    const waiters = this.waiters.splice(0);
    this.pendingKeys = new Set();
    this.pendingFull = false;
    try {
      await this.exclusive(async () => {
        if (full) {
          await this.scanAll();
          return;
        }
        for (const key of keys) await this.scanKey(key);
        this.store.tick(Date.now());
      });
    } finally {
      for (const w of waiters) w();
    }
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.chain.then(fn);
    this.chain = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private async scanKey(key: string): Promise<void> {
    const [projectDir, sessionId, extra] = key.split("/");
    if (!projectDir || !sessionId || extra !== undefined || !validName(projectDir) || !ID.test(sessionId)) return;
    let hasDir = false;
    try {
      hasDir = (await stat(join(this.config.dataDir, projectDir, sessionId))).isDirectory();
    } catch {
      hasDir = false;
    }
    try {
      await this.processSession({ projectDir, sessionId, hasDir }, true);
    } catch (error) {
      this.debug.error(errCode(error));
    }
  }

  private async scanAll(): Promise<void> {
    const t0 = Date.now();
    const root = this.config.dataDir;
    let top: Dirent[];
    try {
      top = await readdir(root, { withFileTypes: true });
    } catch (error) {
      const code = errCode(error);
      this.source = { ok: false, code: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable", path: this.config.sourceLabel };
      this.debug.scanDone(Date.now(), Date.now() - t0);
      return;
    }
    const projectDirs = top.filter((d) => d.isDirectory() && validName(d.name));
    const lists = await mapLimit(projectDirs, FS_CONCURRENCY, async (d) => {
      try {
        return { name: d.name, entries: await readdir(join(root, d.name), { withFileTypes: true }) };
      } catch (error) {
        this.debug.error(errCode(error));
        return { name: d.name, entries: [] as Dirent[], failed: true };
      }
    });
    const refs: SessionRef[] = [];
    let failedAll = lists.length > 0;
    for (const l of lists) {
      if (!("failed" in l)) failedAll = false;
      const dirs = new Set(l.entries.filter((e) => e.isDirectory()).map((e) => e.name));
      for (const e of l.entries) {
        if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
        const sessionId = e.name.slice(0, -".jsonl".length);
        if (!ID.test(sessionId)) continue;
        refs.push({ projectDir: l.name, sessionId, hasDir: dirs.has(sessionId) });
      }
    }
    const seen = new Set(refs.map((r) => `${r.projectDir}/${r.sessionId}`));
    if (lists.length > 0 && failedAll) {
      this.source = { ok: false, code: "unreadable", path: this.config.sourceLabel };
    } else if (lists.length === 0) {
      this.source = { ok: false, code: "empty", path: this.config.sourceLabel };
    } else {
      this.source = { ok: true, path: this.config.sourceLabel };
    }
    const projectFailed = new Set(lists.filter((l) => "failed" in l).map((l) => l.name));
    for (const key of [...this.tracked.keys()]) {
      const track = this.tracked.get(key);
      if (!seen.has(key) && track && !projectFailed.has(track.projectDir)) this.dropSession(key);
    }
    for (const key of [...this.skipped.keys()]) if (!seen.has(key)) this.skipped.delete(key);

    await mapLimit(refs, SESSION_CONCURRENCY, async (ref) => {
      try {
        await this.processSession(ref, false);
      } catch (error) {
        this.debug.error(errCode(error));
      }
    });
    const now = Date.now();
    this.store.tick(now);
    this.debug.scanDone(now, now - t0);
  }

  private dropSession(key: string): void {
    const track = this.tracked.get(key);
    if (track) for (const st of track.files.values()) if (st.backfill) st.backfill.aborted = true;
    this.tracked.delete(key);
    this.skipped.delete(key);
    this.store.removeSession(key);
  }

  private async processSession(ref: SessionRef, force: boolean): Promise<void> {
    const key = `${ref.projectDir}/${ref.sessionId}`;
    const track = this.tracked.get(key);
    const now = Date.now();
    const historyMs = this.config.historyHours * 3_600_000;
    const sessionDir = join(this.config.dataDir, ref.projectDir, ref.sessionId);
    const masterPath = join(this.config.dataDir, ref.projectDir, `${ref.sessionId}.jsonl`);

    let masterStats: Stats;
    try {
      masterStats = await stat(masterPath);
    } catch (error) {
      if (errCode(error) === "ENOENT") {
        if (track) this.dropSession(key);
        return;
      }
      throw error;
    }

    if (!track && !force) {
      const next = this.skipped.get(key);
      if (next !== undefined && now < next) return;
      let recent = now - masterStats.mtimeMs <= historyMs;
      if (!recent && ref.hasDir) {
        try {
          recent = now - (await stat(sessionDir)).mtimeMs <= historyMs;
          if (!recent) recent = now - (await stat(join(sessionDir, "subagents"))).mtimeMs <= historyMs;
        } catch {
          recent = false;
        }
      }
      if (!recent) {
        this.skipped.set(key, now + RECHECK_OLD_MS);
        return;
      }
    }

    const files = ref.hasDir ? await this.walk(ref) : [];
    if (!force) {
      let newest = masterStats.mtimeMs;
      for (const f of files) newest = Math.max(newest, f.stats.mtimeMs);
      if (now - newest > historyMs) {
        if (track) this.dropSession(key);
        this.skipped.set(key, now + RECHECK_OLD_MS);
        return;
      }
    }
    this.skipped.delete(key);

    let current = track;
    if (!current) {
      current = { key, projectDir: ref.projectDir, sessionId: ref.sessionId, files: new Map() };
      this.tracked.set(key, current);
      this.store.ensureSession(ref.projectDir, ref.sessionId, Math.floor(masterStats.mtimeMs));
    }

    await this.processFile(current, { abs: masterPath, rel: `${ref.projectDir}/${ref.sessionId}.jsonl`, info: { kind: "master", projectDir: ref.projectDir, sessionId: ref.sessionId }, stats: masterStats });

    const ordered = files.slice().sort((a, b) => {
      const d = a.stats.birthtimeMs - b.stats.birthtimeMs;
      return d !== 0 ? d : a.rel < b.rel ? -1 : 1;
    });
    const present = new Set<string>(ordered.map((f) => f.rel));
    present.add(`${ref.projectDir}/${ref.sessionId}.jsonl`);
    const goneAgents = new Set<string>();
    for (const rel of [...current.files.keys()]) {
      if (present.has(rel)) continue;
      const goneState = current.files.get(rel);
      if (goneState?.backfill) goneState.backfill.aborted = true;
      current.files.delete(rel);
      const gone = classifyPath(rel);
      if (!gone || !gone.agentId || (gone.kind !== "agent" && gone.kind !== "agent-meta")) continue;
      const base = rel.slice(0, rel.lastIndexOf("/") + 1) + `agent-${gone.agentId}`;
      if (!present.has(`${base}.jsonl`) && !present.has(`${base}.meta.json`)) goneAgents.add(gone.agentId);
    }
    for (const id of goneAgents) this.store.removeAgent(key, id);
    for (const f of ordered) {
      try {
        await this.processFile(current, f);
      } catch (error) {
        this.debug.error(errCode(error));
      }
    }
  }

  private async walk(ref: SessionRef): Promise<FileEntry[]> {
    const base = join(this.config.dataDir, ref.projectDir, ref.sessionId, "subagents");
    const relBase = `${ref.projectDir}/${ref.sessionId}/subagents`;
    const found: Array<{ abs: string; rel: string; info: PathInfo }> = [];
    const visit = async (abs: string, rel: string, depth: number): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await readdir(abs, { withFileTypes: true });
      } catch (error) {
        const code = errCode(error);
        if (code !== "ENOENT" && code !== "ENOTDIR") this.debug.error(code);
        return;
      }
      for (const e of entries) {
        if (!validName(e.name)) continue;
        if (e.isDirectory()) {
          if (depth < MAX_WALK_DEPTH - 1) await visit(join(abs, e.name), `${rel}/${e.name}`, depth + 1);
        } else if (e.isFile()) {
          const info = classifyPath(`${rel}/${e.name}`);
          if (info) found.push({ abs: join(abs, e.name), rel: `${rel}/${e.name}`, info });
        }
      }
    };
    await visit(base, relBase, 0);
    const stats = await mapLimit(found, FS_CONCURRENCY, async (f) => {
      try {
        return await stat(f.abs);
      } catch {
        return undefined;
      }
    });
    const out: FileEntry[] = [];
    found.forEach((f, i) => {
      const st = stats[i];
      if (st) out.push({ ...f, stats: st });
    });
    return out;
  }

  private startBackfill(
    state: FileState,
    abs: string,
    key: string,
    target: Target,
    headEnd: number,
    token: UsageBackfillToken
  ): void {
    const job: BackfillJob = { aborted: false };
    state.backfill = job;
    const run = async (): Promise<void> => {
      await new Promise<void>((resolve) => {
        if (this.backfillActive < BACKFILL_CONCURRENCY) {
          this.backfillActive += 1;
          resolve();
        } else this.backfillQueue.push(() => {
          this.backfillActive += 1;
          resolve();
        });
      });
      try {
        const head = job.aborted || this.stopped ? undefined : await scanHeadUsage(abs, headEnd, () => job.aborted || this.stopped);
        if (head && !job.aborted && !this.stopped) this.store.applyUsageBackfill(key, target, token, head);
        else this.store.cancelUsageBackfill(key, target, token);
      } catch (error) {
        this.debug.error(errCode(error));
        this.store.cancelUsageBackfill(key, target, token);
      } finally {
        if (state.backfill === job) delete state.backfill;
        this.backfillActive -= 1;
        this.backfillQueue.shift()?.();
      }
    };
    const p = run().finally(() => this.backfillJobs.delete(p));
    this.backfillJobs.add(p);
  }

  private async processFile(track: Track, f: FileEntry): Promise<void> {
    let state = track.files.get(f.rel);
    const isNew = state === undefined;
    if (!state) {
      state = { size: -1, mtimeMs: -1, ino: -1, seen: false };
      track.files.set(f.rel, state);
    }
    const unchanged = !isNew && state.size === f.stats.size && state.mtimeMs === f.stats.mtimeMs && state.ino === f.stats.ino;
    if (unchanged) return;
    const first = !state.seen;
    const seenAt = first ? Math.floor(Math.min(f.stats.mtimeMs, Date.now())) : Date.now();
    const key = track.key;
    const info = f.info;

    if (info.kind === "agent-meta") {
      const text = await readFile(f.abs, "utf8");
      const parsed = parseMetaJson(text);
      if (!parsed.ok || !parsed.meta || !info.agentId) {
        this.debug.skipped("json");
        return;
      }
      this.store.ingestMeta(key, info.agentId, info.workflowId, parsed.meta, seenAt);
      state.size = f.stats.size;
      state.mtimeMs = f.stats.mtimeMs;
      state.ino = f.stats.ino;
      state.seen = true;
      return;
    }

    if (!state.tail) state.tail = new LineTail(f.abs, { initialTailBytes: this.config.initialTailBytes });
    const target: Target =
      info.kind === "master"
        ? { kind: "master" }
        : { kind: "agent", agentId: info.agentId ?? "", workflowId: info.workflowId };
    if (info.kind === "agent" && !info.agentId) return;
    if (info.kind === "agent" && first) this.store.ensureAgent(key, info.agentId ?? "", info.workflowId, seenAt);

    const before = state.tail.dropped;
    const res = await state.tail.read();
    if (res.missing) return;
    this.debug.droppedOversizeLines += state.tail.dropped - before;
    state.size = f.stats.size;
    state.mtimeMs = f.stats.mtimeMs;
    state.ino = f.stats.ino;
    state.seen = true;

    if (info.kind === "journal") {
      const entries = [];
      for (const line of res.lines) {
        const e = parseJournalLine(line);
        if (e) entries.push(e);
        else {
          const cls = classifyJournalLine(line);
          if (cls === "no-agent") this.debug.ignoredJournal();
          else this.debug.skipped(`journal-${cls}`);
        }
      }
      if (entries.length > 0) this.store.ingestJournal(key, info.workflowId, entries, seenAt);
      return;
    }

    if (res.reset) {
      // Truncation or rotation wins over a running backfill: the store reset drops its token.
      if (state.backfill) state.backfill.aborted = true;
      this.store.resetTarget(key, target);
    }
    if (res.headEnd !== undefined && res.headEnd > 0) {
      if (state.backfill) state.backfill.aborted = true;
      const token = this.store.beginUsageBackfill(key, target, seenAt);
      if (token) this.startBackfill(state, f.abs, key, target, res.headEnd, token);
    }
    if (res.lines.length === 0) return;
    const records: TranscriptRecord[] = [];
    const cwd = this.store.getCwd(key);
    for (const line of res.lines) {
      const parsed = parseTranscriptLine(line, { cwd });
      if (!parsed.ok) {
        this.debug.skipped(parsed.errorClass ?? "unknown");
        continue;
      }
      for (const r of parsed.records) records.push(r);
    }
    this.store.ingestTranscript(key, target, records, seenAt);
  }
}
