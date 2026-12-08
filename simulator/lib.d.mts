export type ScenarioName = "single" | "team" | "workflow16" | "workflow150" | "chaos";

export interface RunScenarioOptions {
  scenario: ScenarioName | string;
  target: string;
  speed?: number;
  hookUrl?: string | null;
  hookDrop?: number;
  hookDelayMs?: number;
  seed?: number;
  once?: boolean;
  signal?: AbortSignal;
  log?: (line: string) => void;
}

export interface SimSession {
  projectDir: string;
  sessionId: string;
  agentIds: string[];
}

export interface RunScenarioResult {
  sessions: SimSession[];
}

export interface ProbeOptions {
  target: string;
  projectDir: string;
  sessionId: string;
  agentId?: string | null;
  text: string;
}

export const SCENARIOS: readonly ScenarioName[];
export function runScenario(opts: RunScenarioOptions): Promise<RunScenarioResult>;
export function writeProbeLine(opts: ProbeOptions): { file: string; writtenAt: number };
export function isSafeCleanTarget(target: string, cwd?: string): boolean;
export function cleanTarget(target: string): void;
export function syntheticUsage(
  id: string,
  blocks?: ReadonlyArray<unknown>
): { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number; service_tier: string };
