import type {
  AgentMeta,
  AgentStatus,
  AgentView,
  BatchEvent,
  FinishSource,
  LineKind,
  SessionDetail,
  SessionSummary,
  StatusCounts,
  StreamLine,
  TokenUsage
} from "../../shared/protocol.js";
import type { Config } from "./config.js";
import type { Debug } from "./debug.js";
import { computeStatus } from "./status.js";
import {
  isAgentLaunchAck,
  parseBackgroundAck,
  projectNameFrom,
  summarizeTool,
  isTypedPrompt,
  type AgentMetaFile,
  type HookPayload,
  type JournalEntry,
  type TranscriptRecord,
  type UsageCounts
} from "./transcript-adapter.js";

export type Target = { kind: "master" } | { kind: "agent"; agentId: string; workflowId?: string | undefined };

export interface DrainResult {
  batches: BatchEvent[];
  resnapshot: string[];
  sessionsChanged: boolean;
}

interface AgentState {
  id: string;
  role: "master" | "agent";
  order: number;
  agentType: string;
  description?: string;
  journalLabel?: string;
  model?: string;
  metaModel?: string;
  workflowId?: string;
  metaPhase?: string;
  journalPhase?: string;
  spawnDepth?: number;
  toolUseId?: string;
  lines: StreamLine[];
  seq: number;
  lineCount: number;
  toolCount: number;
  thinkingCount: number;
  truncatedHead: boolean;
  pendingTools: Set<string>;
  currentAction?: string;
  startedAt: number;
  startedFromLine: boolean;
  endedAt?: number;
  endGuessed: boolean;
  resumedAt?: number;
  lastActivityAt?: number;
  lastLineTs?: number;
  knownSince: number;
  finished: boolean;
  awaitingBackground: boolean;
  failed: boolean;
  finishSource?: FinishSource;
  status: AgentStatus;
  kind?: "task";
  parentId?: string;
  command?: string;
  usage: TokenUsage;
  usageIds: Map<string, UsageCounts>;
  backfill?: UsageBackfillToken;
}

/** Marks a pending head backfill. earlyIds: every message id counted since the tail read began. */
export interface UsageBackfillToken {
  earlyIds: Set<string>;
}

interface PendingFinish {
  failed: boolean;
  source: FinishSource;
  at?: number;
  summary?: string;
  interim?: boolean;
}

interface BackgroundStart {
  ownerId: string;
  command?: string;
  description?: string;
  at: number;
}

interface PendingHook {
  payload: HookPayload;
  summary?: string;
  at: number;
}

interface SessionState {
  key: string;
  projectDir: string;
  sessionId: string;
  master: AgentState;
  agents: Map<string, AgentState>;
  nextOrder: number;
  cwd?: string;
  title?: string;
  lastEventAt: number;
  lastPromptAt?: number;
  spawns: Set<string>;
  asyncSpawns: Set<string>;
  toolIndex: Map<string, string>;
  pendingFinish: Map<string, PendingFinish>;
  pendingTaskFinish: Map<string, PendingFinish>;
  bgStarts: Map<string, BackgroundStart>;
  tasks: Set<string>;
  pendingToolFinish: Map<string, PendingFinish>;
  pendingHooks: PendingHook[];
  changed: boolean;
  dirtyAgents: Set<string>;
  removedAgents: Set<string>;
  dirtyLines: Map<string, StreamLine[]>;
}

const PENDING_CAP = 2000;
const MAX_TASKS_PER_SESSION = 200;
const PENDING_HOOK_CAP = 200;
const PENDING_HOOK_TTL_MS = 30_000;
const PENDING_HOOK_TOTAL_CAP = 2000;
const ORPHAN_KEY_CAP = 200;
const HOOK_RESET_GRACE_MS = 3000;
const AGENT_RESUME_GRACE_MS = 2000;
export const USAGE_IDS_PER_AGENT = 64;
const BACKFILL_EARLY_IDS_CAP = 200_000;
const REFINISH: ReadonlySet<FinishSource> = new Set<FinishSource>(["handback", "task-notification", "master-tool-result"]);
const RESUMABLE: ReadonlySet<FinishSource> = new Set<FinishSource>(["handback", "task-notification", "master-tool-result", "hook-subagent-stop", "meta-finished"]);

function taskKey(id: string): string {
  return `task:${id}`;
}

function emptyCounts(): StatusCounts {
  return { queued: 0, running: 0, waiting: 0, done: 0, failed: 0, unknown: 0 };
}

function emptyUsage(): TokenUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function addUsage(into: TokenUsage, u: UsageCounts, sign: 1 | -1 = 1): void {
  into.input = Math.max(0, into.input + sign * u.input);
  into.output = Math.max(0, into.output + sign * u.output);
  into.cacheRead = Math.max(0, into.cacheRead + sign * u.cacheRead);
  into.cacheWrite = Math.max(0, into.cacheWrite + sign * u.cacheWrite);
}

function hasUsage(u: TokenUsage): boolean {
  return u.input > 0 || u.output > 0 || u.cacheRead > 0 || u.cacheWrite > 0;
}

function capMap<V>(map: Map<string, V>): void {
  while (map.size > PENDING_CAP) {
    const first = map.keys().next();
    if (first.done) break;
    map.delete(first.value);
  }
}

function detach(text: string): string {
  return Buffer.from(text, "utf8").toString("utf8");
}

function sanitize(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

export class Store {
  private readonly sessions = new Map<string, SessionState>();
  private readonly removedKeys: string[] = [];
  private readonly resnapshotKeys = new Set<string>();
  private sessionsDirty = false;
  private lastEvent: number | undefined;

  constructor(
    private readonly config: Config,
    private readonly debug?: Debug,
    private readonly clock: () => number = Date.now
  ) {}

  get lastEventAt(): number | undefined {
    return this.lastEvent;
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  hasSession(key: string): boolean {
    return this.sessions.has(key);
  }

  getCwd(key: string): string | undefined {
    return this.sessions.get(key)?.cwd;
  }

  sessionKeys(): string[] {
    return [...this.sessions.keys()];
  }

  ensureSession(projectDir: string, sessionId: string, seenAt: number = this.clock()): string {
    const key = `${projectDir}/${sessionId}`;
    if (this.sessions.has(key)) return key;
    const master = this.newAgent("master", "master", 0, seenAt);
    master.agentType = "master";
    const s: SessionState = {
      key,
      projectDir,
      sessionId,
      master,
      agents: new Map(),
      nextOrder: 1,
      lastEventAt: seenAt,
      spawns: new Set(),
      asyncSpawns: new Set(),
      toolIndex: new Map(),
      pendingFinish: new Map(),
      pendingTaskFinish: new Map(),
      bgStarts: new Map(),
      tasks: new Set(),
      pendingToolFinish: new Map(),
      pendingHooks: [],
      changed: true,
      dirtyAgents: new Set(["master"]),
      removedAgents: new Set(),
      dirtyLines: new Map()
    };
    this.sessions.set(key, s);
    this.sessionsDirty = true;
    this.flushPendingHooks(s);
    return key;
  }

  removeSession(key: string): void {
    if (!this.sessions.delete(key)) return;
    this.removedKeys.push(key);
    this.resnapshotKeys.delete(key);
    this.sessionsDirty = true;
  }

  ensureAgent(key: string, agentId: string, workflowId?: string, seenAt: number = this.clock()): void {
    const s = this.sessions.get(key);
    if (!s) return;
    this.agentFor(s, agentId, workflowId, seenAt);
  }

  removeAgent(key: string, agentId: string): void {
    const s = this.sessions.get(key);
    if (!s || !s.agents.delete(agentId)) return;
    s.tasks.delete(agentId);
    s.dirtyAgents.delete(agentId);
    s.dirtyLines.delete(agentId);
    s.removedAgents.add(agentId);
    s.changed = true;
    this.sessionsDirty = true;
  }

  resetTarget(key: string, target: Target): void {
    const s = this.sessions.get(key);
    if (!s) return;
    const a = target.kind === "master" ? s.master : s.agents.get(target.agentId);
    if (!a) return;
    a.lines = [];
    a.lineCount = 0;
    a.toolCount = 0;
    a.thinkingCount = 0;
    a.truncatedHead = false;
    a.pendingTools.clear();
    a.usage = emptyUsage();
    a.usageIds.clear();
    delete a.backfill;
    delete a.currentAction;
    s.dirtyLines.delete(a.id);
    this.resnapshotKeys.add(key);
    this.touch(s, a);
  }

  /**
   * Call before the tail of a large file is ingested. From now on every counted message id is
   * remembered so that the head backfill can skip ids the tail already accounts for.
   */
  beginUsageBackfill(key: string, target: Target, seenAt: number = this.clock()): UsageBackfillToken | undefined {
    const s = this.sessions.get(key);
    if (!s) return undefined;
    const a = target.kind === "master" ? s.master : this.agentFor(s, target.agentId, target.workflowId, seenAt);
    if (a.kind === "task") return undefined;
    const token: UsageBackfillToken = { earlyIds: new Set() };
    a.backfill = token;
    return token;
  }

  /**
   * Adds the usage of the skipped file head. Ids in `recent` (the head's last ids) that the tail
   * already counted are taken out again: the later (tail) occurrence supersedes the head one.
   * Returns false when the token is stale (reset, agent removed, newer backfill).
   */
  applyUsageBackfill(
    key: string,
    target: Target,
    token: UsageBackfillToken,
    head: { total: TokenUsage; recent: Map<string, UsageCounts> }
  ): boolean {
    const s = this.sessions.get(key);
    if (!s) return false;
    const a = target.kind === "master" ? s.master : s.agents.get(target.agentId);
    if (!a || a.backfill !== token) return false;
    delete a.backfill;
    const sum: TokenUsage = { ...head.total };
    for (const [id, u] of head.recent) if (token.earlyIds.has(id)) addUsage(sum, u, -1);
    token.earlyIds.clear();
    if (!hasUsage(sum)) return true;
    a.usage.input += sum.input;
    a.usage.output += sum.output;
    a.usage.cacheRead += sum.cacheRead;
    a.usage.cacheWrite += sum.cacheWrite;
    // Not touch(): old usage arriving late is no activity and must not change status or recency.
    s.changed = true;
    s.dirtyAgents.add(a.id);
    this.sessionsDirty = true;
    return true;
  }

  cancelUsageBackfill(key: string, target: Target, token: UsageBackfillToken): void {
    const s = this.sessions.get(key);
    const a = s && (target.kind === "master" ? s.master : s.agents.get(target.agentId));
    if (a && a.backfill === token) delete a.backfill;
  }

  ingestTranscript(key: string, target: Target, records: TranscriptRecord[], seenAt: number): void {
    const s = this.sessions.get(key);
    if (!s) return;
    const now = this.clock();
    const a =
      target.kind === "master" ? s.master : this.agentFor(s, target.agentId, target.workflowId, seenAt);
    let ts = seenAt;
    a.lastActivityAt = Math.max(a.lastActivityAt ?? 0, seenAt);

    if (
      a.role === "master" &&
      a.finished &&
      (a.finishSource === "hook-stop" || a.finishSource === "hook-session-end") &&
      a.endedAt !== undefined &&
      seenAt > a.endedAt + HOOK_RESET_GRACE_MS &&
      records.some((r) => r.type === "text" || r.type === "tool_use")
    ) {
      this.resetFinish(a);
    }

    for (const rec of records) {
      if (
        a.role === "agent" &&
        a.finished &&
        a.finishSource !== undefined &&
        RESUMABLE.has(a.finishSource) &&
        a.endedAt !== undefined &&
        ts > a.endedAt + AGENT_RESUME_GRACE_MS &&
        (rec.type === "text" || rec.type === "tool_use" || rec.type === "user_prompt" || rec.type === "wake")
      ) {
        this.resetFinish(a);
        a.resumedAt = ts;
        this.debug?.resumed();
        this.touch(s, a);
      }
      switch (rec.type) {
        case "line_meta": {
          if (rec.ts !== undefined) {
            ts = rec.ts;
            if (!a.startedFromLine) {
              a.startedAt = rec.ts;
              a.startedFromLine = true;
            }
            a.lastActivityAt = Math.max(a.lastActivityAt ?? 0, Math.min(rec.ts, now));
            a.lastLineTs = Math.max(a.lastLineTs ?? 0, Math.min(rec.ts, now));
          }
          if (rec.cwd && (s.cwd === undefined || a.role === "master")) s.cwd = rec.cwd;
          if (rec.model && a.metaModel === undefined) a.model = rec.model;
          break;
        }
        case "text":
          this.pushLine(s, a, "text", rec.text, ts);
          break;
        case "thinking":
          a.thinkingCount += rec.count;
          break;
        case "usage":
          this.countUsage(a, rec.usage, rec.messageId);
          break;
        case "tool_use": {
          a.toolCount += 1;
          if (rec.toolUseId) a.pendingTools.add(rec.toolUseId);
          a.currentAction = rec.summary;
          this.pushLine(s, a, "tool", rec.summary, ts, rec.name);
          if ((rec.name === "Agent" || rec.name === "Task") && rec.toolUseId) {
            s.spawns.add(rec.toolUseId);
            if (rec.asyncSpawn) s.asyncSpawns.add(rec.toolUseId);
          }
          if (rec.background && rec.toolUseId) {
            const start: BackgroundStart = { ownerId: a.id, at: ts };
            if (rec.command) start.command = rec.command;
            if (rec.description) start.description = rec.description;
            s.bgStarts.set(rec.toolUseId, start);
            capMap(s.bgStarts);
          }
          break;
        }
        case "tool_result": {
          a.pendingTools.delete(rec.toolUseId);
          if (rec.text.length > 0) this.pushLine(s, a, rec.isError ? "error" : "result", rec.text, ts);
          this.handleBackgroundAck(s, rec.toolUseId, rec.isError, rec.text);
          this.handleToolResult(s, rec.toolUseId, rec.isError, rec.text, ts);
          break;
        }
        case "task_notification": {
          if (rec.interim) {
            const waiting = s.agents.get(rec.taskId);
            if (waiting && waiting.role === "agent") {
              waiting.awaitingBackground = true;
              if (waiting.finished) this.resetFinish(waiting);
              this.touch(s, waiting);
            } else if (!waiting) {
              s.pendingFinish.set(rec.taskId, { failed: false, source: "task-notification", at: ts, interim: true });
              capMap(s.pendingFinish);
            }
            break;
          }
          const task = s.agents.get(taskKey(rec.taskId));
          if (task) {
            this.finishTask(s, task, rec.failed, rec.summary, ts);
            break;
          }
          this.pushLine(s, a, "system", `Background agent ${rec.taskId} ${rec.status}`, ts);
          this.finishById(s, rec.taskId, rec.failed, "task-notification", ts);
          if (!s.agents.has(rec.taskId)) {
            const pf: PendingFinish = { failed: rec.failed, source: "task-notification", at: ts };
            if (rec.summary) pf.summary = rec.summary;
            s.pendingTaskFinish.set(rec.taskId, pf);
            capMap(s.pendingTaskFinish);
          }
          break;
        }
        case "handback":
          if (a.role === "agent") this.finish(s, a, "handback", false, ts);
          break;
        case "user_prompt": {
          this.pushLine(s, a, "user", rec.text, ts);
          if (a.role === "master") {
            if (isTypedPrompt(rec.text)) {
              s.lastPromptAt = Math.max(s.lastPromptAt ?? 0, Math.min(ts, now));
              s.changed = true;
              this.sessionsDirty = true;
            }
            if (s.title === undefined) {
              const t = rec.text.replace(/\s+/g, " ").trim();
              if (t.length > 0) s.title = t.slice(0, 80);
            }
            this.resetFinish(a);
          }
          break;
        }
      }
    }
    if (a.finished && a.endGuessed && a.lastLineTs !== undefined) {
      a.endedAt = Math.min(Math.max(a.lastLineTs, a.startedAt), now);
      a.endGuessed = false;
    }
    this.touch(s, a);
  }

  ingestMeta(key: string, agentId: string, workflowId: string | undefined, meta: AgentMetaFile, seenAt: number): void {
    const s = this.sessions.get(key);
    if (!s) return;
    const a = this.agentFor(s, agentId, workflowId, seenAt);
    if (meta.agentType) a.agentType = meta.agentType;
    if (meta.description) a.description = meta.description;
    if (meta.model) {
      a.metaModel = meta.model;
      a.model = meta.model;
    }
    if (meta.spawnDepth !== undefined) a.spawnDepth = meta.spawnDepth;
    if (meta.workflowPhase) a.metaPhase = meta.workflowPhase;
    if (meta.toolUseId) {
      a.toolUseId = meta.toolUseId;
      s.toolIndex.set(meta.toolUseId, a.id);
      const pf = s.pendingToolFinish.get(meta.toolUseId);
      if (pf) {
        s.pendingToolFinish.delete(meta.toolUseId);
        this.finish(s, a, pf.source, pf.failed, pf.at);
      }
    }
    if (meta.finished && !a.awaitingBackground) this.finish(s, a, "meta-finished", false);
    this.touch(s, a);
  }

  ingestJournal(key: string, workflowId: string | undefined, entries: JournalEntry[], seenAt: number): void {
    const s = this.sessions.get(key);
    if (!s) return;
    for (const e of entries) {
      const a = this.agentFor(s, e.agentId, workflowId, seenAt);
      if (e.label) a.journalLabel = e.label;
      if (e.phase) a.journalPhase = e.phase;
      if (e.finished) this.finish(s, a, "journal-result", e.failed);
      this.touch(s, a);
    }
  }

  applyHook(payload: HookPayload): void {
    const now = this.clock();
    if (!this.applyHookNow(payload, now)) {
      const key = this.resolveKey(payload);
      const target = key ? this.sessions.get(key) : undefined;
      if (target) this.queueHook(target, payload, now);
      else this.queueOrphanHook(payload, now);
      this.enforcePendingLimits(now);
    }
  }

  tick(now: number = this.clock()): number {
    let changed = 0;
    for (const s of this.sessions.values()) {
      if (this.refresh(s, s.master, now)) changed += 1;
      for (const a of s.agents.values()) if (this.refresh(s, a, now)) changed += 1;
    }
    return changed;
  }

  listSessions(): SessionSummary[] {
    const now = this.clock();
    const list = [...this.sessions.values()].map((s) => this.summaryOf(s, now));
    list.sort((x, y) => {
      if (x.active !== y.active) return x.active ? -1 : 1;
      return (y.lastActivityAt ?? 0) - (x.lastActivityAt ?? 0);
    });
    return list;
  }

  getSummary(key: string): SessionSummary | undefined {
    const s = this.sessions.get(key);
    return s ? this.summaryOf(s, this.clock()) : undefined;
  }

  getDetail(key: string): SessionDetail | null {
    const s = this.sessions.get(key);
    if (!s) return null;
    const agents = [...s.agents.values()].sort((a, b) => a.order - b.order).map((a) => this.viewOf(s, a));
    return { summary: this.summaryOf(s, this.clock()), master: this.viewOf(s, s.master), agents };
  }

  pickDefaultSession(): string | null {
    const first = this.listSessions()[0];
    return first ? first.key : null;
  }

  agentCounts(): StatusCounts {
    const c = emptyCounts();
    for (const s of this.sessions.values()) for (const a of s.agents.values()) if (a.kind !== "task") c[a.status] += 1;
    return c;
  }

  taskCounts(): StatusCounts {
    const c = emptyCounts();
    for (const s of this.sessions.values()) for (const id of s.tasks) {
      const t = s.agents.get(id);
      if (t) c[t.status] += 1;
    }
    return c;
  }

  drain(): DrainResult {
    const batches: BatchEvent[] = [];
    const now = this.clock();
    for (const s of this.sessions.values()) {
      if (!s.changed) continue;
      const agents: AgentMeta[] = [];
      for (const id of s.dirtyAgents) {
        const a = id === "master" ? s.master : s.agents.get(id);
        if (a) agents.push(this.metaOf(s, a));
      }
      const lines = [...s.dirtyLines.entries()].map(([agentId, l]) => ({ agentId, lines: l }));
      batches.push({
        sessionKey: s.key,
        summary: this.summaryOf(s, now),
        agents,
        lines,
        removedAgentIds: [...s.removedAgents]
      });
      s.changed = false;
      s.removedAgents = new Set();
      s.dirtyAgents = new Set();
      s.dirtyLines = new Map();
    }
    for (const key of this.removedKeys.splice(0)) {
      batches.push({ sessionKey: key, agents: [], lines: [], removedAgentIds: [], sessionRemoved: true });
    }
    const resnapshot = [...this.resnapshotKeys];
    this.resnapshotKeys.clear();
    const sessionsChanged = this.sessionsDirty;
    this.sessionsDirty = false;
    return { batches, resnapshot, sessionsChanged };
  }

  private newAgent(id: string, role: "master" | "agent", order: number, at: number): AgentState {
    return {
      id,
      role,
      order,
      agentType: "",
      lines: [],
      seq: 0,
      lineCount: 0,
      toolCount: 0,
      thinkingCount: 0,
      truncatedHead: false,
      pendingTools: new Set(),
      startedAt: at,
      startedFromLine: false,
      knownSince: at,
      finished: false,
      endGuessed: false,
      awaitingBackground: false,
      failed: false,
      status: "queued",
      usage: emptyUsage(),
      usageIds: new Map()
    };
  }

  private countUsage(a: AgentState, u: UsageCounts, messageId: string | undefined): void {
    if (a.kind === "task") return;
    if (messageId === undefined) {
      addUsage(a.usage, u);
      return;
    }
    if (a.backfill && a.backfill.earlyIds.size < BACKFILL_EARLY_IDS_CAP) a.backfill.earlyIds.add(messageId);
    const seen = a.usageIds.get(messageId);
    if (seen) {
      addUsage(a.usage, seen, -1);
      a.usageIds.delete(messageId);
    }
    addUsage(a.usage, u);
    a.usageIds.set(messageId, { ...u });
    while (a.usageIds.size > USAGE_IDS_PER_AGENT) {
      const first = a.usageIds.keys().next();
      if (first.done) break;
      a.usageIds.delete(first.value);
    }
  }

  private agentFor(s: SessionState, id: string, workflowId: string | undefined, seenAt: number): AgentState {
    const existing = s.agents.get(id);
    if (existing) {
      if (workflowId && !existing.workflowId) existing.workflowId = workflowId;
      return existing;
    }
    const a = this.newAgent(id, "agent", s.nextOrder++, seenAt);
    if (workflowId) a.workflowId = workflowId;
    s.agents.set(id, a);
    if (s.removedAgents.delete(id)) this.resnapshotKeys.add(s.key);
    const pf = s.pendingFinish.get(id);
    if (pf) {
      s.pendingFinish.delete(id);
      if (pf.interim) a.awaitingBackground = true;
      else this.finish(s, a, pf.source, pf.failed, pf.at);
    }
    this.touch(s, a);
    this.flushPendingHooks(s);
    return a;
  }

  private truncate(text: string, kind: LineKind): string {
    const t = sanitize(text);
    const max = kind === "text" || kind === "user" ? Math.max(this.config.maxTextChars, this.config.maxLineChars) : this.config.maxLineChars;
    return t.length > max ? t.slice(0, max - 1) + "…" : t;
  }

  private pushLine(s: SessionState, a: AgentState, kind: LineKind, text: string, ts: number, tool?: string): void {
    const line: StreamLine = { seq: ++a.seq, ts, kind, text: this.truncate(text, kind) };
    if (tool) line.tool = tool;
    const max = a.role === "master" ? this.config.maxLinesMaster : this.config.maxLinesAgent;
    a.lines.push(line);
    if (a.lines.length > max) {
      a.lines.shift();
      a.truncatedHead = true;
    }
    a.lineCount += 1;
    let dirty = s.dirtyLines.get(a.id);
    if (!dirty) {
      dirty = [];
      s.dirtyLines.set(a.id, dirty);
    }
    dirty.push(line);
    if (dirty.length > max) dirty.splice(0, dirty.length - max);
  }

  private handleBackgroundAck(s: SessionState, toolUseId: string, isError: boolean, text: string): void {
    const start = s.bgStarts.get(toolUseId);
    if (!start) return;
    s.bgStarts.delete(toolUseId);
    if (isError) return;
    const taskId = parseBackgroundAck(text);
    if (!taskId) return;
    const key = taskKey(taskId);
    if (s.agents.has(key)) return;
    const t = this.newAgent(key, "agent", s.nextOrder++, start.at);
    t.kind = "task";
    t.agentType = "task";
    t.parentId = start.ownerId;
    if (start.command) t.command = start.command;
    if (start.description) t.description = start.description;
    t.startedFromLine = true;
    s.agents.set(key, t);
    s.tasks.add(key);
    this.touch(s, t);
    const pf = s.pendingTaskFinish.get(taskId);
    if (pf) {
      s.pendingTaskFinish.delete(taskId);
      this.finishTask(s, t, pf.failed, pf.summary, pf.at);
    }
    this.evictTasks(s, key);
  }

  private finishTask(s: SessionState, t: AgentState, failed: boolean, summary: string | undefined, at?: number): void {
    if (t.finished) return;
    this.finish(s, t, "task-notification", failed, at);
    if (summary) this.pushLine(s, t, "system", summary, t.endedAt ?? this.clock());
  }

  private evictTasks(s: SessionState, keep: string): void {
    while (s.tasks.size > MAX_TASKS_PER_SESSION) {
      let victim: string | undefined;
      for (const id of s.tasks) {
        if (id !== keep && s.agents.get(id)?.finished) {
          victim = id;
          break;
        }
      }
      if (victim === undefined) {
        for (const id of s.tasks) {
          if (id !== keep) {
            victim = id;
            break;
          }
        }
      }
      if (victim === undefined) break;
      this.removeAgent(s.key, victim);
    }
  }

  private handleToolResult(s: SessionState, toolUseId: string, isError: boolean, text: string, at?: number): void {
    if (isAgentLaunchAck(text, s.asyncSpawns.has(toolUseId))) return;
    const agentId = s.toolIndex.get(toolUseId);
    if (agentId) {
      const a = s.agents.get(agentId);
      if (a) this.finish(s, a, "master-tool-result", isError, at);
    } else if (s.spawns.has(toolUseId)) {
      s.pendingToolFinish.set(toolUseId, at === undefined ? { failed: isError, source: "master-tool-result" } : { failed: isError, source: "master-tool-result", at });
      capMap(s.pendingToolFinish);
    }
  }

  private resetFinish(a: AgentState): void {
    a.finished = false;
    a.endGuessed = false;
    a.failed = false;
    delete a.finishSource;
    delete a.endedAt;
  }

  private finish(s: SessionState, a: AgentState, source: FinishSource, failed: boolean, at?: number): void {
    if (at !== undefined && a.resumedAt !== undefined && at < a.resumedAt && REFINISH.has(source)) return;
    if (source !== "meta-finished") a.awaitingBackground = false;
    if (a.finished) {
      if (!this.ranAfterFinish(a, source, at)) return;
      this.resetFinish(a);
      a.resumedAt = a.lastLineTs ?? at;
      this.debug?.resumed();
    }
    a.finished = true;
    a.failed = failed;
    a.finishSource = source;
    const now = this.clock();
    const fromHook = source.startsWith("hook-");
    const endedAt = at ?? (fromHook ? now : a.lastLineTs ?? now);
    a.endGuessed = at === undefined && !fromHook && a.lastLineTs === undefined;
    a.endedAt = Math.min(a.startedFromLine ? Math.max(endedAt, a.startedAt) : endedAt, now);
    delete a.currentAction;
    a.pendingTools.clear();
    this.debug?.finish(source);
    this.touch(s, a);
  }

  private ranAfterFinish(a: AgentState, source: FinishSource, at: number | undefined): boolean {
    if (a.role !== "agent" || a.kind === "task" || at === undefined || a.endedAt === undefined) return false;
    if (a.finishSource === undefined || !RESUMABLE.has(a.finishSource) || !REFINISH.has(source)) return false;
    const after = a.endedAt + AGENT_RESUME_GRACE_MS;
    return at > after && a.lastLineTs !== undefined && a.lastLineTs > after;
  }

  private finishById(s: SessionState, id: string, failed: boolean, source: FinishSource, at?: number): void {
    const a = s.agents.get(id);
    if (a) {
      this.finish(s, a, source, failed, at);
    } else {
      s.pendingFinish.set(id, at === undefined ? { failed, source } : { failed, source, at });
      capMap(s.pendingFinish);
    }
  }

  private touch(s: SessionState, a: AgentState): void {
    const now = this.clock();
    s.lastEventAt = now;
    this.lastEvent = now;
    s.changed = true;
    s.dirtyAgents.add(a.id);
    this.sessionsDirty = true;
    this.refresh(s, a, now, false);
  }

  private refresh(s: SessionState, a: AgentState, now: number, markDirty = true): boolean {
    const status: AgentStatus =
      a.kind === "task"
        ? this.taskStatus(s, a, now)
        : computeStatus(
      {
        finished: a.finished,
        failed: a.failed,
        hasLines: a.lastActivityAt !== undefined,
        lastActivityAt: a.lastActivityAt,
        pendingTools: a.pendingTools.size,
        now,
        knownSince: a.knownSince
      },
      this.config
    );
    if (status === a.status) return false;
    a.status = status;
    if (markDirty) {
      s.changed = true;
      s.dirtyAgents.add(a.id);
      this.sessionsDirty = true;
    }
    return true;
  }

  private taskStatus(s: SessionState, t: AgentState, now: number): AgentStatus {
    if (t.finished) return t.failed ? "failed" : "done";
    if (s.master.finished && s.master.finishSource === "hook-session-end") return "unknown";
    const owner = t.parentId && t.parentId !== "master" ? s.agents.get(t.parentId) : undefined;
    const last = Math.max(s.master.lastActivityAt ?? 0, owner?.lastActivityAt ?? 0, t.startedAt);
    return now - last >= this.config.unknownMs ? "unknown" : "running";
  }

  private resolveKey(p: HookPayload): string | undefined {
    if (p.sessionKey) return p.sessionKey;
    for (const s of this.sessions.values()) if (s.sessionId === p.sessionId) return s.key;
    return undefined;
  }

  private slimHook(p: HookPayload, cwd: string | undefined, now: number): PendingHook {
    const slim: HookPayload = { event: detach(p.event), sessionId: detach(p.sessionId) };
    if (p.projectDir) slim.projectDir = detach(p.projectDir);
    if (p.sessionKey) slim.sessionKey = detach(p.sessionKey);
    if (p.agentId) slim.agentId = detach(p.agentId);
    if (p.agentType) slim.agentType = detach(p.agentType);
    if (p.toolName) slim.toolName = detach(p.toolName);
    if (p.toolUseId) slim.toolUseId = detach(p.toolUseId);
    if (p.cwd) slim.cwd = detach(p.cwd);
    const entry: PendingHook = { payload: slim, at: now };
    if (p.toolName) entry.summary = detach(summarizeTool(p.toolName, p.toolInput, cwd ?? p.cwd));
    return entry;
  }

  private queueHook(s: SessionState, payload: HookPayload, now: number): void {
    s.pendingHooks.push(this.slimHook(payload, s.cwd, now));
    if (s.pendingHooks.length > PENDING_HOOK_CAP) {
      const drop = s.pendingHooks.length - PENDING_HOOK_CAP;
      s.pendingHooks.splice(0, drop);
      this.debug?.hookReject("queue-full");
    }
  }

  private orphanHooks = new Map<string, PendingHook[]>();

  private queueOrphanHook(p: HookPayload, now: number): void {
    const key = p.sessionKey ?? `?/${p.sessionId}`;
    let list = this.orphanHooks.get(key);
    if (!list) {
      list = [];
      this.orphanHooks.set(key, list);
      while (this.orphanHooks.size > ORPHAN_KEY_CAP) {
        const first = this.orphanHooks.keys().next();
        if (first.done) break;
        const dropped = this.orphanHooks.get(first.value)?.length ?? 0;
        for (let i = 0; i < dropped; i += 1) this.debug?.hookReject("queue-full");
        this.orphanHooks.delete(first.value);
      }
    }
    list.push(this.slimHook(p, undefined, now));
    if (list.length > PENDING_HOOK_CAP) {
      list.splice(0, list.length - PENDING_HOOK_CAP);
      this.debug?.hookReject("queue-full");
    }
  }

  pendingHookCount(): number {
    let n = 0;
    for (const list of this.orphanHooks.values()) n += list.length;
    for (const s of this.sessions.values()) n += s.pendingHooks.length;
    return n;
  }

  pendingHookSnapshot(): PendingHook[] {
    const all: PendingHook[] = [];
    for (const list of this.orphanHooks.values()) all.push(...list);
    for (const s of this.sessions.values()) all.push(...s.pendingHooks);
    return all;
  }

  private enforcePendingLimits(now: number): void {
    for (const [key, list] of this.orphanHooks) {
      const kept = list.filter((e) => now - e.at <= PENDING_HOOK_TTL_MS);
      if (kept.length === list.length) continue;
      if (kept.length === 0) this.orphanHooks.delete(key);
      else this.orphanHooks.set(key, kept);
    }
    for (const s of this.sessions.values()) {
      if (s.pendingHooks.length === 0) continue;
      if (s.pendingHooks.some((e) => now - e.at > PENDING_HOOK_TTL_MS)) {
        s.pendingHooks = s.pendingHooks.filter((e) => now - e.at <= PENDING_HOOK_TTL_MS);
      }
    }
    let total = this.pendingHookCount();
    while (total > PENDING_HOOK_TOTAL_CAP) {
      let oldest: PendingHook[] | undefined;
      let oldestAt = Infinity;
      for (const list of this.orphanHooks.values()) {
        if (list.length > 0 && list[0]!.at < oldestAt) {
          oldestAt = list[0]!.at;
          oldest = list;
        }
      }
      for (const s of this.sessions.values()) {
        if (s.pendingHooks.length > 0 && s.pendingHooks[0]!.at < oldestAt) {
          oldestAt = s.pendingHooks[0]!.at;
          oldest = s.pendingHooks;
        }
      }
      if (!oldest) break;
      oldest.shift();
      this.debug?.hookReject("queue-full");
      total -= 1;
    }
    for (const [key, list] of this.orphanHooks) if (list.length === 0) this.orphanHooks.delete(key);
  }

  private flushPendingHooks(s: SessionState): void {
    const now = this.clock();
    const orphan = [
      ...(this.orphanHooks.get(s.key) ?? []),
      ...(this.orphanHooks.get(`?/${s.sessionId}`) ?? [])
    ];
    this.orphanHooks.delete(s.key);
    this.orphanHooks.delete(`?/${s.sessionId}`);
    if (orphan.length > 0) s.pendingHooks.unshift(...orphan);
    if (s.pendingHooks.length === 0) return;
    const queue = s.pendingHooks;
    s.pendingHooks = [];
    for (const entry of queue) {
      if (now - entry.at > PENDING_HOOK_TTL_MS) continue;
      if (!this.applyHookNow(entry.payload, entry.at, entry.summary)) s.pendingHooks.push(entry);
    }
  }

  private applyHookNow(p: HookPayload, now: number, summary?: string): boolean {
    const key = this.resolveKey(p);
    const s = key ? this.sessions.get(key) : undefined;
    if (!s) return false;
    s.lastEventAt = now;
    this.lastEvent = Math.max(this.lastEvent ?? 0, now);
    switch (p.event) {
      case "SubagentStart": {
        if (!p.agentId) return true;
        if (!p.agentType) {
          this.debug?.helperIgnored();
          return true;
        }
        const a = this.agentFor(s, p.agentId, undefined, now);
        if (a.agentType === "") a.agentType = p.agentType;
        a.lastActivityAt = Math.max(a.lastActivityAt ?? 0, now);
        this.touch(s, a);
        return true;
      }
      case "SubagentStop": {
        if (!p.agentId) return true;
        const a = s.agents.get(p.agentId);
        if (a) {
          this.finish(s, a, "hook-subagent-stop", false);
        } else {
          this.debug?.helperIgnored();
          s.pendingFinish.set(p.agentId, { failed: false, source: "hook-subagent-stop" });
          capMap(s.pendingFinish);
        }
        return true;
      }
      case "PreToolUse":
      case "PostToolUse": {
        const a = p.agentId ? s.agents.get(p.agentId) : s.master;
        if (!a) return false;
        if (a.finished) {
          if (a.role !== "master") return true;
          this.resetFinish(a);
        }
        a.lastActivityAt = Math.max(a.lastActivityAt ?? 0, now);
        if (p.event === "PreToolUse") {
          if (p.toolUseId) a.pendingTools.add(p.toolUseId);
          if (p.toolName) a.currentAction = summary ?? summarizeTool(p.toolName, p.toolInput, s.cwd ?? p.cwd);
        } else if (p.toolUseId) {
          a.pendingTools.delete(p.toolUseId);
        }
        this.touch(s, a);
        return true;
      }
      case "Stop":
        s.master.lastActivityAt = Math.max(s.master.lastActivityAt ?? 0, now);
        this.finish(s, s.master, "hook-stop", false);
        return true;
      case "SessionEnd":
        s.master.lastActivityAt = Math.max(s.master.lastActivityAt ?? 0, now);
        this.finish(s, s.master, "hook-session-end", false);
        return true;
      default:
        return true;
    }
  }

  private titleOf(a: AgentState): string {
    if (a.role === "master") return "Master";
    if (a.kind === "task") return a.description || a.command || `task-${a.id.slice(5, 12)}`;
    return a.description || a.journalLabel || a.agentType || `agent-${a.id.slice(0, 7)}`;
  }

  private metaOf(s: SessionState, a: AgentState): AgentMeta {
    const m: AgentMeta = {
      id: a.id,
      sessionKey: s.key,
      role: a.role,
      kind: a.kind ?? "agent",
      order: a.order,
      title: this.titleOf(a),
      agentType: a.agentType || "agent",
      status: a.status,
      failed: a.failed,
      toolCount: a.toolCount,
      lineCount: a.lineCount,
      truncatedHead: a.truncatedHead
    };
    if (a.description) m.description = a.description;
    if (a.parentId) m.parentId = a.parentId;
    if (a.command) m.command = a.command;
    if (a.model) m.model = a.model;
    if (a.workflowId) m.workflowId = a.workflowId;
    const phase = a.metaPhase ?? a.journalPhase;
    if (phase) m.workflowPhase = phase;
    if (a.spawnDepth !== undefined) m.spawnDepth = a.spawnDepth;
    if (a.finishSource) m.finishSource = a.finishSource;
    m.startedAt = a.startedAt;
    if (a.endedAt !== undefined) m.endedAt = a.endedAt;
    if (a.lastActivityAt !== undefined) m.lastActivityAt = a.lastActivityAt;
    if (a.currentAction) m.currentAction = a.currentAction;
    if (a.kind !== "task" && hasUsage(a.usage)) m.usage = { ...a.usage };
    return m;
  }

  private viewOf(s: SessionState, a: AgentState): AgentView {
    return { ...this.metaOf(s, a), lines: a.lines.slice() };
  }

  private summaryOf(s: SessionState, now: number): SessionSummary {
    const counts = emptyCounts();
    let last = s.master.lastActivityAt;
    let started: number | undefined = s.master.lastActivityAt === undefined ? undefined : s.master.startedAt;
    let anyLive = s.master.status === "running" || s.master.status === "waiting";
    let agentCount = 0;
    const usage = { ...s.master.usage };
    for (const a of s.agents.values()) {
      if (a.kind === "task") continue;
      agentCount += 1;
      addUsage(usage, a.usage);
      counts[a.status] += 1;
      if (a.status === "running" || a.status === "waiting") anyLive = true;
      if (a.lastActivityAt !== undefined && (last === undefined || a.lastActivityAt > last)) last = a.lastActivityAt;
      if (a.lastActivityAt !== undefined && (started === undefined || a.startedAt < started)) started = a.startedAt;
    }
    const sum: SessionSummary = {
      key: s.key,
      projectKey: s.projectDir,
      projectName: projectNameFrom(s.cwd, s.projectDir),
      sessionId: s.sessionId,
      active: anyLive || (last !== undefined && now - last < this.config.unknownMs),
      masterStatus: s.master.status,
      agentCount,
      counts
    };
    if (s.cwd) sum.projectPath = s.cwd;
    if (s.title) sum.title = s.title;
    if (started !== undefined) sum.startedAt = started;
    if (last !== undefined) sum.lastActivityAt = last;
    if (s.lastPromptAt !== undefined) sum.lastPromptAt = s.lastPromptAt;
    if (hasUsage(usage)) sum.usage = usage;
    return sum;
  }
}
