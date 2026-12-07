import { DEFAULT_PORT } from "../../shared/protocol.js";

export const VERSION = "1.0.0";

export interface Config {
  dataDir: string;
  sourceLabel: string;
  listenHost: string;
  listenPort: number;
  publicPort: number;
  pollMs: number;
  runningMs: number;
  pendingToolMs: number;
  unknownMs: number;
  historyHours: number;
  initialTailBytes: number;
  maxLinesAgent: number;
  maxLinesMaster: number;
  maxLineChars: number;
  maxTextChars: number;
  staticDir: string;
  devOrigins: string[];
  autostart: "off" | "on" | "on-unexpected-value";
}

type Env = Record<string, string | undefined>;

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  if (n < min || n > max) return fallback;
  return n;
}

function str(env: Env, name: string, fallback: string): string {
  const raw = env[name];
  return raw === undefined || raw.trim() === "" ? fallback : raw;
}

function autostartOf(raw: string | undefined): Config["autostart"] {
  if (raw === undefined || raw === "") return "off";
  return raw === "true" ? "on" : "on-unexpected-value";
}

export function loadConfig(env: Env = process.env): Config {
  const dataDir = str(env, "COCKPIT_DATA_DIR", "/data/projects");
  const listenPort = int(env, "COCKPIT_LISTEN_PORT", DEFAULT_PORT, 0, 65535);
  const publicPort = int(env, "COCKPIT_PORT", DEFAULT_PORT, 0, 65535);
  return {
    dataDir,
    sourceLabel: str(env, "COCKPIT_SOURCE_LABEL", dataDir),
    listenHost: str(env, "COCKPIT_LISTEN_HOST", "127.0.0.1"),
    listenPort,
    publicPort,
    pollMs: int(env, "COCKPIT_POLL_MS", 1000, 20, 3_600_000),
    runningMs: int(env, "COCKPIT_RUNNING_MS", 15_000, 1, 86_400_000),
    pendingToolMs: int(env, "COCKPIT_PENDING_TOOL_MS", 300_000, 1, 86_400_000),
    unknownMs: int(env, "COCKPIT_UNKNOWN_MS", 1_800_000, 1, 604_800_000),
    historyHours: int(env, "COCKPIT_HISTORY_HOURS", 24, 1, 87_600),
    initialTailBytes: int(env, "COCKPIT_INITIAL_TAIL_BYTES", 2_097_152, 1024, 1_073_741_824),
    maxLinesAgent: int(env, "COCKPIT_MAX_LINES_AGENT", 120, 1, 10_000),
    maxLinesMaster: int(env, "COCKPIT_MAX_LINES_MASTER", 400, 1, 10_000),
    maxLineChars: int(env, "COCKPIT_MAX_LINE_CHARS", 600, 20, 100_000),
    maxTextChars: int(env, "COCKPIT_MAX_TEXT_CHARS", 6000, 20, 100_000),
    staticDir: str(env, "COCKPIT_STATIC_DIR", "dist/web"),
    autostart: autostartOf(env["COCKPIT_AUTOSTART"]),
    devOrigins: (env["COCKPIT_DEV_ORIGINS"] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  };
}
