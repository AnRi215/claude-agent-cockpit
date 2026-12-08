export const MAX_TEXT_CHARS = 65536;
const SUMMARY_MAX = 120;

const SEGMENT = /^[A-Za-z0-9._-]{1,255}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const AGENT_FILE = /^agent-([A-Za-z0-9_-]+)\.jsonl$/;
const AGENT_META_FILE = /^agent-([A-Za-z0-9_-]+)\.meta\.json$/;
const ASYNC_ACK = /async agent launched|working in the background/i;
const AGENT_LAUNCH_PREFIX = /^\s*async agent launched/i;
const AGENT_BACKGROUND_PHRASE = /working in the background/i;
const AGENT_ACK_HEAD = 500;
const BACKGROUND_ACK_HEAD = 300;
const MAX_DATE_MS = 8.64e15;
const MAX_SUBAGENT_DEPTH = 4;
const BACKGROUND_ACK_ID = /\bwith ID:?\s*([A-Za-z0-9_-]{1,128})\b/i;
const BACKGROUND_ACK_TASK_ID = /\btask[ _-]?id\s*[:=]?\s*[`"']?([A-Za-z0-9_-]{1,128})/i;
const NOTIFICATION_SUMMARY_MAX = 200;
const MAX_TOKENS = 1e12;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,200}$/;
const AGENT_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task"]);
const BACKGROUND_TOOLS: ReadonlySet<string> = new Set(["Monitor", "Workflow"]);

export type PathKind = "master" | "agent" | "agent-meta" | "journal";

export interface PathInfo {
  kind: PathKind;
  projectDir: string;
  sessionId: string;
  agentId?: string;
  workflowId?: string;
}

export interface ParseContext {
  cwd?: string | undefined;
}

export type ParseErrorClass = "json" | "shape";

export type TranscriptRecord =
  | { type: "text"; role: "assistant" | "user"; text: string }
  | {
      type: "tool_use";
      toolUseId: string;
      name: string;
      summary: string;
      description?: string;
      subagentType?: string;
      background?: boolean;
      asyncSpawn?: boolean;
      command?: string;
    }
  | { type: "tool_result"; toolUseId: string; isError: boolean; text: string }
  | {
      type: "task_notification";
      taskId: string;
      status: "done" | "failed";
      failed: boolean;
      summary?: string;
      exitCode?: number;
      interim?: boolean;
    }
  | { type: "handback" }
  | { type: "thinking"; count: number }
  | { type: "line_meta"; ts?: number; cwd?: string; model?: string; agentId?: string }
  | { type: "user_prompt"; text: string }
  | { type: "usage"; messageId?: string; usage: UsageCounts }
  | { type: "wake" };

export interface UsageCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ParseResult {
  ok: boolean;
  errorClass?: ParseErrorClass;
  records: TranscriptRecord[];
}

export interface TaskNotification {
  taskId: string;
  status: "done" | "failed";
  failed: boolean;
  summary?: string;
  exitCode?: number;
  interim?: boolean;
}

export interface AgentMetaFile {
  agentType: string;
  description: string;
  model?: string;
  toolUseId?: string;
  spawnDepth?: number;
  workflowPhase?: string;
  name?: string;
  finished: boolean;
}

export interface JournalEntry {
  agentId: string;
  label?: string;
  phase?: string;
  finished: boolean;
  failed: boolean;
}

export interface HookPayload {
  event: string;
  sessionId: string;
  projectDir?: string;
  sessionKey?: string;
  agentId?: string;
  agentType?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolUseId?: string;
  cwd?: string;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function cap(s: string): string {
  return s.length > MAX_TEXT_CHARS ? s.slice(0, MAX_TEXT_CHARS) : s;
}

function validSegment(s: string): boolean {
  return SEGMENT.test(s) && s !== "." && s !== "..";
}

export function stripAgentPrefix(id: string): string {
  return id.startsWith("agent-") && id.length > 6 ? id.slice(6) : id;
}

export function classifyPath(relPath: string): PathInfo | null {
  if (relPath.includes("\\") || relPath.includes("\0")) return null;
  const parts = relPath.split("/");
  if (parts.length < 2 || !parts.every(validSegment)) return null;
  const projectDir = parts[0]!;
  if (parts.length === 2) {
    const file = parts[1]!;
    if (!file.endsWith(".jsonl")) return null;
    const sessionId = file.slice(0, -".jsonl".length);
    if (!ID.test(sessionId)) return null;
    return { kind: "master", projectDir, sessionId };
  }
  const sessionId = parts[1]!;
  if (!ID.test(sessionId) || parts[2] !== "subagents" || parts.length < 4) return null;
  const rest = parts.slice(3);
  if (rest.length > MAX_SUBAGENT_DEPTH) return null;
  const file = rest[rest.length - 1]!;
  const dirs = rest.slice(0, -1);
  const wfIdx = dirs.indexOf("workflows");
  const workflowId = wfIdx >= 0 ? dirs[wfIdx + 1] : undefined;
  const base: PathInfo = { kind: "agent", projectDir, sessionId };
  if (workflowId !== undefined) base.workflowId = workflowId;
  const agentMatch = AGENT_FILE.exec(file);
  if (agentMatch) return { ...base, kind: "agent", agentId: agentMatch[1]! };
  const metaMatch = AGENT_META_FILE.exec(file);
  if (metaMatch) return { ...base, kind: "agent-meta", agentId: metaMatch[1]! };
  if (file === "journal.jsonl") return { ...base, kind: "journal" };
  return null;
}

export function projectNameFrom(cwd: string | undefined, projectDir: string): string {
  if (cwd) {
    const segs = cwd.split(/[\\/]/).filter((s) => s.length > 0);
    const last = segs[segs.length - 1];
    if (last) return last;
  }
  const segs = projectDir.split("-").filter((s) => s.length > 0);
  return segs[segs.length - 1] ?? projectDir;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function clip(s: string): string {
  return s.length > SUMMARY_MAX ? s.slice(0, SUMMARY_MAX - 1) + "…" : s;
}

function relativeTo(path: string, cwd?: string): string {
  if (cwd) {
    const base = cwd.endsWith("/") ? cwd : cwd + "/";
    if (path.startsWith(base)) return path.slice(base.length);
  }
  return path;
}

export function summarizeTool(name: string, input: unknown, cwd?: string): string {
  const inp: Obj = isObj(input) ? input : {};
  switch (name) {
    case "Read":
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit": {
      const p = str(inp["file_path"]) ?? str(inp["notebook_path"]) ?? str(inp["path"]);
      return clip(p ? `${name} ${relativeTo(p, cwd)}` : name);
    }
    case "Bash": {
      const c = str(inp["command"]);
      return clip(c ? `Bash: ${oneLine(c)}` : "Bash");
    }
    case "Grep":
    case "Glob": {
      const p = str(inp["pattern"]);
      return clip(p ? `${name} ${oneLine(p)}` : name);
    }
    case "WebFetch": {
      const u = str(inp["url"]);
      return clip(u ? `WebFetch ${u.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "")}` : "WebFetch");
    }
    case "WebSearch": {
      const q = str(inp["query"]);
      return clip(q ? `WebSearch ${oneLine(q)}` : "WebSearch");
    }
    case "Agent":
    case "Task": {
      const d = str(inp["description"]) ?? str(inp["subagent_type"]);
      return clip(d ? `Agent: ${oneLine(d)}` : "Agent");
    }
    default:
      return clip(oneLine(name));
  }
}

export function isBackgroundStart(name: string, input: unknown): boolean {
  if (AGENT_TOOLS.has(name) || name === "SubagentHandback") return false;
  if (BACKGROUND_TOOLS.has(name)) return true;
  return isObj(input) && input["run_in_background"] === true;
}

export function parseBackgroundAck(text: string): string | null {
  if (isAsyncLaunchAck(text)) return null;
  const head = text.slice(0, BACKGROUND_ACK_HEAD);
  const id = BACKGROUND_ACK_ID.exec(head)?.[1] ?? BACKGROUND_ACK_TASK_ID.exec(head)?.[1];
  if (!id) return null;
  const taskId = stripAgentPrefix(id);
  return ID.test(taskId) ? taskId : null;
}

export function isAsyncLaunchAck(text: string): boolean {
  return ASYNC_ACK.test(text);
}

export function isAgentLaunchAck(text: string, backgroundSpawn: boolean): boolean {
  if (AGENT_LAUNCH_PREFIX.test(text)) return true;
  return backgroundSpawn && AGENT_BACKGROUND_PHRASE.test(text.slice(0, AGENT_ACK_HEAD));
}

const INTERIM_NOTE = /waiting on (?:its|their) own background work|result below may be interim/i;

function notificationFrom(inner: string): TaskNotification | null {
  const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(inner)?.[1];
  const status = /<status>\s*([A-Za-z_-]+)\s*<\/status>/.exec(inner)?.[1]?.toLowerCase();
  if (!id || !status) return null;
  const taskId = stripAgentPrefix(id);
  if (!ID.test(taskId)) return null;
  const summaryRaw = /<summary>([\s\S]*?)<\/summary>/.exec(inner)?.[1];
  const summary = summaryRaw ? oneLine(summaryRaw).slice(0, NOTIFICATION_SUMMARY_MAX) : "";
  const codeRaw =
    /<exit[-_ ]?code>\s*(-?\d{1,5})\s*<\/exit[-_ ]?code>/i.exec(inner)?.[1] ??
    /\bexit code:?\s*(-?\d{1,5})\b/i.exec(summaryRaw ?? "")?.[1];
  const exitCode = codeRaw === undefined ? undefined : Number(codeRaw);
  let out: TaskNotification;
  if (status === "completed") {
    out = { taskId, status: "done", failed: exitCode !== undefined && exitCode !== 0 };
    if (out.failed) out.status = "failed";
  } else if (status === "failed" || status === "killed" || status === "error" || status === "cancelled") {
    out = { taskId, status: "failed", failed: true };
  } else {
    return null;
  }
  if (summary) out.summary = summary;
  if (exitCode !== undefined) out.exitCode = exitCode;
  if (INTERIM_NOTE.test(inner)) out.interim = true;
  return out;
}

function allNotifications(text: string): TaskNotification[] {
  if (!text.includes("<task-id>")) return [];
  const out: TaskNotification[] = [];
  const re = /<task-notification>([\s\S]*?)<\/task-notification>/g;
  let m: RegExpExecArray | null;
  let any = false;
  while ((m = re.exec(text)) !== null) {
    any = true;
    const n = notificationFrom(m[1] ?? "");
    if (n) out.push(n);
  }
  if (!any) {
    const n = notificationFrom(text);
    if (n) out.push(n);
  }
  return out;
}

export function parseTaskNotification(text: string): TaskNotification | null {
  return allNotifications(text)[0] ?? null;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const b of content) {
      if (isObj(b) && b["type"] === "text" && typeof b["text"] === "string") parts.push(b["text"]);
    }
    return parts.join("\n");
  }
  return "";
}

function tokenCount(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
  return Math.min(Math.floor(v), MAX_TOKENS);
}

/** Usage of one transcript line (assistant lines only), same rules as parseTranscriptLine. */
export function parseUsageLine(line: string): { messageId?: string; usage: UsageCounts } | null {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(v) || v["type"] !== "assistant" || v["isMeta"] === true) return null;
  return parseUsage(v["message"]);
}

export function parseUsage(message: unknown): { messageId?: string; usage: UsageCounts } | null {
  if (!isObj(message)) return null;
  const u = message["usage"];
  if (!isObj(u)) return null;
  const input = tokenCount(u["input_tokens"]);
  const output = tokenCount(u["output_tokens"]);
  if (input === undefined && output === undefined) return null;
  const usage: UsageCounts = {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: tokenCount(u["cache_read_input_tokens"]) ?? 0,
    cacheWrite: tokenCount(u["cache_creation_input_tokens"]) ?? 0
  };
  const id = str(message["id"]);
  return id && MESSAGE_ID.test(id) ? { messageId: id, usage } : { usage };
}

function parseTs(v: unknown): number | undefined {
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : t;
  }
  if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_DATE_MS) return v;
  return undefined;
}

const NON_PROMPT_PREFIXES = [
  "<task-notification>",
  "<system-reminder>",
  "<local-command-stdout>",
  "<local-command-stderr>",
  "<local-command-caveat>",
  "Caveat: The messages below were generated by the user while running local commands",
  "This session is being continued from a previous conversation",
  "[Request interrupted by user"
];

export function isTypedPrompt(text: string): boolean {
  const t = text.trimStart();
  if (t.length === 0) return false;
  return !NON_PROMPT_PREFIXES.some((p) => t.startsWith(p));
}

function userTextRecords(text: string, out: TranscriptRecord[]): void {
  const notes = allNotifications(text);
  if (notes.length > 0) {
    for (const n of notes) out.push({ type: "task_notification", ...n });
    return;
  }
  if (text.includes("<task-notification>")) return;
  if (text.trim().length > 0) out.push({ type: "user_prompt", text: cap(text) });
}

export function parseTranscriptLine(line: string, ctx: ParseContext = {}): ParseResult {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return { ok: false, errorClass: "json", records: [] };
  }
  if (!isObj(v) || typeof v["type"] !== "string") return { ok: false, errorClass: "shape", records: [] };
  const type = v["type"];
  const queued = type === "attachment" && isObj(v["attachment"]) && v["attachment"]["type"] === "queued_command";
  if (type !== "user" && type !== "assistant" && !queued) return { ok: true, records: [] };
  const message = queued ? {} : v["message"];
  if (!isObj(message)) return { ok: false, errorClass: "shape", records: [] };

  const records: TranscriptRecord[] = [];
  const lineCwd = str(v["cwd"]);
  const cwd = lineCwd ?? ctx.cwd;
  const meta: TranscriptRecord = { type: "line_meta" };
  const ts = parseTs(v["timestamp"]);
  if (ts !== undefined) meta.ts = ts;
  if (lineCwd) meta.cwd = lineCwd;
  const model = type === "assistant" ? str(message["model"]) : undefined;
  if (model) meta.model = model;
  const agentId = str(v["agentId"]);
  if (agentId) meta.agentId = stripAgentPrefix(agentId);
  if (Object.keys(meta).length > 1) records.push(meta);

  if (queued || v["isMeta"] === true) {
    records.push({ type: "wake" });
    return { ok: true, records };
  }

  const content = message["content"];
  if (type === "assistant") {
    const usage = parseUsage(message);
    if (usage) records.push({ type: "usage", ...usage });
    if (typeof content === "string") {
      if (content.length > 0) records.push({ type: "text", role: "assistant", text: cap(content) });
    } else if (Array.isArray(content)) {
      let thinking = 0;
      for (const b of content) {
        if (!isObj(b)) continue;
        const bt = b["type"];
        if (bt === "text" && typeof b["text"] === "string") {
          if (b["text"].length > 0) records.push({ type: "text", role: "assistant", text: cap(b["text"]) });
        } else if (bt === "thinking") {
          thinking += 1;
        } else if (bt === "tool_use") {
          const name = str(b["name"]);
          if (!name) continue;
          if (name === "SubagentHandback") {
            records.push({ type: "handback" });
            continue;
          }
          const input = b["input"];
          const rec: TranscriptRecord = {
            type: "tool_use",
            toolUseId: str(b["id"]) ?? "",
            name,
            summary: summarizeTool(name, input, cwd)
          };
          if (isObj(input)) {
            const d = str(input["description"]);
            const s = str(input["subagent_type"]);
            if (d) rec.description = d.slice(0, 300);
            if (s) rec.subagentType = s.slice(0, 100);
            if (AGENT_TOOLS.has(name) && input["run_in_background"] === true) rec.asyncSpawn = true;
            if (isBackgroundStart(name, input)) {
              rec.background = true;
              const c = str(input["command"]);
              if (c) rec.command = clip(oneLine(c));
            }
          } else if (isBackgroundStart(name, input)) {
            rec.background = true;
          }
          records.push(rec);
        }
      }
      if (thinking > 0) records.push({ type: "thinking", count: thinking });
    }
    records.push({ type: "wake" });
    return { ok: true, records };
  }

  if (typeof content === "string") {
    userTextRecords(content, records);
  } else if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const b of content) {
      if (!isObj(b)) continue;
      if (b["type"] === "text" && typeof b["text"] === "string") {
        texts.push(b["text"]);
      } else if (b["type"] === "tool_result") {
        const id = str(b["tool_use_id"]);
        if (!id) continue;
        records.push({
          type: "tool_result",
          toolUseId: id,
          isError: b["is_error"] === true,
          text: cap(extractText(b["content"]))
        });
      }
    }
    if (texts.length > 0) userTextRecords(texts.join("\n"), records);
  }
  const delivered =
    (typeof content === "string" && content.trim().length > 0) || (Array.isArray(content) && content.length > 0);
  if (delivered && !records.some((r) => r.type === "tool_result" || r.type === "task_notification")) records.push({ type: "wake" });
  return { ok: true, records };
}

export function parseMetaJson(text: string): { ok: boolean; meta?: AgentMetaFile } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!isObj(v)) return { ok: false };
  const fin = v["finished"];
  const finished =
    fin === true ||
    (typeof fin === "number" && fin !== 0 && Number.isFinite(fin)) ||
    (typeof fin === "string" && fin.length > 0 && fin !== "false" && fin !== "0");
  const meta: AgentMetaFile = {
    agentType: str(v["agentType"]) ?? "",
    description: str(v["description"]) ?? "",
    finished
  };
  const model = str(v["model"]);
  if (model) meta.model = model;
  const toolUseId = str(v["toolUseId"]);
  if (toolUseId) meta.toolUseId = toolUseId;
  const depth = v["spawnDepth"];
  if (typeof depth === "number" && Number.isFinite(depth)) meta.spawnDepth = depth;
  const phase = str(v["workflowPhase"]);
  if (phase) meta.workflowPhase = phase;
  const name = str(v["name"]);
  if (name) meta.name = name;
  return { ok: true, meta };
}

export type JournalLineClass = "entry" | "json" | "no-agent" | "bad-id";

export function classifyJournalLine(line: string): JournalLineClass {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return "json";
  }
  if (!isObj(v)) return "json";
  const rawId = str(v["agentId"]);
  if (!rawId) return "no-agent";
  return ID.test(stripAgentPrefix(rawId)) ? "entry" : "bad-id";
}

export function parseJournalLine(line: string): JournalEntry | null {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  const rawId = str(v["agentId"]);
  if (!rawId) return null;
  const agentId = stripAgentPrefix(rawId);
  if (!ID.test(agentId)) return null;
  const entry: JournalEntry = { agentId, finished: false, failed: false };
  const label = str(v["label"]);
  if (label) entry.label = label.slice(0, 300);
  const phase = str(v["phase"]);
  if (phase) entry.phase = phase.slice(0, 100);
  if ("result" in v) {
    entry.finished = true;
    const r = v["result"];
    if (isObj(r) && (r["isError"] === true || (r["error"] !== undefined && r["error"] !== null && r["error"] !== false))) {
      entry.failed = true;
    }
  }
  return entry;
}

export function parseHookPayload(input: unknown): HookPayload | null {
  if (!isObj(input)) return null;
  const event = str(input["hook_event_name"]);
  if (!event || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(event)) return null;

  let projectDir: string | undefined;
  let pathSession: string | undefined;
  const tp = input["transcript_path"];
  if (tp !== undefined && tp !== null && tp !== "") {
    if (typeof tp !== "string" || tp.includes("\0")) return null;
    const segs = tp.split(/[\\/]/).filter((s) => s.length > 0);
    if (segs.includes("..")) return null;
    const file = segs[segs.length - 1];
    const dir = segs[segs.length - 2];
    if (!file || !dir || !file.endsWith(".jsonl") || !validSegment(dir) || !validSegment(file)) return null;
    const sid = file.slice(0, -".jsonl".length);
    if (!ID.test(sid)) return null;
    projectDir = dir;
    pathSession = sid;
  }

  const rawSession = str(input["session_id"]);
  const sessionId = pathSession ?? (rawSession && ID.test(rawSession) ? rawSession : undefined);
  if (!sessionId) return null;

  const payload: HookPayload = { event, sessionId };
  if (projectDir) {
    payload.projectDir = projectDir;
    payload.sessionKey = `${projectDir}/${sessionId}`;
  }
  const rawAgent = str(input["agent_id"]);
  if (rawAgent) {
    const id = stripAgentPrefix(rawAgent);
    if (ID.test(id)) payload.agentId = id;
  }
  const agentType = str(input["agent_type"]);
  if (agentType !== undefined) payload.agentType = agentType.slice(0, 100);
  const toolName = str(input["tool_name"]);
  if (toolName) payload.toolName = toolName.slice(0, 100);
  if (isObj(input["tool_input"])) payload.toolInput = input["tool_input"];
  const toolUseId = str(input["tool_use_id"]);
  if (toolUseId) payload.toolUseId = toolUseId.slice(0, 200);
  const cwd = str(input["cwd"]);
  if (cwd) payload.cwd = cwd.slice(0, 1000);
  return payload;
}
