import type { SourceErrorCode, StatusCounts } from "../../shared/protocol.js";

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

export interface DebugSnapshotInput {
  sessions: number;
  agentsByStatus: StatusCounts;
  backgroundTasks?: StatusCounts;
  source: { ok: boolean; code?: SourceErrorCode };
}

export class Debug {
  skippedLines: Record<string, number> = {};
  ignoredHelperAgents = 0;
  resumedAgents = 0;
  ignoredJournalLines = 0;
  hookEvents: Record<string, number> = {};
  hookRejected: Record<string, number> = {};
  statuslineReceived = 0;
  statuslineWithQuota = 0;
  statuslineRejected: Record<string, number> = {};
  finishSources: Record<string, number> = {};
  errors: Record<string, number> = {};
  lastScanAt: number | null = null;
  lastScanDurationMs: number | null = null;
  scanCount = 0;
  sseClients = 0;
  droppedOversizeLines = 0;
  autostart: "off" | "on" | "on-unexpected-value" = "off";

  ignoredJournal(): void {
    this.ignoredJournalLines += 1;
  }

  skipped(errorClass: string): void {
    bump(this.skippedLines, errorClass);
  }

  helperIgnored(): void {
    this.ignoredHelperAgents += 1;
  }

  hook(event: string): void {
    bump(this.hookEvents, event.slice(0, 40));
  }

  hookReject(reason: string): void {
    bump(this.hookRejected, reason);
  }

  statusline(withQuota: boolean): void {
    this.statuslineReceived += 1;
    if (withQuota) this.statuslineWithQuota += 1;
  }

  statuslineReject(reason: string): void {
    bump(this.statuslineRejected, reason);
  }

  resumed(): void {
    this.resumedAgents += 1;
  }

  finish(source: string): void {
    bump(this.finishSources, source);
  }

  error(errorClass: string): void {
    bump(this.errors, errorClass.slice(0, 40));
  }

  scanDone(at: number, durationMs: number): void {
    this.scanCount += 1;
    this.lastScanAt = at;
    this.lastScanDurationMs = durationMs;
  }

  snapshot(input: DebugSnapshotInput): Record<string, unknown> {
    return {
      skippedLines: { ...this.skippedLines },
      ignoredHelperAgents: this.ignoredHelperAgents,
      resumedAgents: this.resumedAgents,
      ignoredJournalLines: this.ignoredJournalLines,
      hookEvents: { ...this.hookEvents },
      hookRejected: { ...this.hookRejected },
      statuslineReceived: this.statuslineReceived,
      statuslineWithQuota: this.statuslineWithQuota,
      statuslineRejected: { ...this.statuslineRejected },
      finishSources: { ...this.finishSources },
      errors: { ...this.errors },
      lastScanAt: this.lastScanAt,
      lastScanDurationMs: this.lastScanDurationMs,
      scanCount: this.scanCount,
      sseClients: this.sseClients,
      droppedOversizeLines: this.droppedOversizeLines,
      autostart: this.autostart,
      sessions: input.sessions,
      agentsByStatus: input.agentsByStatus,
      backgroundTasks: input.backgroundTasks ?? {},
      source: input.source
    };
  }
}
