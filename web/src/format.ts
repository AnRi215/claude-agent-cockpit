import type { AgentMeta, AgentStatus } from "../../shared/protocol";
import { getLang, t, type Lang, type TextKey } from "./i18n";

export function shortModel(model?: string): string {
  if (!model) return "";
  return model.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function relativeTime(ts: number | undefined, now: number): string {
  if (!ts) return "";
  const diff = Math.max(0, now - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 10) return t("time.justNow");
  if (sec < 60) return t("time.sec", { n: sec });
  const min = Math.floor(sec / 60);
  if (min < 60) return t("time.min", { n: min });
  const h = Math.floor(min / 60);
  if (h < 48) return t("time.hour", { n: h });
  return t("time.day", { n: Math.floor(h / 24) });
}

export function agentRuntimeMs(agent: Pick<AgentMeta, "startedAt" | "endedAt" | "lastActivityAt" | "status">, now: number): number {
  const start = agent.startedAt ?? agent.lastActivityAt ?? now;
  const finished = agent.status === "done" || agent.status === "failed";
  const end = finished ? (agent.endedAt ?? agent.lastActivityAt ?? now) : now;
  return Math.max(0, end - start);
}

export interface StatusInfo {
  icon: string;
  label: string;
  line: string;
}

function statusInfo(icon: string, label: TextKey, line: TextKey): StatusInfo {
  return {
    icon,
    get label() {
      return t(label);
    },
    get line() {
      return t(line);
    }
  };
}

export const STATUS_INFO: Record<AgentStatus, StatusInfo> = {
  running: statusInfo("✻", "status.running.label", "status.running.line"),
  waiting: statusInfo("✻", "status.waiting.label", "status.waiting.line"),
  queued: statusInfo("○", "status.queued.label", "status.queued.line"),
  done: statusInfo("✓", "status.done.label", "status.done.line"),
  failed: statusInfo("✕", "status.failed.label", "status.failed.line"),
  unknown: statusInfo("?", "status.unknown.label", "status.unknown.line")
};

export type RoleLabel = "MASTER" | "AGENT" | "WORKER" | "EXPLORE" | "PLAN" | "TASK";

export function displayAgentType(type: string): string {
  return type.trim().toLowerCase() === "general-purpose" ? "general" : type;
}

export function isTask(agent: Pick<AgentMeta, "id" | "kind" | "agentType">): boolean {
  return agent.kind === "task" || agent.id.startsWith("task:") || agent.agentType === "task";
}

export function roleFor(agent: Pick<AgentMeta, "role" | "agentType" | "workflowId" | "kind">): RoleLabel {
  if (agent.kind === "task" || agent.agentType === "task") return "TASK";
  if (agent.role === "master") return "MASTER";
  if (agent.workflowId) return "WORKER";
  const type = agent.agentType.trim().toLowerCase();
  if (type === "explore") return "EXPLORE";
  if (type === "plan") return "PLAN";
  return "AGENT";
}

export function agentColorIndex(order: number, count: number = 8): number {
  const n = Math.max(1, Math.floor(count));
  return (((Math.floor(order) - 1) % n) + n) % n + 1;
}

export function stripToolPrefix(tool: string, text: string): string {
  if (!tool) return text;
  if (text === tool || text === `${tool}:`) return "";
  if (text.startsWith(`${tool}: `)) return text.slice(tool.length + 2);
  if (text.startsWith(`${tool} `)) return text.slice(tool.length + 1);
  return text;
}

export function splitAction(action: string): { name: string; rest: string } {
  const match = /^([A-Za-z0-9_.-]+):?(?:\s+(.*))?$/s.exec(action);
  if (!match) return { name: "", rest: action };
  return { name: match[1] ?? "", rest: match[2] ?? "" };
}

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();

function relativeFormat(lang: Lang, style: "narrow" | "short"): Intl.RelativeTimeFormat {
  const key = `${lang}-${style}`;
  let format = relativeFormats.get(key);
  if (!format) {
    format = new Intl.RelativeTimeFormat(lang, { numeric: "always", style });
    relativeFormats.set(key, format);
  }
  return format;
}

export function agoText(ts: number | null | undefined, now: number, lang: Lang = getLang()): string {
  if (!ts) return "–";
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 2) return t("time.now", undefined, lang);
  const narrowFormat = relativeFormat(lang, "narrow");
  const shortFormat = relativeFormat(lang, "short");
  if (sec < 60) return narrowFormat.format(-sec, "second");
  if (sec < 3600) return shortFormat.format(-Math.floor(sec / 60), "minute");
  if (sec < 172800) return shortFormat.format(-Math.floor(sec / 3600), "hour");
  return shortFormat.format(-Math.floor(sec / 86400), "day");
}

export function lastTextLine(lines: ReadonlyArray<{ kind: string; text: string }>): string {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line && line.kind === "text") {
      const first = line.text.split("\n").find((part) => part.trim().length > 0);
      if (first) return first.trim();
    }
  }
  return "";
}
