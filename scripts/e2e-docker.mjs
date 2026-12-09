import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIM_DIR = path.join(ROOT, "sim-data");
const ORIGIN = "http://127.0.0.1:4790";
const NAME = "agent-cockpit";
const failures = [];
const numbers = {};

function sh(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

function check(ok, message) {
  if (!ok) failures.push(message);
  console.log(`${ok ? "OK    " : "FEHLER"} ${message}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function findJsonl(dir) {
  if (!fs.existsSync(dir)) return false;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() ? findJsonl(p) : e.name.endsWith(".jsonl")) return true;
  }
  return false;
}

function inspectContainer() {
  const r = sh("docker", ["inspect", NAME]);
  if (r.code !== 0) return null;
  try {
    return JSON.parse(r.out)[0];
  } catch {
    return null;
  }
}

async function main() {
  const before = inspectContainer();
  const wasRunning = Boolean(before?.State?.Running);
  const originalMount = (before?.Mounts ?? []).find((m) => m.Destination === "/data/projects")?.Source ?? null;
  console.log(`Container ${NAME} lief vorher: ${wasRunning ? "ja" : "nein"}`);

  fs.rmSync(SIM_DIR, { recursive: true, force: true });
  const sim = spawn(process.execPath, [path.join(ROOT, "simulator/run.mjs"), "--scenario", "team", "--target", SIM_DIR, "--speed", "2"], { cwd: ROOT, stdio: "ignore" });
  let browser = null;
  try {
    const simDeadline = Date.now() + 20_000;
    while (!findJsonl(SIM_DIR)) {
      if (Date.now() > simDeadline) throw new Error("Simulator hat keine Datei geschrieben");
      await sleep(100);
    }
    check(true, "Simulator schreibt nach ./sim-data");

    const up = sh("docker", ["compose", "up", "-d", "--build", "--force-recreate"], { COCKPIT_PROJECTS_DIR: SIM_DIR });
    check(up.code === 0, "docker compose up -d --build --force-recreate");
    if (up.code !== 0) console.log(up.out.split("\n").slice(-15).join("\n"));

    const healthStart = Date.now();
    let healthy = false;
    while (Date.now() - healthStart < 60_000) {
      try {
        const res = await fetch(`${ORIGIN}/api/health`);
        if (res.status === 200) {
          healthy = true;
          break;
        }
      } catch {
        await sleep(300);
      }
      await sleep(200);
    }
    numbers.healthMs = Date.now() - healthStart;
    check(healthy, `/api/health liefert 200 nach ${numbers.healthMs} ms`);
    if (!healthy) throw new Error("Container nicht gesund");

    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch({ channel: "chromium" });
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const requests = [];
    page.on("request", (r) => requests.push(r.url()));
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));

    const t0 = Date.now();
    await page.goto(ORIGIN);
    await page.locator('[data-testid="agent-tile"]').first().waitFor({ state: "visible", timeout: 15_000 });
    numbers.timeToTilesMs = Date.now() - t0;
    check(numbers.timeToTilesMs < 5000, `Kacheln sichtbar nach ${numbers.timeToTilesMs} ms (Grenze 5000 ms)`);
    numbers.tiles = await page.locator('[data-testid="agent-tile"]').count();
    check(await page.locator('[data-testid="master-tile"]').isVisible(), `Master sichtbar, ${numbers.tiles} Kacheln`);
    await page.waitForTimeout(3000);
    check(pageErrors.length === 0, "keine JavaScript-Fehler im Browser");
    const bad = requests.filter((u) => !u.startsWith(ORIGIN));
    numbers.requests = requests.length;
    check(bad.length === 0 && requests.length > 0, `alle ${requests.length} Browser-Requests same-origin${bad.length ? `: ${bad.join(", ")}` : ""}`);
    await context.close();

    const port = sh("docker", ["port", NAME]);
    const portLines = port.out.split("\n").filter(Boolean);
    check(portLines.length > 0 && portLines.every((l) => l.includes("127.0.0.1:4790") && !l.includes("0.0.0.0") && !l.includes("[::]")), `docker port nur Loopback: ${portLines.join(" | ")}`);
    const info = inspectContainer();
    check(info?.HostConfig?.ReadonlyRootfs === true, "ReadonlyRootfs true");
    check((info?.HostConfig?.CapDrop ?? []).map((c) => String(c).toUpperCase()).includes("ALL"), "CapDrop ALL");
    check(info?.Config?.User === "1000:1000", `User ${info?.Config?.User}`);
    const mount = (info?.Mounts ?? []).find((m) => m.Destination === "/data/projects");
    check(Boolean(mount) && mount.RW === false, `Mount /data/projects RW=${mount?.RW}`);
    check(info?.HostConfig?.Privileged !== true, "nicht privilegiert");
  } catch (error) {
    check(false, `Abbruch: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    sim.kill("SIGTERM");
    await sleep(500);
    if (sim.exitCode === null) sim.kill("SIGKILL");
    if (wasRunning) {
      const env = originalMount ? { COCKPIT_PROJECTS_DIR: originalMount } : {};
      const r = sh("docker", ["compose", "up", "-d", "--force-recreate"], env);
      check(r.code === 0, "Container wiederhergestellt (vorheriger Zustand)");
    } else {
      const r = sh("docker", ["compose", "down"]);
      check(r.code === 0, "docker compose down (Container lief vorher nicht)");
    }
  }

  console.log("");
  console.log("Zusammenfassung Ende-zu-Ende (Docker)");
  console.log(`  Gesundheit nach:      ${numbers.healthMs ?? "-"} ms`);
  console.log(`  Kacheln nach:         ${numbers.timeToTilesMs ?? "-"} ms (${numbers.tiles ?? 0} Kacheln, Grenze 5000 ms)`);
  console.log(`  Browser-Requests:     ${numbers.requests ?? "-"}, alle same-origin: ${failures.some((f) => f.includes("same-origin")) ? "nein" : "ja"}`);
  console.log(`  Fehlgeschlagen:       ${failures.length}`);
  if (failures.length > 0) {
    for (const f of failures) console.log(`   - ${f}`);
    process.exit(1);
  }
  console.log("  Ergebnis:             bestanden");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
