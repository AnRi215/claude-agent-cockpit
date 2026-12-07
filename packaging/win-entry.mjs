import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import * as sea from "node:sea";
import { buildApp } from "../dist/server/server/src/app.js";
import { loadConfig, VERSION } from "../dist/server/server/src/config.js";
import { DEFAULT_PORT } from "../dist/server/shared/protocol.js";

const APP = "Agent Cockpit";
const MAX_LOG_BYTES = 3_145_728;

const locale = (Intl.DateTimeFormat().resolvedOptions().locale || "").toLowerCase();
const T = locale.startsWith("de")
  ? {
      already: (url) => `Läuft bereits auf ${url}, öffne den Browser.`,
      running: (url) => `Läuft auf ${url}`,
      data: (dir) => `Transcripts: ${dir}`,
      missing: "Ordner noch nicht vorhanden. Er entsteht mit der ersten Claude-Code-Session.",
      stop: "Fenster schließen oder Strg+C beendet das Cockpit.",
      busy: (port) => `Port ${port} ist belegt. Anderen Port setzen, z. B.: set COCKPIT_PORT=4791`,
      failed: (log) => `Start fehlgeschlagen. Details: ${log}`,
      enter: "Enter zum Schließen."
    }
  : {
      already: (url) => `Already running on ${url}, opening the browser.`,
      running: (url) => `Running on ${url}`,
      data: (dir) => `Transcripts: ${dir}`,
      missing: "Folder does not exist yet. It appears with the first Claude Code session.",
      stop: "Close this window or press Ctrl+C to stop the cockpit.",
      busy: (port) => `Port ${port} is in use. Pick another one, e.g.: set COCKPIT_PORT=4791`,
      failed: (log) => `Start failed. Details: ${log}`,
      enter: "Press Enter to close."
    };

function appDir() {
  if (process.env.COCKPIT_APP_DIR) return process.env.COCKPIT_APP_DIR;
  if (process.env.LOCALAPPDATA) return join(process.env.LOCALAPPDATA, APP);
  return join(homedir(), ".agent-cockpit");
}

function dataDir() {
  if (process.env.COCKPIT_DATA_DIR) return process.env.COCKPIT_DATA_DIR;
  if (process.env.CLAUDE_CONFIG_DIR) return join(process.env.CLAUDE_CONFIG_DIR, "projects");
  return join(homedir(), ".claude", "projects");
}

function portOf(raw) {
  const n = Number(raw);
  return raw && Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_PORT;
}

function makeLogger(file) {
  try {
    if (existsSync(file) && statSync(file).size > MAX_LOG_BYTES) {
      const tail = readFileSync(file).subarray(-524_288);
      writeFileSync(`${file}.1`, tail);
      writeFileSync(file, "");
    }
  } catch {}
  return (event, fields = {}) => {
    try {
      appendFileSync(file, JSON.stringify({ t: Date.now(), event, ...fields }) + "\n");
    } catch {}
  };
}

function staticDir(base) {
  if (!sea.isSea()) return process.env.COCKPIT_STATIC_DIR ?? "dist/web";
  const files = JSON.parse(sea.getAsset("web-files.json", "utf8"));
  const root = join(base, "web");
  rmSync(root, { recursive: true, force: true });
  const target = join(root, VERSION);
  for (const rel of files) {
    const out = join(target, ...rel.split("/"));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(sea.getAsset(`web/${rel}`)));
  }
  return target;
}

async function healthy(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const body = await res.json();
    return body?.ok === true;
  } catch {
    return false;
  }
}

function openBrowser(url) {
  if (process.env.COCKPIT_NO_BROWSER === "1") return;
  const [cmd, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch {}
}

async function waitForEnter() {
  if (!process.stdin.isTTY) return;
  process.stdout.write(`\n${T.enter}\n`);
  await new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.once("data", resolve);
  });
}

async function main() {
  process.title = APP;
  const port = portOf(process.env.COCKPIT_PORT);
  const url = `http://127.0.0.1:${port}`;
  console.log(`\n  ${APP} ${VERSION}\n`);

  if (await healthy(port)) {
    console.log(`  ${T.already(url)}`);
    openBrowser(url);
    await new Promise((r) => setTimeout(r, 1500));
    return;
  }

  const base = appDir();
  mkdirSync(base, { recursive: true });
  const logFile = join(base, "cockpit.log");
  const log = makeLogger(logFile);
  const projects = dataDir();
  log("start", { version: VERSION, port });

  let built;
  try {
    const config = loadConfig({
      ...process.env,
      COCKPIT_DATA_DIR: projects,
      COCKPIT_LISTEN_HOST: "127.0.0.1",
      COCKPIT_LISTEN_PORT: String(port),
      COCKPIT_PORT: String(port),
      COCKPIT_STATIC_DIR: staticDir(base)
    });
    built = await buildApp(config);
    await built.app.listen({ host: "127.0.0.1", port });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    log("fatal", { errorClass: error instanceof Error ? error.name : "unknown", code });
    console.log(`  ${code === "EADDRINUSE" ? T.busy(port) : T.failed(logFile)}`);
    if (built) await built.close().catch(() => {});
    await waitForEnter();
    process.exit(1);
  }

  built.scanner.start();
  log("listening", { port });
  console.log(`  ${T.running(url)}`);
  console.log(`  ${T.data(projects)}`);
  if (!existsSync(projects)) console.log(`  ${T.missing}`);
  console.log(`\n  ${T.stop}\n`);
  openBrowser(url);

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    log("shutdown", { signal });
    setTimeout(() => process.exit(0), 3000).unref();
    built.close().then(
      () => process.exit(0),
      () => process.exit(1)
    );
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) process.on(signal, () => shutdown(signal));
}

main().catch(async () => {
  await waitForEnter();
  process.exit(1);
});
