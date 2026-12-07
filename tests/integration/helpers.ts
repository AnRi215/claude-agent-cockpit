import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export async function makeTmp(prefix = "cockpit-test-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export function assistantLine(content: unknown[], ts: number = Date.now(), extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "assistant",
    uuid: "u" + Math.random().toString(16).slice(2),
    timestamp: new Date(ts).toISOString(),
    cwd: "/work/alpha",
    message: { role: "assistant", model: "claude-test", content },
    ...extra
  });
}

export function textLine(text: string, ts?: number, extra: Record<string, unknown> = {}): string {
  return assistantLine([{ type: "text", text }], ts, extra);
}

export function toolUseLine(id: string, name: string, input: unknown, ts?: number, extra: Record<string, unknown> = {}): string {
  return assistantLine([{ type: "tool_use", id, name, input }], ts, extra);
}

export function toolResultLine(id: string, text: string, ts: number = Date.now()): string {
  return JSON.stringify({
    type: "user",
    timestamp: new Date(ts).toISOString(),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: false }] }
  });
}

export function promptLine(text: string, ts: number = Date.now(), cwd = "/work/alpha"): string {
  return JSON.stringify({
    type: "user",
    timestamp: new Date(ts).toISOString(),
    cwd,
    message: { role: "user", content: text }
  });
}

export async function writeLines(file: string, lines: string[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, lines.map((l) => l + "\n").join(""));
}

export async function appendLines(file: string, lines: string[]): Promise<void> {
  await appendFile(file, lines.map((l) => l + "\n").join(""));
}

export function masterPath(root: string, projectDir: string, sessionId: string): string {
  return join(root, projectDir, `${sessionId}.jsonl`);
}

export function agentPath(root: string, projectDir: string, sessionId: string, agentId: string, workflowId?: string): string {
  const base = join(root, projectDir, sessionId, "subagents");
  return workflowId ? join(base, "workflows", workflowId, `agent-${agentId}.jsonl`) : join(base, `agent-${agentId}.jsonl`);
}

export function metaPath(root: string, projectDir: string, sessionId: string, agentId: string, workflowId?: string): string {
  return agentPath(root, projectDir, sessionId, agentId, workflowId).replace(/\.jsonl$/, ".meta.json");
}

export async function writeMeta(file: string, meta: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(meta));
}

export async function waitFor<T>(fn: () => T | Promise<T>, timeoutMs = 5000, stepMs = 25): Promise<T> {
  const start = Date.now();
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (error) {
      last = error;
    }
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout" + (last ? `: ${String(last)}` : ""));
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
