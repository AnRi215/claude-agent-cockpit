export type AgentStatus = "queued" | "running" | "waiting" | "done" | "failed" | "unknown";

export type AgentRole = "master" | "agent";

export type AgentKind = "agent" | "task";

export type LineKind = "text" | "tool" | "result" | "error" | "user" | "system";

export interface StreamLine {
  seq: number;
  ts: number;
  kind: LineKind;
  tool?: string;
  text: string;
}

export type FinishSource =
  | "hook-subagent-stop"
  | "meta-finished"
  | "journal-result"
  | "master-tool-result"
  | "task-notification"
  | "handback"
  | "hook-stop"
  | "hook-session-end";

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface AgentMeta {
  id: string;
  sessionKey: string;
  role: AgentRole;
  kind?: AgentKind;
  parentId?: string;
  command?: string;
  order: number;
  title: string;
  agentType: string;
  description?: string;
  model?: string;
  workflowId?: string;
  workflowPhase?: string;
  spawnDepth?: number;
  status: AgentStatus;
  failed: boolean;
  finishSource?: FinishSource;
  startedAt?: number;
  endedAt?: number;
  lastActivityAt?: number;
  currentAction?: string;
  toolCount: number;
  lineCount: number;
  truncatedHead: boolean;
  usage?: TokenUsage;
}

export interface AgentView extends AgentMeta {
  lines: StreamLine[];
}

export interface StatusCounts {
  queued: number;
  running: number;
  waiting: number;
  done: number;
  failed: number;
  unknown: number;
}

export interface SessionSummary {
  key: string;
  projectKey: string;
  projectName: string;
  projectPath?: string;
  sessionId: string;
  title?: string;
  startedAt?: number;
  lastActivityAt?: number;
  lastPromptAt?: number;
  active: boolean;
  masterStatus: AgentStatus;
  agentCount: number;
  counts: StatusCounts;
  usage?: TokenUsage;
}

export interface SessionDetail {
  summary: SessionSummary;
  master: AgentView;
  agents: AgentView[];
}

export type SourceErrorCode = "missing" | "unreadable" | "empty";

export interface SourceState {
  ok: boolean;
  code?: SourceErrorCode;
  path: string;
}

export interface QuotaWindow {
  usedPct: number;
  resetsAt: number;
}

export interface QuotaEvent {
  fiveHour?: QuotaWindow;
  sevenDay?: QuotaWindow;
  receivedAt: number;
}

export interface HelloEvent {
  serverTime: number;
  version: string;
  maxLinesPerAgent: number;
  thresholds: { runningMs: number; waitingMs: number; unknownMs: number };
  quota?: QuotaEvent | null;
}

export interface SessionsEvent {
  source: SourceState;
  sessions: SessionSummary[];
  lastEventAt?: number;
}

export interface SnapshotEvent {
  sessionKey: string | null;
  detail: SessionDetail | null;
}

export interface LinesAppend {
  agentId: string;
  lines: StreamLine[];
}

export interface BatchEvent {
  sessionKey: string;
  summary?: SessionSummary;
  agents: AgentMeta[];
  lines: LinesAppend[];
  removedAgentIds: string[];
  sessionRemoved?: boolean;
}

export type ServerEventName = "hello" | "sessions" | "snapshot" | "batch" | "quota";

export const HOOK_PATH = "/hook";
export const HOOK_MARKER_QUERY = "src=cockpit";
export const STATUSLINE_PATH = "/statusline";
export const DEFAULT_PORT = 4790;
