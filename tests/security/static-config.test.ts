import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, extname } from "node:path";

const root = new URL("../..", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(root, p), "utf8");

const sourceDirs = ["server/src", "web/src", "web/index.html", "shared", "simulator", "hooks", "scripts", "Dockerfile", "docker-compose.yml", "vite.config.ts"];
const sourceExt = new Set([".ts", ".tsx", ".mts", ".mjs", ".js", ".css", ".html", ".yml", ".json", ""]);

function listFiles(rel: string): string[] {
  const abs = join(root, rel);
  if (!existsSync(abs)) return [];
  if (statSync(abs).isFile()) return [rel];
  const out: string[] = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const child = join(rel, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(child));
    else if (sourceExt.has(extname(entry.name))) out.push(child);
  }
  return out;
}

const buildTimeOnly = new Set(["scripts/third-party-notices.mjs"]);
const allowedHosts = [/^(?:127\.0\.0\.1|localhost)(?::\d+)?(?::?\$\{.*)?$/, /\.invalid$/, /^0\.0\.0\.0(:\d+)?$/, /^\$\{/];

describe("no external URLs in source", () => {
  it("contains only loopback or .invalid URLs", () => {
    const offenders: string[] = [];
    const urlPattern = /\b(?:https?|wss?):\/\/([^\s"'`<>)\]\/]+)/g;
    for (const file of sourceDirs.flatMap(listFiles)) {
      if (buildTimeOnly.has(file)) continue;
      const text = read(file);
      for (const match of text.matchAll(urlPattern)) {
        const host = match[1] ?? "";
        if (!allowedHosts.some((re) => re.test(host))) offenders.push(`${file}: ${host}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("does not load fonts or scripts from third parties in the page", () => {
    const html = read("web/index.html");
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);
    expect(html).not.toMatch(/@import\s+url\(["']?https?:/i);
  });

  it("never uses dangerouslySetInnerHTML or innerHTML in the web client", () => {
    for (const file of listFiles("web/src")) {
      const text = read(file);
      expect(text, file).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|document\.write/);
    }
  });
});

describe("docker compose hardening", () => {
  const compose = read("docker-compose.yml");
  it("publishes the port on loopback only", () => {
    expect(compose).not.toContain("0.0.0.0");
    const portLines = compose.split("\n").filter((l) => /^\s*-\s*"?[\d$]/.test(l) && l.includes(":4790"));
    expect(portLines.length).toBe(1);
    expect(portLines[0]).toMatch(/-\s*"127\.0\.0\.1:\$\{COCKPIT_PORT:-4790\}:4790"/);
  });
  it("mounts the projects directory read-only and has no docker socket", () => {
    expect(compose).toMatch(/target:\s*\/data\/projects\s*\n\s*read_only:\s*true/);
    expect(compose).not.toMatch(/docker\.sock/);
    expect(compose).not.toMatch(/privileged/);
  });
  it("is hardened", () => {
    expect(compose).toMatch(/^\s{4}read_only:\s*true/m);
    expect(compose).toMatch(/cap_drop:\s*\n\s*-\s*ALL/);
    expect(compose).toMatch(/no-new-privileges:true/);
    expect(compose).toMatch(/mem_limit:/);
    expect(compose).toMatch(/cpus:/);
    expect(compose).toMatch(/user:\s*"1000:1000"/);
    expect(compose).toMatch(/restart:\s*"\$\{COCKPIT_AUTOSTART:\+unless-stopped\}"/);
  });
  it("uses a pinned base image", () => {
    const dockerfile = read("Dockerfile");
    const froms = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map((m) => m[1] ?? "");
    expect(froms.length).toBeGreaterThan(0);
    for (const image of froms) {
      expect(image).toMatch(/^node:\d+\.\d+\.\d+-alpine\d+\.\d+$/);
      expect(image).not.toMatch(/latest/);
    }
    expect(dockerfile).toMatch(/^USER node$/m);
  });
});

describe("repository hygiene", () => {
  it("ignores env, logs and data", () => {
    const gi = read(".gitignore");
    for (const entry of [".env", "*.log", "data/", "sim-data/"]) expect(gi).toContain(entry);
  });
  it("pins exact dependency versions", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [name, version] of Object.entries(all)) {
      if (name.startsWith("@types/")) continue;
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(existsSync(join(root, "package-lock.json"))).toBe(true);
  });
});
