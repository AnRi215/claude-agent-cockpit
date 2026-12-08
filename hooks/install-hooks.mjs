#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EVENTS = ["SubagentStart", "SubagentStop", "PreToolUse", "PostToolUse", "Stop", "SessionEnd", "Notification"];
const NO_MATCHER = new Set(["Stop"]);
const MARKER_PATH = "/hook";
const MARKER_SEARCH = "?src=cockpit";
const STATUSLINE_MARKER = "/statusline?src=cockpit";
const DEFAULT_PORT = 4790;
const TIMEOUT_SECONDS = 2;

class ExitError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const HELP = `Agent Cockpit - Hook-Installer

Aufruf:
  node hooks/install-hooks.mjs                         Nichts ändern, JSON-Snippet und Anleitung ausgeben
  node hooks/install-hooks.mjs --target <datei>        Trockenlauf: Diff anzeigen, nichts schreiben
  node hooks/install-hooks.mjs --target <datei> --apply        Hooks eintragen (mit Sicherung)
  node hooks/install-hooks.mjs --target <datei> --uninstall    Eigene Hooks entfernen (Trockenlauf)
  node hooks/install-hooks.mjs --target <datei> --uninstall --apply
  node hooks/install-hooks.mjs --statusline                      Statuszeile: Snippet ausgeben, nichts ändern
  node hooks/install-hooks.mjs --statusline --target <datei>     Statuszeile: Trockenlauf mit Diff
  node hooks/install-hooks.mjs --statusline --target <datei> --apply
  node hooks/install-hooks.mjs --statusline --target <datei> --uninstall --apply

Optionen:
  --target <pfad>            Einstellungsdatei, empfohlen <projekt>/.claude/settings.local.json
  --port <n>                 Port des Cockpits (Standard 4790, oder COCKPIT_PORT aus .env im Repo-Wurzelverzeichnis)
  --apply                    Änderung wirklich schreiben (ohne --apply nur Diff)
  --dry-run                  Nur Diff anzeigen (Standard bei --target)
  --uninstall                Entfernt genau die Einträge des Cockpits
  --statusline               Statt der Hooks die Statuszeile eintragen (Kontingent-Balken im Cockpit)
  --i-know-this-is-global    Erlaubt Dateien in ~/.claude (nicht empfohlen)
  --help                     Diese Hilfe

Verhalten:
  Eigene Einträge erkennt der Installer an der URL /hook?src=cockpit (beliebiger Host und Port).
  Fremde Hooks und andere Einstellungen bleiben unverändert. Vor dem Schreiben entsteht eine
  Sicherung <datei>.cockpit-backup-<JJJJMMTT-HHMMSS>. Es wird nichts aus dem Netz geladen.

Statuszeile (--statusline):
  Trägt "statusLine" mit einem curl-Einzeiler ein, der die Statuszeilen-Daten von Claude Code an
  /statusline?src=cockpit schickt und die Antwort des Cockpits als Statuszeile zeigt. Läuft das
  Cockpit nicht, bleibt die Zeile leer; Claude Code arbeitet normal weiter. Eine fremde, schon
  vorhandene Statuszeile wird nie überschrieben (Exit-Code 4). --uninstall entfernt nur die eigene.
  Als eigene gilt nur genau der Befehl, den der Installer schreibt; ein zusammengesetzter Befehl
  mit derselben URL gilt als fremd. curl umgeht mit --noproxy '*' jeden eingestellten Proxy.
  Nur Claude Code im Terminal führt die Statuszeile aus, die VS-Code-Erweiterung nicht.

Exit-Codes:
  0 in Ordnung oder keine Änderung, 1 falsche Verwendung, 2 Datei nicht lesbar oder ungültig,
  3 globale Datei ohne --i-know-this-is-global verweigert, 4 fremde Statuszeile vorhanden.
`;

function parseArgs(argv) {
  const opts = { target: null, port: null, apply: false, dryRun: false, uninstall: false, global: false, help: false, statusline: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--apply") opts.apply = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--uninstall") opts.uninstall = true;
    else if (arg === "--statusline") opts.statusline = true;
    else if (arg === "--i-know-this-is-global") opts.global = true;
    else if (arg === "--target" || arg === "--port") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new ExitError(1, `Fehler: ${arg} braucht einen Wert.`);
      i++;
      if (arg === "--target") opts.target = value;
      else opts.port = value;
    } else if (arg.startsWith("--target=")) opts.target = arg.slice(9);
    else if (arg.startsWith("--port=")) opts.port = arg.slice(7);
    else throw new ExitError(1, `Fehler: Unbekanntes Argument "${arg}". Siehe --help.`);
  }
  return opts;
}

function parsePort(value, source) {
  if (!/^\d+$/.test(String(value).trim())) throw new ExitError(1, `Fehler: Ungültiger Port "${value}" (${source}).`);
  const n = Number(value);
  if (n < 1 || n > 65535) throw new ExitError(1, `Fehler: Port ${n} liegt außerhalb von 1 bis 65535 (${source}).`);
  return n;
}

function readEnvPort() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let text;
  try {
    text = fs.readFileSync(path.join(root, ".env"), "utf8");
  } catch {
    return null;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?COCKPIT_PORT\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const quoted = /^(['"])(.*?)\1(?:\s+#.*)?$/.exec(m[1]);
    if (quoted) return quoted[2];
    return m[1].replace(/(?:^|\s+)#.*$/, "");
  }
  return null;
}

function resolvePort(opts) {
  if (opts.port !== null) return parsePort(opts.port, "--port");
  const envValue = readEnvPort();
  if (envValue !== null && envValue !== "") return parsePort(envValue, ".env COCKPIT_PORT");
  return DEFAULT_PORT;
}

function hookUrl(port) {
  return `http://127.0.0.1:${port}${MARKER_PATH}${MARKER_SEARCH}`;
}

function desiredHook(port) {
  return { type: "http", url: hookUrl(port), timeout: TIMEOUT_SECONDS, onFailure: "continue" };
}

function desiredGroup(event, port) {
  const hooks = [desiredHook(port)];
  return NO_MATCHER.has(event) ? { hooks } : { matcher: "*", hooks };
}

// --noproxy '*': curl honours http_proxy/ALL_PROXY even for 127.0.0.1, so without it the
// status line JSON (cwd, transcript path, session id, cost) could be sent to a proxy.
// Single quotes keep the * literal in zsh, bash and Git Bash on Windows.
export function statuslineCommand(port) {
  return `curl -s -m 1 --noproxy '*' -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:${port}${STATUSLINE_MARKER}' || true`;
}

// Exactly the forms this installer writes (current, and the earlier one without --noproxy),
// with any valid port. A composite command that merely contains our URL is foreign.
const OUR_STATUSLINE_RE =
  /^curl -s -m 1 (?:--noproxy '\*' )?-X POST -H 'Content-Type: application\/json' --data-binary @- 'http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/statusline\?src=cockpit' \|\| true$/;

function desiredStatusline(port) {
  return { type: "command", command: statuslineCommand(port) };
}

export function isOurStatusline(value) {
  if (!isObject(value) || typeof value.command !== "string") return false;
  const m = OUR_STATUSLINE_RE.exec(value.command);
  return m !== null && Number(m[1]) <= 65535;
}

function installStatusline(data, port) {
  const wanted = desiredStatusline(port);
  const current = data.statusLine;
  if (current !== undefined && current !== null) {
    if (!isOurStatusline(current)) {
      throw new ExitError(
        4,
        'Verweigert: In dieser Datei steht bereits eine fremde Statuszeile ("statusLine"). Sie wird nicht überschrieben. Es wurde nichts geändert.\nWer die Cockpit-Statuszeile will, entfernt die vorhandene zuerst selbst oder nimmt eine andere Einstellungsdatei.'
      );
    }
    if (sameJson(current, wanted)) return false;
  }
  data.statusLine = wanted;
  return true;
}

function uninstallStatusline(data) {
  if (!isOurStatusline(data.statusLine)) return false;
  delete data.statusLine;
  return true;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isOurs(hook) {
  if (!isObject(hook) || typeof hook.url !== "string") return false;
  try {
    const u = new URL(hook.url);
    return u.pathname === MARKER_PATH && u.search === MARKER_SEARCH;
  } catch {
    return false;
  }
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function installInto(data, port) {
  const before = JSON.stringify(data);
  if (!isObject(data.hooks)) {
    if ("hooks" in data) throw new ExitError(2, 'Fehler: "hooks" ist kein Objekt. Datei bleibt unverändert.');
    data.hooks = {};
  }
  for (const event of EVENTS) {
    if (event in data.hooks && !Array.isArray(data.hooks[event])) {
      throw new ExitError(2, `Fehler: "hooks.${event}" ist keine Liste. Datei bleibt unverändert.`);
    }
  }
  for (const event of EVENTS) {
    const wanted = desiredGroup(event, port);
    if (!(event in data.hooks)) {
      data.hooks[event] = [wanted];
      continue;
    }
    const groups = data.hooks[event];
    let placed = null;
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi];
      if (!isObject(group) || !Array.isArray(group.hooks) || !group.hooks.some(isOurs)) continue;
      const onlyOurs = group.hooks.length === 1 && Object.keys(group).every((k) => k === "matcher" || k === "hooks");
      if (onlyOurs) {
        groups[gi] = wanted;
      } else {
        group.hooks[group.hooks.findIndex(isOurs)] = wanted.hooks[0];
      }
      placed = wanted.hooks[0];
      break;
    }
    if (placed === null) {
      groups.push(wanted);
      continue;
    }
    for (let gi = groups.length - 1; gi >= 0; gi--) {
      const group = groups[gi];
      if (!isObject(group) || !Array.isArray(group.hooks)) continue;
      if (!group.hooks.some((h) => isOurs(h) && h !== placed)) continue;
      group.hooks = group.hooks.filter((h) => !isOurs(h) || h === placed);
      if (group.hooks.length === 0) groups.splice(gi, 1);
    }
  }
  return JSON.stringify(data) !== before;
}

function uninstallFrom(data) {
  if (!isObject(data.hooks)) return false;
  let changed = false;
  for (const event of Object.keys(data.hooks)) {
    const groups = data.hooks[event];
    if (!Array.isArray(groups)) continue;
    let eventChanged = false;
    const kept = [];
    for (const group of groups) {
      if (isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs)) {
        group.hooks = group.hooks.filter((h) => !isOurs(h));
        eventChanged = true;
        if (group.hooks.length === 0) continue;
      }
      kept.push(group);
    }
    if (eventChanged) {
      changed = true;
      if (kept.length === 0) delete data.hooks[event];
      else data.hooks[event] = kept;
    }
  }
  if (changed && Object.keys(data.hooks).length === 0) delete data.hooks;
  return changed;
}

function detectIndent(text) {
  const m = /^(\t+| +)\S/m.exec(text.replace(/^[^\n]*\n/, ""));
  if (!m) return 2;
  if (m[1][0] === "\t") return "\t";
  return m[1].length <= 2 ? 2 : m[1].length === 4 ? 4 : m[1].length;
}

function serialize(data, original) {
  let indent = 2;
  let eol = "\n";
  let trailing = true;
  let bom = "";
  if (original !== null && original.trim() !== "") {
    bom = original.startsWith("﻿") ? "﻿" : "";
    const body = bom ? original.slice(1) : original;
    indent = detectIndent(body);
    eol = body.includes("\r\n") ? "\r\n" : "\n";
    trailing = /\n$/.test(body);
  }
  let out = JSON.stringify(data, null, indent);
  if (eol === "\r\n") out = out.replace(/\n/g, "\r\n");
  return bom + out + (trailing ? eol : "");
}

function lineDiff(a, b) {
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push([" ", a[i]]);
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push(["-", a[i++]]);
    } else {
      ops.push(["+", b[j++]]);
    }
  }
  while (i < n) ops.push(["-", a[i++]]);
  while (j < m) ops.push(["+", b[j++]]);
  return ops;
}

function splitLines(text) {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.map((l) => l.replace(/\r$/, ""));
}

function unifiedDiff(oldText, newText, label) {
  const ops = lineDiff(splitLines(oldText), splitLines(newText));
  const context = 3;
  const changeIdx = [];
  ops.forEach((op, idx) => {
    if (op[0] !== " ") changeIdx.push(idx);
  });
  if (changeIdx.length === 0) return "";
  const ranges = [];
  for (const idx of changeIdx) {
    const start = Math.max(0, idx - context);
    const end = Math.min(ops.length - 1, idx + context);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) last[1] = end;
    else ranges.push([start, end]);
  }
  const lines = [`--- ${label} (aktuell)`, `+++ ${label} (neu)`];
  for (const [start, end] of ranges) {
    let oldLine = 1;
    let newLine = 1;
    for (let k = 0; k < start; k++) {
      if (ops[k][0] !== "+") oldLine++;
      if (ops[k][0] !== "-") newLine++;
    }
    let oldCount = 0;
    let newCount = 0;
    const body = [];
    for (let k = start; k <= end; k++) {
      const [kind, text] = ops[k];
      if (kind !== "+") oldCount++;
      if (kind !== "-") newCount++;
      body.push(kind + text);
    }
    lines.push(`@@ -${oldCount === 0 ? oldLine - 1 : oldLine},${oldCount} +${newCount === 0 ? newLine - 1 : newLine},${newCount} @@`);
    lines.push(...body);
  }
  return lines.join("\n");
}

function realpathLoose(p) {
  const resolved = path.resolve(p);
  const tail = [];
  let current = resolved;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isGlobalTarget(target) {
  const homes = [os.homedir()];
  if (process.env.COCKPIT_INSTALLER_HOME) homes.push(process.env.COCKPIT_INSTALLER_HOME);
  const resolved = realpathLoose(target);
  const fold = process.platform === "darwin" || process.platform === "win32" ? (s) => s.toLowerCase() : (s) => s;
  return homes.some((home) => fold(path.dirname(resolved)) === fold(realpathLoose(path.join(home, ".claude"))));
}

function stamp(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function makeBackup(file) {
  const base = `${file}.cockpit-backup-${stamp(new Date())}`;
  for (let n = 0; n < 1000; n++) {
    const candidate = n === 0 ? base : `${base}-${n}`;
    try {
      fs.copyFileSync(file, candidate, fs.constants.COPYFILE_EXCL);
      return candidate;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
  }
  throw new ExitError(2, "Fehler: Keine freie Sicherungsdatei gefunden.");
}

function writeAtomic(file, content, mode) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.cockpit-tmp-${process.pid}`);
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: mode ?? 0o644 });
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}

function printSnippet(port) {
  const hooks = {};
  for (const event of EVENTS) hooks[event] = [desiredGroup(event, port)];
  const snippet = JSON.stringify({ hooks }, null, 2);
  console.log(`Agent Cockpit - Hook-Installer (es wurde nichts geändert)

Die Hooks sind optional. Das Dashboard funktioniert auch ohne sie, mit Hooks erscheinen Aktionen schneller.
Folgendes JSON-Snippet trägt die sieben Events beim Cockpit auf Port ${port} ein:

${snippet}

Wohin damit:
  Empfohlen: <projekt>/.claude/settings.local.json (nur für dieses Projekt, nicht im Git).
  Nicht empfohlen: die globale Datei ~/.claude/settings.json. Der Installer verweigert sie ohne --i-know-this-is-global.

Automatisch eintragen (erst Trockenlauf mit Diff, dann schreiben):
  node hooks/install-hooks.mjs --target <projekt>/.claude/settings.local.json --port ${port}
  node hooks/install-hooks.mjs --target <projekt>/.claude/settings.local.json --port ${port} --apply

Entfernen:
  node hooks/install-hooks.mjs --target <projekt>/.claude/settings.local.json --uninstall --apply

Alle Optionen: node hooks/install-hooks.mjs --help`);
}

function printStatuslineSnippet(port) {
  const snippet = JSON.stringify({ statusLine: desiredStatusline(port) }, null, 2);
  console.log(`Agent Cockpit - Statuszeile (es wurde nichts geändert)

Die Statuszeile ist optional. Mit ihr zeigt das Cockpit das Abo-Kontingent (5-Stunden- und Wochenfenster)
als Balken. Claude Code schickt die Statuszeilen-Daten per curl an das Cockpit auf Port ${port}; es geht
nichts ins Internet. Läuft das Cockpit nicht, bleibt die Statuszeile leer.

${snippet}

Hinweise:
  Nur Claude Code im Terminal führt die Statuszeile aus, die VS-Code-Erweiterung nicht.
  Kontingent-Werte liefert Claude Code nur für Claude.ai-Abos (Pro/Max) und erst nach der ersten Antwort.
  Unter Windows läuft die Statuszeile über Git Bash, curl ist dort vorhanden.

Automatisch eintragen (erst Trockenlauf mit Diff, dann schreiben):
  node hooks/install-hooks.mjs --statusline --target <projekt>/.claude/settings.local.json --port ${port}
  node hooks/install-hooks.mjs --statusline --target <projekt>/.claude/settings.local.json --port ${port} --apply

Entfernen:
  node hooks/install-hooks.mjs --statusline --target <projekt>/.claude/settings.local.json --uninstall --apply`);
}

function readTarget(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    if (err.code === "ENOENT") return { exists: false, text: null, mode: undefined };
    throw new ExitError(2, `Fehler: Datei ${file} ist nicht lesbar (${err.code}).`);
  }
  if (!stat.isFile()) throw new ExitError(2, `Fehler: ${file} ist keine reguläre Datei.`);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new ExitError(2, `Fehler: Datei ${file} ist nicht lesbar (${err.code}).`);
  }
  return { exists: true, text, mode: stat.mode & 0o7777 };
}

function parseSettings(text, file) {
  if (text === null || text.trim() === "") return {};
  let data;
  try {
    data = JSON.parse(text.startsWith("﻿") ? text.slice(1) : text);
  } catch (err) {
    throw new ExitError(
      2,
      `Fehler: ${file} ist kein gültiges JSON (${err.message}). Kommentare im JSON werden nicht unterstützt. Es wurde nichts geändert.`
    );
  }
  if (!isObject(data)) throw new ExitError(2, `Fehler: Die Wurzel von ${file} ist kein JSON-Objekt. Es wurde nichts geändert.`);
  if ("hooks" in data && !isObject(data.hooks)) throw new ExitError(2, `Fehler: "hooks" in ${file} ist kein Objekt. Es wurde nichts geändert.`);
  if (isObject(data.hooks)) {
    for (const [event, value] of Object.entries(data.hooks)) {
      if (!Array.isArray(value)) throw new ExitError(2, `Fehler: "hooks.${event}" in ${file} ist keine Liste. Es wurde nichts geändert.`);
    }
  }
  return data;
}

function run(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  if (opts.apply && opts.dryRun) throw new ExitError(1, "Fehler: --apply und --dry-run schließen sich aus.");
  const port = resolvePort(opts);
  if (opts.target === null) {
    if (opts.apply || opts.uninstall) throw new ExitError(1, "Fehler: --apply und --uninstall brauchen --target <pfad>. Ohne --target wird nie geschrieben.");
    if (opts.statusline) printStatuslineSnippet(port);
    else printSnippet(port);
    return 0;
  }

  const target = path.resolve(opts.target);
  if (isGlobalTarget(target)) {
    if (!opts.global) {
      throw new ExitError(
        3,
        `Verweigert: ${target} liegt im globalen Verzeichnis ~/.claude. Das wirkt auf alle Projekte und wird nicht empfohlen.\nEmpfohlen: <projekt>/.claude/settings.local.json. Wenn du es wirklich willst, ergänze --i-know-this-is-global.`
      );
    }
    console.log("ACHTUNG: GLOBALE EINSTELLUNGEN. Diese Datei wirkt auf ALLE Claude-Code-Projekte und Sessions dieses Benutzers.");
    console.log("Empfohlen ist stattdessen <projekt>/.claude/settings.local.json.\n");
  }

  let file = target;
  try {
    file = fs.realpathSync(target);
  } catch {}
  const { exists, text, mode } = readTarget(file);
  const data = parseSettings(text, file);

  let createDir = null;
  if (!exists) {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) {
      if (path.basename(dir) === ".claude" && fs.existsSync(path.dirname(dir))) createDir = dir;
      else throw new ExitError(2, `Fehler: Das Verzeichnis ${dir} existiert nicht. Es wird nicht angelegt.`);
    }
  }

  let changed;
  if (opts.statusline) changed = opts.uninstall ? uninstallStatusline(data) : installStatusline(data, port);
  else if (opts.uninstall) changed = uninstallFrom(data);
  else changed = installInto(data, port);

  if (!changed) {
    if (opts.statusline) {
      console.log(opts.uninstall ? "Nichts zu entfernen: keine Cockpit-Statuszeile gefunden. Es wurde nichts geändert." : `Cockpit-Statuszeile ist bereits eingetragen (Port ${port}). Es wurde nichts geändert.`);
    } else {
      console.log(opts.uninstall ? "Nichts zu entfernen: keine Cockpit-Hooks gefunden. Es wurde nichts geändert." : `Cockpit-Hooks sind bereits installiert (Port ${port}). Es wurde nichts geändert.`);
    }
    return 0;
  }

  const newText = serialize(data, text);
  if (!exists) {
    console.log(`Die Datei ${file} existiert nicht und wird neu angelegt.`);
    if (createDir) console.log(`Das Verzeichnis ${createDir} existiert nicht und wird angelegt.`);
  }
  const diff = unifiedDiff(text ?? "", newText, file);
  console.log(diff === "" ? "(Inhalt semantisch geändert, Zeilen-Diff leer)" : diff);

  if (!opts.apply) {
    console.log("\nTrockenlauf: Es wurde nichts geschrieben. Zum Schreiben --apply ergänzen.");
    return 0;
  }

  if (createDir) fs.mkdirSync(createDir);
  if (exists) {
    const backup = makeBackup(file);
    console.log(`\nSicherung angelegt: ${backup}`);
  } else {
    console.log("\nKeine Sicherung nötig, die Datei existierte nicht.");
  }
  writeAtomic(file, newText, mode);
  if (opts.statusline) {
    console.log(opts.uninstall ? `Cockpit-Statuszeile entfernt aus ${file}.` : `Cockpit-Statuszeile eingetragen in ${file}.`);
    if (!opts.uninstall) {
      console.log("\nHinweis: Nur Claude Code im Terminal führt die Statuszeile aus, die VS-Code-Erweiterung nicht.");
      console.log("Kontingent-Werte gibt es nur für Claude.ai-Abos (Pro/Max) und erst nach der ersten Antwort.");
      console.log(`Prüfen, ob Daten ankommen: curl -s http://127.0.0.1:${port}/api/debug (statuslineReceived)`);
    }
    return 0;
  }
  console.log(opts.uninstall ? `Cockpit-Hooks entfernt aus ${file}.` : `Cockpit-Hooks eingetragen in ${file}.`);
  if (!opts.uninstall) {
    console.log("\nHinweis: Eine laufende Claude-Code-Session übernimmt die Änderung in der Regel automatisch.");
    console.log("Falls nicht, starte eine neue Session.");
    console.log(`Prüfen, ob Hooks ankommen: curl -s http://127.0.0.1:${port}/api/debug`);
  }
  return 0;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    if (err instanceof ExitError) {
      console.error(err.message);
      process.exitCode = err.code;
    } else {
      console.error(`Unerwarteter Fehler: ${err && err.message ? err.message : err}`);
      process.exitCode = 2;
    }
  }
}
