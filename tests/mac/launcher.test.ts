import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { freePort, generateOnce, ROOT } from "../ui/helpers";

const darwin = process.platform === "darwin";
const appDir = path.join(ROOT, "dist/mac/Agent Cockpit.app");
const binary = path.join(appDir, "Contents/MacOS/agent-cockpit");
const launcher = path.join(appDir, "Contents/Resources/launcher.sh");
const nodeBin = path.join(appDir, "Contents/Resources/node");
const base = path.join(ROOT, "tmp", `mac-test-${process.pid}`);
const dataDir = path.join(base, "data");
const supportDir = path.join(base, "support");
const logDir = path.join(base, "logs");
const downloadDir = path.join(base, "downloads");
const pidFile = path.join(supportDir, "cockpit.pid");
const running: ChildProcess[] = [];

function get(host: string, port: number, urlPath: string, hostHeader?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path: urlPath, timeout: 2000, headers: hostHeader ? { Host: hostHeader } : undefined }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("timeout")));
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class AppRun {
  proc: ChildProcess;
  out = "";
  err = "";
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  constructor(env: NodeJS.ProcessEnv) {
    this.proc = spawn(binary, [], { env, stdio: ["ignore", "pipe", "pipe"] });
    running.push(this.proc);
    this.proc.stdout!.on("data", (d) => (this.out += d));
    this.proc.stderr!.on("data", (d) => (this.err += d));
    this.exited = new Promise((resolve) => this.proc.on("exit", (code, signal) => resolve({ code, signal })));
  }

  async waitFor(re: RegExp, ms = 30000): Promise<RegExpExecArray> {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const m = re.exec(this.out);
      if (m) return m;
      await sleep(100);
    }
    throw new Error(`timeout waiting for ${re}\nstdout:\n${this.out}\nstderr:\n${this.err.slice(-2000)}`);
  }

  async exit(ms = 20000) {
    return Promise.race([this.exited, sleep(ms).then(() => { throw new Error(`app did not exit\n${this.out}`); })]);
  }
}

describe.skipIf(!darwin)("mac window app", () => {
  let port = 0;
  let env: NodeJS.ProcessEnv;
  const url = () => `http://127.0.0.1:${port}`;

  beforeAll(async () => {
    if (process.env.COCKPIT_MAC_SKIP_BUILD !== "1" || !existsSync(binary)) {
      const build = spawnSync("npm", ["run", "package:mac"], { cwd: ROOT, encoding: "utf8", timeout: 300000 });
      if (build.status !== 0) throw new Error(`package:mac failed\n${(build.stdout + build.stderr).slice(-4000)}`);
    }
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(downloadDir, { recursive: true });
    await generateOnce("team", dataDir, 7);
    port = await freePort();
    env = {
      ...process.env,
      COCKPIT_PORT: String(port),
      COCKPIT_DATA_DIR: dataDir,
      COCKPIT_APP_SUPPORT_DIR: supportDir,
      COCKPIT_LOG_DIR: logDir,
      COCKPIT_DOWNLOAD_DIR: downloadDir,
      COCKPIT_SELFTEST: "1"
    };
  });

  afterAll(() => {
    for (const p of running) if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
    try {
      const pid = Number(readFileSync(pidFile, "utf8"));
      if (pid) process.kill(pid, "SIGKILL");
    } catch {}
    rmSync(base, { recursive: true, force: true });
  });

  it("is a regular Dock app with a native executable for this architecture", () => {
    const archs = execFileSync("lipo", ["-archs", binary], { encoding: "utf8" }).trim();
    expect(archs).toBe(process.arch === "x64" ? "x86_64" : "arm64");
    const plist = path.join(appDir, "Contents/Info.plist");
    expect(spawnSync("plutil", ["-extract", "LSUIElement", "raw", plist]).status).not.toBe(0);
    expect(execFileSync("plutil", ["-extract", "CFBundleExecutable", "raw", plist], { encoding: "utf8" }).trim()).toBe("agent-cockpit");
    expect(statSync(launcher).mode & 0o111).not.toBe(0);
  });

  it("server script starts on loopback only, reuses its own instance, and stops cleanly", async () => {
    const run = (args: string[]) => spawnSync(launcher, args, { env, encoding: "utf8", timeout: 30000 });
    const started = run(["serve"]);
    expect(started.status, started.stdout + started.stderr).toBe(0);
    const pid = Number(/^started (\d+)$/m.exec(started.stdout)?.[1]);
    expect(Number(readFileSync(pidFile, "utf8"))).toBe(pid);
    expect(alive(pid)).toBe(true);

    expect((await get("127.0.0.1", port, "/api/health", `127.0.0.1:${port}`)).status).toBe(200);
    const sessions = await get("127.0.0.1", port, "/api/sessions", `127.0.0.1:${port}`);
    expect(sessions.status).toBe(200);
    expect(sessions.body.length).toBeGreaterThan(20);

    const external = Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === "IPv4" && !i.internal)
      .map((i) => i!.address);
    for (const addr of external) {
      await expect(get(addr, port, "/api/health", `${addr}:${port}`)).rejects.toThrow();
    }

    expect(run(["serve"]).stdout.trim()).toBe(`own ${pid}`);
    const stopped = run(["stop"]);
    expect(stopped.status, stopped.stdout).toBe(0);
    expect(alive(pid)).toBe(false);
    expect(existsSync(pidFile)).toBe(false);
    expect(run(["stop"]).status).toBe(3);
    expect(readFileSync(path.join(logDir, "cockpit.log"), "utf8")).toContain("Start");
  });

  it("starts the server, shows it in WKWebView, follows the theme colour, downloads an export, refuses a second instance, and stops on SIGTERM", async () => {
    const app = new AppRun(env);
    const pid = Number((await app.waitFor(/^server started (\d+)$/m))[1]);
    await app.waitFor(new RegExp(`^loaded ${url()}/$`, "m"));
    const probe = JSON.parse((await app.waitFor(/^probe (.*)$/m))[1]);
    expect(probe).toMatchObject({ sessions: 200, stream: "open", export: true });
    expect(probe.root).toBeGreaterThan(0);
    expect(app.out).toMatch(/^theme #161514 dark$/m);
    await app.waitFor(/^theme #faf9f5 light$/m);

    const file = (await app.waitFor(/^download (.*)$/m))[1];
    expect(path.dirname(file)).toBe(downloadDir);
    expect(readFileSync(file, "utf8").length).toBeGreaterThan(20);
    expect(readdirSync(downloadDir)).toHaveLength(1);

    expect(Number(readFileSync(pidFile, "utf8"))).toBe(pid);
    expect(alive(pid)).toBe(true);
    expect((await get("127.0.0.1", port, "/api/health", `127.0.0.1:${port}`)).status).toBe(200);

    const second = spawnSync(binary, [], { env, encoding: "utf8", timeout: 20000 });
    expect(second.status).toBe(0);
    expect(second.stdout).toContain(`already-running ${app.proc.pid}`);
    expect(app.proc.exitCode).toBeNull();

    app.proc.kill("SIGTERM");
    const res = await app.exit();
    expect(res.code).toBe(0);
    expect(app.out).toMatch(/^server stop 0$/m);
    expect(alive(pid)).toBe(false);
    expect(existsSync(pidFile)).toBe(false);
    await expect(get("127.0.0.1", port, "/api/health", `127.0.0.1:${port}`)).rejects.toThrow();
  });

  it("stops the server it started when quit via AppleScript", async () => {
    const app = new AppRun(env);
    const pid = Number((await app.waitFor(/^server started (\d+)$/m))[1]);
    await app.waitFor(/^loaded /m);
    const quit = spawnSync("osascript", ["-e", `tell application "${appDir}" to quit`], { encoding: "utf8", timeout: 20000 });
    expect(quit.status, quit.stderr).toBe(0);
    await app.exit();
    expect(app.out).toMatch(/^server stop 0$/m);
    expect(alive(pid)).toBe(false);
  });

  it("reuses a server it did not start and leaves it running on quit", async () => {
    const otherPort = await freePort();
    const fake = http.createServer((req, res) => {
      if (req.url === "/api/health") {
        res.setHeader("Content-Type", "application/json");
        res.end('{"ok":true}');
      } else {
        res.setHeader("Content-Type", "text/html");
        res.end("<!doctype html><title>other</title><div id=root><p>other</p></div>");
      }
    });
    await new Promise<void>((r) => fake.listen(otherPort, "127.0.0.1", r));
    try {
      const app = new AppRun({ ...env, COCKPIT_PORT: String(otherPort) });
      await app.waitFor(/^server external$/m);
      await app.waitFor(/^loaded /m);
      app.proc.kill("SIGTERM");
      await app.exit();
      expect(app.out).not.toMatch(/server stop/);
      expect((await get("127.0.0.1", otherPort, "/api/health")).status).toBe(200);
    } finally {
      await new Promise((r) => fake.close(r));
    }
  });

  it("verifies and runs the bundled node under its signature", () => {
    const verify = spawnSync("codesign", ["--verify", "--deep", "--strict", appDir], { encoding: "utf8" });
    expect(verify.status, verify.stderr).toBe(0);
    const ran = spawnSync(nodeBin, ["-e", "let s=0;for(let i=0;i<2e7;i++)s+=i%7;console.log(s>0)"], { encoding: "utf8", timeout: 30000 });
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout.trim()).toBe("true");
  });

  it.skipIf(!process.env.COCKPIT_SIGN_IDENTITY)("signs node and the app with hardened runtime, JIT only for node", () => {
    const info = (p: string) => {
      const r = spawnSync("codesign", ["-d", "--verbose=2", "--entitlements", "-", p], { encoding: "utf8" });
      return r.stdout + r.stderr;
    };
    const runtime = /flags=0x[0-9a-f]+\([^)]*runtime[^)]*\)/;
    const nodeInfo = info(nodeBin);
    expect(nodeInfo).toMatch(runtime);
    expect(nodeInfo).toContain("com.apple.security.cs.allow-jit");
    expect(nodeInfo).not.toContain("get-task-allow");
    const appInfo = info(binary);
    expect(appInfo).toMatch(runtime);
    expect(appInfo).not.toContain("com.apple.security");
  });
});
