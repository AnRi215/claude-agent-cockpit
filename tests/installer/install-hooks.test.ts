import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isOurStatusline, statuslineCommand } from "../../hooks/install-hooks.mjs";

const repoRoot = path.resolve(__dirname, "..", "..");
const script = path.join(repoRoot, "hooks", "install-hooks.mjs");
const fixtureDir = path.join(repoRoot, "tests", "fixtures", "settings");
const EVENTS = ["SubagentStart", "SubagentStop", "PreToolUse", "PostToolUse", "Stop", "SessionEnd", "Notification"];

let tmp: string;
let fakeHome: string;
let projectDir: string;

function run(args: string[]) {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, COCKPIT_INSTALLER_HOME: fakeHome }
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function copyFixture(name: string): string {
  const dest = path.join(projectDir, `${name}`);
  fs.copyFileSync(path.join(fixtureDir, name), dest);
  return dest;
}

function backups(file: string): string[] {
  return fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith(`${path.basename(file)}.cockpit-backup-`));
}

function isOurs(hook: { url?: string }): boolean {
  return typeof hook.url === "string" && hook.url.endsWith("/hook?src=cockpit");
}

function stripOurs(data: any): any {
  const copy = JSON.parse(JSON.stringify(data));
  if (!copy.hooks) return copy;
  for (const ev of Object.keys(copy.hooks)) {
    copy.hooks[ev] = copy.hooks[ev]
      .map((g: any) => ({ ...g, hooks: g.hooks.filter((h: any) => !isOurs(h)) }))
      .filter((g: any) => g.hooks.length > 0);
    if (copy.hooks[ev].length === 0) delete copy.hooks[ev];
  }
  if (Object.keys(copy.hooks).length === 0) delete copy.hooks;
  return copy;
}

function countOurs(data: any): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [ev, groups] of Object.entries<any[]>(data.hooks ?? {})) {
    counts[ev] = groups.flatMap((g) => g.hooks).filter(isOurs).length;
  }
  return counts;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-installer-"));
  fakeHome = path.join(tmp, "home");
  projectDir = path.join(tmp, "project");
  fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("install-hooks", () => {
  it("prints the snippet without args and writes nothing", () => {
    const r = run([]);
    expect(r.code).toBe(0);
    const start = r.out.indexOf("{");
    const end = r.out.indexOf("\n}\n", start) + 2;
    const snippet = JSON.parse(r.out.slice(start, end));
    expect(Object.keys(snippet.hooks)).toEqual(EVENTS);
    expect(snippet.hooks.Stop[0]).not.toHaveProperty("matcher");
    expect(snippet.hooks.PreToolUse[0].matcher).toBe("*");
    expect(snippet.hooks.PreToolUse[0].hooks[0]).toEqual({
      type: "http",
      url: "http://127.0.0.1:4790/hook?src=cockpit",
      timeout: 2,
      onFailure: "continue"
    });
    expect(r.out).toContain("--target");
    expect(fs.readdirSync(projectDir)).toEqual([]);
  });

  it("prints German help", () => {
    const r = run(["--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Aufruf");
  });

  it("rejects --apply without --target", () => {
    expect(run(["--apply"]).code).toBe(1);
    expect(run(["--bogus"]).code).toBe(1);
    expect(run(["--port", "abc", "--target", path.join(projectDir, "x.json")]).code).toBe(1);
  });

  for (const name of ["empty.json", "foreign-hooks.json", "already-installed.json"]) {
    it(`dry-run on ${name} leaves the file byte-identical`, () => {
      const file = copyFixture(name);
      const before = fs.readFileSync(file);
      const r = run(["--target", file, "--port", "4791"]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("+++");
      expect(Buffer.compare(before, fs.readFileSync(file))).toBe(0);
      expect(backups(file)).toEqual([]);
    });
  }

  it("--apply on foreign-hooks.json backs up, adds 7 events and keeps foreign parts, order and indent", () => {
    const file = copyFixture("foreign-hooks.json");
    const original = fs.readFileSync(file, "utf8");
    const originalData = JSON.parse(original);
    const r = run(["--target", file, "--apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("curl -s http://127.0.0.1:4790/api/debug");
    const b = backups(file);
    expect(b).toHaveLength(1);
    expect(fs.readFileSync(path.join(projectDir, b[0]), "utf8")).toBe(original);
    const text = fs.readFileSync(file, "utf8");
    const data = JSON.parse(text);
    expect(Object.keys(data.hooks)).toEqual(["PreToolUse", "Stop", "SubagentStart", "SubagentStop", "PostToolUse", "SessionEnd", "Notification"]);
    for (const ev of EVENTS) expect(countOurs(data)[ev]).toBe(1);
    expect(stripOurs(data)).toEqual(originalData);
    expect(Object.keys(data)).toEqual(Object.keys(originalData));
    expect(Object.keys(data.hooks).slice(0, 2)).toEqual(["PreToolUse", "Stop"]);
    expect(data.hooks.PreToolUse[0]).toEqual(originalData.hooks.PreToolUse[0]);
    expect(data.hooks.PreToolUse).toHaveLength(2);
    expect(data.hooks.Stop[1]).not.toHaveProperty("matcher");
    expect(text).toContain('\n  "permissions"');
    expect(text).not.toContain('\n    "permissions"');
    expect(text.endsWith("\n")).toBe(true);
  });

  it("--apply on empty.json creates valid JSON with 7 events", () => {
    const file = copyFixture("empty.json");
    expect(run(["--target", file, "--apply"]).code).toBe(0);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(Object.keys(data.hooks)).toEqual(EVENTS);
  });

  it("second --apply changes nothing and creates no new backup", () => {
    const file = copyFixture("foreign-hooks.json");
    run(["--target", file, "--apply"]);
    const after = fs.readFileSync(file);
    const count = backups(file).length;
    const r = run(["--target", file, "--apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("bereits installiert");
    expect(Buffer.compare(after, fs.readFileSync(file))).toBe(0);
    expect(backups(file)).toHaveLength(count);
  });

  it("already-installed.json reports no change and keeps 4-space indent", () => {
    const file = copyFixture("already-installed.json");
    const before = fs.readFileSync(file);
    const r = run(["--target", file, "--apply"]);
    expect(r.out).toContain("bereits installiert");
    expect(Buffer.compare(before, fs.readFileSync(file))).toBe(0);
    expect(backups(file)).toEqual([]);
  });

  it("a port change replaces entries instead of duplicating", () => {
    const file = copyFixture("foreign-hooks.json");
    run(["--target", file, "--apply", "--port", "4790"]);
    const r = run(["--target", file, "--apply", "--port", "4999"]);
    expect(r.code).toBe(0);
    const text = fs.readFileSync(file, "utf8");
    expect(text).not.toContain(":4790/");
    const data = JSON.parse(text);
    for (const ev of EVENTS) expect(countOurs(data)[ev]).toBe(1);
    expect(data.hooks.PreToolUse).toHaveLength(2);
    expect(data.hooks.PreToolUse[1].hooks[0].url).toBe("http://127.0.0.1:4999/hook?src=cockpit");
    expect(r.out).toContain("4999/api/debug");
  });

  it("a port change keeps the 4-space indent of already-installed.json", () => {
    const file = copyFixture("already-installed.json");
    const r = run(["--target", file, "--apply", "--port", "4800"]);
    expect(r.code).toBe(0);
    const text = fs.readFileSync(file, "utf8");
    expect(text).toContain('\n    "theme"');
    const data = JSON.parse(text);
    for (const ev of EVENTS) expect(countOurs(data)[ev]).toBe(1);
    expect(data.hooks.PreToolUse[0].hooks[0].command).toBe("echo foreign-keep");
  });

  it("broken.json aborts with exit 2 and stays unchanged", () => {
    const file = copyFixture("broken.json");
    const before = fs.readFileSync(file);
    for (const extra of [[], ["--apply"], ["--uninstall", "--apply"]]) {
      const r = run(["--target", file, ...extra]);
      expect(r.code).toBe(2);
      expect(r.err).toContain("kein gültiges JSON");
    }
    expect(Buffer.compare(before, fs.readFileSync(file))).toBe(0);
    expect(backups(file)).toEqual([]);
  });

  it("rejects non-object structures with exit 2", () => {
    const cases = ["[]", '{"hooks": []}', '{"hooks": {"Stop": {}}}'];
    for (const [i, content] of cases.entries()) {
      const file = path.join(projectDir, `bad${i}.json`);
      fs.writeFileSync(file, content);
      expect(run(["--target", file, "--apply"]).code).toBe(2);
      expect(fs.readFileSync(file, "utf8")).toBe(content);
    }
  });

  it("--uninstall restores foreign-hooks.json semantically", () => {
    const file = copyFixture("foreign-hooks.json");
    const originalData = JSON.parse(fs.readFileSync(file, "utf8"));
    run(["--target", file, "--apply"]);
    const dry = run(["--target", file, "--uninstall"]);
    expect(dry.code).toBe(0);
    expect(countOurs(JSON.parse(fs.readFileSync(file, "utf8"))).Stop).toBe(1);
    const r = run(["--target", file, "--uninstall", "--apply"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(originalData);
  });

  it("--uninstall on already-installed.json leaves only the foreign hook", () => {
    const file = copyFixture("already-installed.json");
    const r = run(["--target", file, "--uninstall", "--apply"]);
    expect(r.code).toBe(0);
    expect(backups(file)).toHaveLength(1);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data).toEqual({
      theme: "dark",
      hooks: { PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "echo foreign-keep" }] }] }
    });
  });

  it("--uninstall without our hooks changes nothing", () => {
    const file = copyFixture("foreign-hooks.json");
    const before = fs.readFileSync(file);
    const r = run(["--target", file, "--uninstall", "--apply"]);
    expect(r.code).toBe(0);
    expect(Buffer.compare(before, fs.readFileSync(file))).toBe(0);
    expect(backups(file)).toEqual([]);
  });

  it("refuses the global settings file without the flag (exit 3)", () => {
    const file = path.join(fakeHome, ".claude", "settings.json");
    fs.writeFileSync(file, "{}\n");
    const r = run(["--target", file, "--apply"]);
    expect(r.code).toBe(3);
    expect(fs.readFileSync(file, "utf8")).toBe("{}\n");
    const other = path.join(fakeHome, ".claude", "settings.local.json");
    expect(run(["--target", other]).code).toBe(3);
  });

  it("still refuses the real home .claude when the home override is set", () => {
    const real = path.join(os.homedir(), ".claude", "settings.json");
    for (const extra of [[], ["--apply"], ["--uninstall", "--apply"]]) {
      const r = run(["--target", real, ...extra]);
      expect(r.code).toBe(3);
      expect(r.out).not.toContain("\"hooks\"");
      expect(r.out).not.toContain("ACHTUNG");
    }
  });

  it("accepts the global file with the flag and warns", () => {
    const file = path.join(fakeHome, ".claude", "settings.json");
    fs.writeFileSync(file, "{}\n");
    const r = run(["--target", file, "--apply", "--i-know-this-is-global"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ACHTUNG");
    expect(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).hooks)).toEqual(EVENTS);
  });

  it("creates a non-existent target in an existing .claude dir without backup", () => {
    const dir = path.join(projectDir, ".claude");
    fs.mkdirSync(dir);
    const file = path.join(dir, "settings.local.json");
    const r = run(["--target", file, "--apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Keine Sicherung");
    expect(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).hooks)).toEqual(EVENTS);
    expect(backups(file)).toEqual([]);
  });

  it("creates the .claude directory when its parent exists, and refuses other missing dirs", () => {
    const file = path.join(projectDir, ".claude", "settings.local.json");
    const dry = run(["--target", file]);
    expect(dry.code).toBe(0);
    expect(fs.existsSync(path.join(projectDir, ".claude"))).toBe(false);
    expect(run(["--target", file, "--apply"]).code).toBe(0);
    expect(fs.existsSync(file)).toBe(true);
    const missing = path.join(projectDir, "nope", "deep", "settings.json");
    expect(run(["--target", missing, "--apply"]).code).toBe(2);
    expect(fs.existsSync(path.join(projectDir, "nope"))).toBe(false);
  });

  it("preserves the file mode", () => {
    const file = copyFixture("foreign-hooks.json");
    fs.chmodSync(file, 0o600);
    run(["--target", file, "--apply"]);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("port from .env", () => {
  function runWithEnv(envText: string): { code: number | null; out: string; err: string } {
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(repo, "hooks"), { recursive: true });
    const copy = path.join(repo, "hooks", "install-hooks.mjs");
    fs.copyFileSync(script, copy);
    fs.writeFileSync(path.join(repo, ".env"), envText);
    const result = spawnSync(process.execPath, [copy], { encoding: "utf8", env: { ...process.env, COCKPIT_INSTALLER_HOME: fakeHome } });
    return { code: result.status, out: result.stdout, err: result.stderr };
  }

  it("ignores an inline comment after COCKPIT_PORT", () => {
    const r = runWithEnv("COCKPIT_PORT=4791 # own port\n");
    expect(r.code).toBe(0);
    expect(r.out).toContain("http://127.0.0.1:4791/hook?src=cockpit");
  });

  it("keeps quoted values and still rejects garbage", () => {
    expect(runWithEnv('COCKPIT_PORT="4792" # quoted\n').out).toContain("127.0.0.1:4792/hook");
    expect(runWithEnv("COCKPIT_PORT=47a1\n").code).toBe(1);
  });
});

describe("statusline mode", () => {
  const command = statuslineCommand;

  it("the generated command bypasses proxies and matches only itself", () => {
    expect(command(4790)).toContain("--noproxy '*'");
    expect(command(4790)).toContain("'http://127.0.0.1:4790/statusline?src=cockpit'");
    const ours = isOurStatusline;
    expect(ours({ type: "command", command: command(4790) })).toBe(true);
    expect(ours({ type: "command", command: command(65535) })).toBe(true);
    // Earlier form without --noproxy is still recognised so it gets upgraded.
    expect(ours({ type: "command", command: command(4790).replace("--noproxy '*' ", "") })).toBe(true);
    expect(ours({ type: "command", command: command(4790) + "; ~/.claude/my-status.sh" })).toBe(false);
    expect(ours({ type: "command", command: "~/.claude/my-status.sh && " + command(4790) })).toBe(false);
    expect(ours({ type: "command", command: command(4790).replace("127.0.0.1", "example.com") })).toBe(false);
    expect(ours({ type: "command", command: command(70000) })).toBe(false);
    expect(ours({ type: "command" })).toBe(false);
  });

  it("prints the snippet without --target and writes nothing", () => {
    const before = fs.readdirSync(projectDir);
    const r = run(["--statusline", "--port", "4795"]);
    expect(r.code).toBe(0);
    const start = r.out.indexOf("{");
    const end = r.out.indexOf("\n}\n", start) + 2;
    expect(JSON.parse(r.out.slice(start, end))).toEqual({ statusLine: { type: "command", command: command(4795) } });
    expect(r.out).toContain("VS-Code-Erweiterung");
    expect(fs.readdirSync(projectDir)).toEqual(before);
  });

  it("documents the mode in the German help", () => {
    const r = run(["--help"]);
    expect(r.out).toContain("--statusline");
    expect(r.out).toContain("4 fremde Statuszeile");
  });

  it("dry run shows a diff and leaves the file byte-identical", () => {
    const file = copyFixture("foreign-hooks.json");
    const before = fs.readFileSync(file);
    const r = run(["--statusline", "--target", file]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('+  "statusLine": {');
    expect(r.out).toContain("Trockenlauf");
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(backups(file)).toEqual([]);
  });

  it("--apply adds only statusLine, keeps hooks and everything else, and makes a backup", () => {
    const file = copyFixture("foreign-hooks.json");
    const original = JSON.parse(fs.readFileSync(file, "utf8"));
    const r = run(["--statusline", "--target", file, "--port", "4790", "--apply"]);
    expect(r.code).toBe(0);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data.statusLine).toEqual({ type: "command", command: command(4790) });
    const { statusLine: _s, ...rest } = data;
    expect(rest).toEqual(original);
    expect(backups(file)).toHaveLength(1);
    expect(countOurs(data)).toEqual(countOurs(original));
  });

  it("a second --apply changes nothing, a port change replaces our entry", () => {
    const file = copyFixture("empty.json");
    run(["--statusline", "--target", file, "--apply"]);
    const again = run(["--statusline", "--target", file, "--apply"]);
    expect(again.out).toContain("bereits eingetragen");
    expect(backups(file)).toHaveLength(1);
    run(["--statusline", "--target", file, "--port", "4799", "--apply"]);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).statusLine.command).toBe(command(4799));
  });

  it("never overwrites a foreign status line (exit 4) and leaves the file unchanged", () => {
    const file = path.join(projectDir, "settings.local.json");
    const text = JSON.stringify({ statusLine: { type: "command", command: "~/.claude/my-status.sh", padding: 1 } }, null, 2) + "\n";
    fs.writeFileSync(file, text);
    for (const args of [["--statusline", "--target", file], ["--statusline", "--target", file, "--apply"]]) {
      const r = run(args);
      expect(r.code).toBe(4);
      expect(r.err).toContain("fremde Statuszeile");
    }
    expect(fs.readFileSync(file, "utf8")).toBe(text);
    expect(backups(file)).toEqual([]);
  });

  it("--uninstall removes only our status line and keeps the hooks", () => {
    const file = copyFixture("foreign-hooks.json");
    const original = JSON.parse(fs.readFileSync(file, "utf8"));
    run(["--target", file, "--apply"]);
    const withHooks = JSON.parse(fs.readFileSync(file, "utf8"));
    run(["--statusline", "--target", file, "--apply"]);
    const r = run(["--statusline", "--target", file, "--uninstall", "--apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Cockpit-Statuszeile entfernt");
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data).toEqual(withHooks);
    expect(stripOurs(data)).toEqual(original);
  });

  it("treats a composite command containing our URL as foreign (install refuses, uninstall keeps it)", () => {
    const file = path.join(projectDir, "settings.local.json");
    const text = JSON.stringify({ statusLine: { type: "command", command: `${command(4790)}; ~/.claude/my-status.sh` } }, null, 2) + "\n";
    fs.writeFileSync(file, text);
    const install = run(["--statusline", "--target", file, "--apply"]);
    expect(install.code).toBe(4);
    expect(install.err).toContain("fremde Statuszeile");
    const uninstall = run(["--statusline", "--target", file, "--uninstall", "--apply"]);
    expect(uninstall.code).toBe(0);
    expect(uninstall.out).toContain("Nichts zu entfernen");
    expect(fs.readFileSync(file, "utf8")).toBe(text);
    expect(backups(file)).toEqual([]);
  });

  it("--uninstall leaves a foreign status line alone", () => {
    const file = path.join(projectDir, "settings.local.json");
    const text = JSON.stringify({ statusLine: { type: "command", command: "echo mine" } }, null, 2) + "\n";
    fs.writeFileSync(file, text);
    const r = run(["--statusline", "--target", file, "--uninstall", "--apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nichts zu entfernen");
    expect(fs.readFileSync(file, "utf8")).toBe(text);
  });

  it("hook --uninstall does not touch our status line", () => {
    const file = copyFixture("empty.json");
    run(["--target", file, "--apply"]);
    run(["--statusline", "--target", file, "--apply"]);
    run(["--target", file, "--uninstall", "--apply"]);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(data.hooks).toBeUndefined();
    expect(data.statusLine.command).toBe(command(4790));
  });

  it("refuses the global settings file without the flag (exit 3)", () => {
    const file = path.join(fakeHome, ".claude", "settings.json");
    fs.writeFileSync(file, "{}\n");
    const r = run(["--statusline", "--target", file, "--apply"]);
    expect(r.code).toBe(3);
    expect(fs.readFileSync(file, "utf8")).toBe("{}\n");
  });
});
