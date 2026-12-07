import type { AgentStatus } from "../../shared/protocol.js";

export interface StatusInput {
  finished: boolean;
  failed: boolean;
  hasLines: boolean;
  lastActivityAt?: number | undefined;
  pendingTools: number;
  now: number;
  knownSince?: number | undefined;
}

export interface StatusThresholds {
  runningMs: number;
  pendingToolMs: number;
  unknownMs: number;
}

export function computeStatus(input: StatusInput, th: StatusThresholds): AgentStatus {
  if (input.finished) return input.failed ? "failed" : "done";
  if (!input.hasLines) {
    if (input.knownSince !== undefined && input.now - input.knownSince > th.unknownMs) return "unknown";
    return "queued";
  }
  if (input.lastActivityAt === undefined) return "unknown";
  const age = input.now - input.lastActivityAt;
  if (age < th.runningMs) return "running";
  if (input.pendingTools > 0 && age < th.pendingToolMs) return "running";
  if (age < th.unknownMs) return "waiting";
  return "unknown";
}
