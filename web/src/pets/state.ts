import type { AgentMeta, AgentStatus, StreamLine } from "../../../shared/protocol";
import { isActiveStatus } from "../layout";

export type PetState = "idle" | "thinking" | "working" | "waiting" | "queued" | "error" | "happy" | "calm" | "sleeping";

export type ToolKind = "bash" | "edit" | "read" | "web" | "agent" | "other";

export interface PetMood {
  state: PetState;
  tool: ToolKind | null;
  intensity: number;
  linesPerMinute: number;
}

export type PetAgent = Pick<AgentMeta, "status" | "failed" | "currentAction" | "lastActivityAt" | "endedAt" | "startedAt"> & {
  lines: ReadonlyArray<Pick<StreamLine, "ts" | "kind" | "tool">>;
};

export const THINK_WINDOW_MS = 15_000;
export const SLEEP_AFTER_MS = 45_000;
export const HAPPY_MS = 6000;
export const CALM_MS = 90_000;
export const RATE_WINDOW_MS = 60_000;
export const FULL_INTENSITY_LPM = 40;
const RATE_SCAN_LIMIT = 240;

const BASH = /^(bash|bashoutput|shell|terminal|killshell|killbash|exec|monitor)/;
const EDIT = /^(edit|write|multiedit|notebookedit|patch|applypatch|todowrite)/;
const READ = /^(read|grep|glob|ls|lsp|search|toolsearch|find|notebookread)/;
const WEB = /(web|fetch|browser|chrome|http|navigate)/;
const AGENT = /^(task|agent|workflow|sendmessage|skill|subagent)/;

export function toolKindFor(name: string | undefined | null): ToolKind {
  const n = (name ?? "").trim().toLowerCase();
  if (!n) return "other";
  if (WEB.test(n)) return "web";
  if (BASH.test(n)) return "bash";
  if (EDIT.test(n)) return "edit";
  if (READ.test(n)) return "read";
  if (AGENT.test(n)) return "agent";
  return "other";
}

export function actionToolName(action: string | undefined): string {
  if (!action) return "";
  const match = /^([A-Za-z0-9_.-]+)/.exec(action.trim());
  return match?.[1] ?? "";
}

export function linesPerMinute(lines: PetAgent["lines"], now: number): number {
  let count = 0;
  const floor = now - RATE_WINDOW_MS;
  const stop = Math.max(0, lines.length - RATE_SCAN_LIMIT);
  for (let i = lines.length - 1; i >= stop; i -= 1) {
    const line = lines[i];
    if (!line || line.ts < floor) break;
    count += 1;
  }
  return count;
}

export function intensityFor(lpm: number): number {
  return Math.max(0, Math.min(1, lpm / FULL_INTENSITY_LPM));
}

export function petMoodFor(agent: PetAgent, now: number): PetMood {
  const lpm = linesPerMinute(agent.lines, now);
  const intensity = intensityFor(lpm);
  const mood = (state: PetState, tool: ToolKind | null = null): PetMood => ({ state, tool, intensity: state === "sleeping" ? 0 : intensity, linesPerMinute: lpm });
  if (agent.failed || agent.status === "failed") return mood("error");
  if (agent.status === "done") {
    const ended = agent.endedAt ?? agent.lastActivityAt ?? 0;
    const since = now - ended;
    return mood(since < HAPPY_MS ? "happy" : since < CALM_MS ? "calm" : "sleeping");
  }
  if (agent.status === "waiting") return mood("waiting");
  if (agent.status === "queued") return mood("queued");
  const last = agent.lastActivityAt ?? agent.startedAt ?? 0;
  const quiet = last > 0 ? now - last : Number.POSITIVE_INFINITY;
  if (quiet >= SLEEP_AFTER_MS) return mood("sleeping");
  if (agent.status !== "running") return mood("idle");
  let lastTool: string | undefined;
  let lastToolIndex = -1;
  let lastTextIndex = -1;
  let lastTextTs = 0;
  for (let i = agent.lines.length - 1; i >= 0 && (lastToolIndex < 0 || lastTextIndex < 0); i -= 1) {
    const line = agent.lines[i];
    if (!line) continue;
    if (lastToolIndex < 0 && line.kind === "tool") {
      lastToolIndex = i;
      lastTool = line.tool;
    } else if (lastTextIndex < 0 && line.kind === "text") {
      lastTextIndex = i;
      lastTextTs = line.ts;
    }
  }
  if (lastTextIndex > lastToolIndex && now - lastTextTs < THINK_WINDOW_MS) return mood("thinking");
  const toolName = actionToolName(agent.currentAction) || lastTool || "";
  if (toolName) return mood("working", toolKindFor(toolName));
  return mood("idle");
}

export type DirectorState = "conduct" | "waiting" | "clipboard" | "error" | "idle" | "sleeping";

export interface DirectorMood {
  state: DirectorState;
  intensity: number;
}

export function directorMoodFor(master: PetAgent, runningAgents: number, waitingAgents: number, agentLinesPerMinute: number, now: number): DirectorMood {
  const base = petMoodFor(master, now);
  const intensity = intensityFor(base.linesPerMinute + agentLinesPerMinute / Math.max(1, runningAgents));
  if (base.state === "error") return { state: "error", intensity };
  if (runningAgents > 0) return { state: "conduct", intensity };
  if (waitingAgents > 0 || base.state === "waiting") return { state: "waiting", intensity: 0 };
  if (base.state === "sleeping" || base.state === "happy" || base.state === "calm" || master.status === "done") return { state: "sleeping", intensity: 0 };
  if (base.state === "working" || base.state === "thinking") return { state: "clipboard", intensity };
  return { state: "idle", intensity };
}

const DIRECTOR_PET: Record<DirectorState, PetState> = { conduct: "working", waiting: "waiting", clipboard: "thinking", error: "error", idle: "idle", sleeping: "sleeping" };

export function directorPetState(state: DirectorState): PetState {
  return DIRECTOR_PET[state];
}

export type DirectorEventKind = "dispatch" | "point" | "applaud";

export interface DirectorEvent {
  kind: DirectorEventKind;
  agentId: string;
}

export interface AgentSnapshot {
  status: AgentMeta["status"];
  toolCount: number;
}

export function directorEvents(prev: ReadonlyMap<string, AgentSnapshot>, agents: ReadonlyArray<Pick<AgentMeta, "id" | "status" | "toolCount">>): DirectorEvent[] {
  const out: DirectorEvent[] = [];
  for (const agent of agents) {
    const before = prev.get(agent.id);
    if (!before) {
      if (agent.status === "running" || agent.status === "queued" || agent.status === "waiting") out.push({ kind: "dispatch", agentId: agent.id });
    } else if (agent.status === "done" && before.status !== "done") out.push({ kind: "applaud", agentId: agent.id });
    else if (agent.toolCount > before.toolCount && agent.status === "running") out.push({ kind: "point", agentId: agent.id });
  }
  return out;
}

const EVENT_RANK: Record<DirectorEventKind, number> = { dispatch: 3, applaud: 2, point: 1 };

export function strongestEvent(events: readonly DirectorEvent[]): DirectorEvent | null {
  let best: DirectorEvent | null = null;
  for (const e of events) if (!best || EVENT_RANK[e.kind] > EVENT_RANK[best.kind]) best = e;
  return best;
}

export interface PetCandidate {
  id: string;
  role: string;
  kind?: string;
  status: AgentStatus;
}

export function petIdsFor(tileIds: readonly string[], agents: readonly PetCandidate[], room: number): string[] {
  const active = new Set<string>();
  for (const agent of agents) if (agent.role === "agent" && agent.kind !== "task" && isActiveStatus(agent.status)) active.add(agent.id);
  const out: string[] = [];
  for (const id of tileIds) {
    if (out.length >= room) break;
    if (active.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}
