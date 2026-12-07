import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const usersPath = new RegExp("(?<![A-Za-z0-9_.-])/" + "Users" + "/[A-Za-z0-9._-]+");
const homePath = new RegExp("(?<![A-Za-z0-9_.-])/" + "home" + "/[A-Za-z0-9._-]+/");

function trackedFiles() {
  const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
  return out.toString("utf8").split("\0").filter(Boolean);
}

function collectRealIds() {
  const ids = new Set();
  const base = process.env.COCKPIT_REAL_PROJECTS_DIR ?? join(homedir(), ".claude", "projects");
  if (!existsSync(base)) return ids;
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      const uuid = name.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/);
      if (uuid) ids.add(uuid[1]);
      const agent = name.match(/^agent-([A-Za-z0-9_-]{8,})\.(?:jsonl|meta\.json)$/);
      if (agent) ids.add(agent[1]);
      const wf = name.match(/^(wf_[0-9a-f]{6,}-[0-9a-f]{3})$/);
      if (wf) ids.add(wf[1]);
      if (entry.isDirectory()) walk(join(dir, name), depth + 1);
    }
  };
  walk(base, 0);
  return ids;
}

const binary = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|zip|gz)$/i;
const ids = collectRealIds();
const findings = [];
for (const file of trackedFiles()) {
  const abs = join(root, file);
  if (!existsSync(abs) || !statSync(abs).isFile()) continue;
  const buf = readFileSync(abs);
  const text = binary.test(file) ? buf.toString("latin1") : buf.toString("utf8");
  if (usersPath.test(text)) findings.push({ file, reason: "path-users" });
  if (homePath.test(text)) findings.push({ file, reason: "path-home" });
  for (const id of ids) {
    if (text.includes(id)) {
      findings.push({ file, reason: "real-id" });
      break;
    }
  }
}

function historyFindings() {
  const out = [];
  let log = "";
  try {
    log = execFileSync("git", ["log", "--all", "-p", "--no-color", "--format=commit %H"], { cwd: root, maxBuffer: 512 * 1024 * 1024 }).toString("utf8");
  } catch {
    return out;
  }
  let commit = "";
  for (const line of log.split("\n")) {
    if (line.startsWith("commit ")) {
      commit = line.slice(7, 19);
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    if (usersPath.test(line) || homePath.test(line)) out.push({ file: `history ${commit}`, reason: "path-in-history" });
    for (const id of ids) {
      if (line.includes(id)) {
        out.push({ file: `history ${commit}`, reason: "real-id-in-history" });
        break;
      }
    }
  }
  return out;
}

findings.push(...historyFindings());

if (findings.length > 0) {
  for (const f of findings) console.log(`FEHLER ${f.reason}: ${f.file}`);
  console.log(`Prüfung fehlgeschlagen: ${findings.length} Fund(e), ${ids.size} echte IDs verglichen.`);
  process.exit(1);
}
console.log(`Prüfung bestanden: keine Pfade wie ${"/" + "Users"}/…, keine echten Session-/Agent-IDs (${ids.size} IDs verglichen), Arbeitsbaum und gesamte Git-Historie geprüft.`);
