import type { AgentView, SessionDetail, StreamLine } from "../../shared/protocol.js";

const STATUS_LABEL: Record<string, string> = {
  queued: "geplant",
  running: "läuft",
  waiting: "wartet",
  done: "fertig",
  failed: "fehlgeschlagen",
  unknown: "unklar"
};

function iso(ts: number | undefined): string {
  return ts === undefined ? "-" : new Date(ts).toISOString();
}

function lineText(line: StreamLine): string {
  const time = new Date(line.ts).toISOString().slice(11, 19);
  const prefix =
    line.kind === "tool" ? `[${line.tool ?? "Tool"}] ` : line.kind === "result" ? "  ↳ " : line.kind === "error" ? "  ✕ " : line.kind === "user" ? "> " : "";
  return line.text
    .split("\n")
    .map((part, i) => (i === 0 ? `${time}  ${prefix}${part}` : `          ${part}`))
    .join("\n");
}

function agentBlock(agent: AgentView, heading: string): string {
  const head = [
    `## ${heading}: ${agent.title}`,
    `Typ: ${agent.agentType || "-"} · Modell: ${agent.model ?? "-"} · Status: ${STATUS_LABEL[agent.status] ?? agent.status}`,
    `Start: ${iso(agent.startedAt)} · Ende: ${iso(agent.endedAt)} · Tool-Aufrufe: ${agent.toolCount}`,
    agent.truncatedHead ? "(ältere Zeilen nicht mehr im Speicher)" : ""
  ].filter((l) => l.length > 0);
  return [...head, "", ...agent.lines.map(lineText), ""].join("\n");
}

export function exportSessionText(detail: SessionDetail): string {
  const s = detail.summary;
  const parts = [
    `# Agent Cockpit – Export`,
    `Projekt: ${s.projectName} · Session: ${s.sessionId}`,
    `Exportiert: ${new Date().toISOString()} · Agents: ${detail.agents.length}`,
    "",
    agentBlock(detail.master, "Master"),
    ...[...detail.agents].sort((a, b) => a.order - b.order).map((a) => agentBlock(a, "Agent"))
  ];
  return parts.join("\n");
}

export function exportFileName(detail: SessionDetail): string {
  const safe = (v: string) => v.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 60);
  return `cockpit-${safe(detail.summary.projectName)}-${safe(detail.summary.sessionId).slice(0, 8)}.txt`;
}
