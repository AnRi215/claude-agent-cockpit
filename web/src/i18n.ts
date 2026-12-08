import { useCallback, useSyncExternalStore } from "react";

export type Lang = "de" | "en";

export const LANGS: readonly Lang[] = ["de", "en"];
export const LANG_KEY = "cockpit.lang";

const de = {
  "app.connecting": "Verbinde …",
  "app.noAgents": "Noch keine Agents in dieser Session",
  "app.allMinimized": "Alle {n} aktiven Agents sind minimiert – die Reiter stehen am rechten Rand.",
  "app.noActive": "Keine aktiven Agents.",
  "app.exitFullscreen": "esc Vollbild beenden",

  "empty.noSession": "Noch keine Session",
  "empty.step1": "Optional: Hooks einrichten –",
  "empty.step1b": "(zeigt nur an, ändert nichts)",
  "empty.step2": "In VS Code eine Claude-Code-Session starten",
  "empty.step3": "Diese Seite aktualisiert sich von selbst",
  "missing.title": "Session nicht gefunden",
  "missing.text": "Die gewählte Session gibt es nicht (mehr). Sie erscheint hier, sobald sie wieder da ist.",
  "missing.auto": "Zurück zu Automatisch",
  "source.title": "✕ Quelle nicht lesbar",
  "source.missing": "Verzeichnis nicht gefunden",
  "source.unreadable": "Keine Leserechte",
  "source.empty": "Verzeichnis ist leer – noch keine Claude-Code-Sessions",
  "source.other": "Quelle nicht lesbar",

  "header.selection": "Auswahl",
  "header.project": "Projekt",
  "header.allProjects": "Alle Projekte",
  "header.session": "Session",
  "header.auto": "Automatisch",
  "header.autoPicked": "Automatisch gewählt: {label}",
  "header.pickSession": "Session wählen",
  "header.lastEvent": "Letztes Ereignis",
  "header.noEvent": "Noch kein Ereignis",
  "header.active": "aktiv",
  "header.done": "fertig",
  "header.failed": "Fehler",
  "header.unknown": "unklar",
  "header.failedTitle": "{n} Fehler: gescheiterte Agents und Tasks",
  "header.toolbar": "Ansicht",
  "header.keyHint": "{label} (Taste {key})",
  "header.view": "farbe",
  "header.mode": "modus",
  "header.mode1": "Modus: Standard",
  "header.mode2": "Modus: 2 Zeilen",
  "header.mode3": "Modus: 3 Zeilen",
  "header.modeLocked": "Erst bei mehr Agents",
  "header.colorAuto": "Farbe: Auto (wie das System)",
  "header.colorDark": "Farbe: dunkel",
  "header.colorLight": "Farbe: hell",
  "header.fullscreen": "vollbild",
  "header.fullscreenLabel": "Vollbild",
  "header.feed": "füttern",
  "header.help": "hilfe",
  "header.helpLabel": "Hilfe",

  "usage.tokens": "{n} tok",
  "usage.sessionTitle": "Token dieser Session (Master und alle Agents): {total}",
  "usage.agentTitle": "Token dieses Agents: {total}",
  "usage.breakdown": "Eingabe {input} · Ausgabe {output} · Cache gelesen {cacheRead} · Cache geschrieben {cacheWrite}",
  "usage.sessionLabel": "Token der Session",
  "quota.label": "Kontingent",
  "quota.fiveHour": "5h",
  "quota.sevenDay": "Woche",
  "quota.fiveHourName": "5-Stunden-Fenster",
  "quota.sevenDayName": "Wochenfenster",
  "quota.title": "{name}: {pct} % verbraucht · Reset {reset}",
  "quota.stale": "Stand: {ago}",
  "quota.source": "Quelle: Statuszeile von Claude Code im Terminal",
  "quota.setupHint": "Kontingent-Balken fehlen: Statuszeile einrichten, siehe Hilfe (h)",

  "key.onlyActive": "Nur aktive Agents",
  "key.collapseAll": "Alle zuklappen",
  "key.toggleMaster": "Master minimieren",
  "key.noAnim": "Animationen aus",
  "key.light": "Farbe: Auto / dunkel / hell",
  "key.view": "Modus: 1 / 2 / 3 Zeilen",
  "key.export": "Session exportieren",
  "key.fullscreen": "Vollbild",
  "key.help": "Diese Hilfe",
  "key.pets": "Pets ein / aus",
  "key.feed": "Clawds füttern",
  "key.close": "Schließen",
  "key.row": "Reihe blättern",
  "key.pageKeys": "Bild ↑↓",
  "key.page": "Seitenweise",
  "key.move": "Spalte verschieben",

  "help.title": "Hilfe",
  "help.close": "Hilfe schließen",
  "help.closeTitle": "Schließen (Escape)",
  "help.content": "Hilfe-Inhalt",
  "help.lang": "Sprache",
  "help.roles": "Rollen und Farben",
  "help.status": "Status",
  "help.stream": "Textstrom",
  "help.controls": "Bedienung",
  "help.keys": "Shortcuts",
  "help.role.master": "Hauptsitzung, links in voller Höhe",
  "help.role.agent": "Sub-Agent, vom Master gestartet",
  "help.role.worker": "Agent aus einem Workflow",
  "help.role.explore": "Such-Agent",
  "help.role.plan": "Planungs-Agent",
  "help.role.task": "Hintergrund-Befehl",
  "help.st.running": "aktiv oder Tool läuft",
  "help.st.waiting": "still, nicht beendet",
  "help.st.queued": "noch keine Ausgabe",
  "help.st.done": "Ende gemeldet",
  "help.st.failed": "Fehler oder Abbruch",
  "help.st.unknown": "lange still, kein Ende",
  "help.fail.label": "Fehler",
  "help.fail.text": "Zähler oben, mit Tasks",
  "help.sample.text": "Ich passe `accent` in web/src/theme.ts an.",
  "help.lg.text": "Text des Agents",
  "help.lg.done": "Tool fertig",
  "help.lg.error": "Fehler",
  "help.lg.active": "läuft",
  "help.lg.result": "Ergebnis des Tools",
  "help.lg.diff": "Diff: neu / entfernt",
  "help.lg.path": "pfad/datei.ts",
  "help.lg.bash": "Shell-Befehle in Pink",
  "help.ctl.pin": "Anheften neben Master, nochmal: lösen",
  "help.ctl.min": "Minimieren zum Reiter im rechten Dock",
  "help.ctl.close": "Schließen, zurück zur Karteikarte",
  "help.ctl.card": "Karte",
  "help.ctl.cardText": "Beendet, Klick öffnet die Spalte",
  "help.ctl.stack": "Stapel",
  "help.ctl.more": "+N weitere Agents",
  "help.ctl.moreText": "klappt auf",
  "help.ctl.drag": "Ziehen",
  "help.ctl.dragText": "Chip/Titel: sortieren, anheften, lösen",
  "help.ctl.row": "Reihe",
  "help.ctl.rowText": "◀ ▶, ←/→, Umschalt+Mausrad blättern",
  "help.ctl.task": "Klick zeigt Befehl, Status, Dauer",
  "help.viewNote": "wirkt nur, wenn nicht alle Agents nebeneinander passen.",
  "help.auto": "Session mit der jüngsten getippten Master-Eingabe; wechselt erst bei einer neueren.",
  "help.quota": "Token und Kontingent",
  "help.quota.tokens": "Token der Session (Master und alle Agents) oben, je Agent in der Spalte. Tooltip: Eingabe, Ausgabe, Cache gelesen, Cache geschrieben.",
  "help.quota.bars": "Verbrauch des Abo-Kontingents (Pro/Max) im 5-Stunden- und Wochenfenster:",
  "help.quota.ok": "unter 70 %",
  "help.quota.warn": "ab 70 %",
  "help.quota.hot": "ab 85 %",
  "help.quota.setup": "Die Balken kommen aus der Statuszeile von Claude Code im Terminal (die VS-Code-Erweiterung hat keine). Einrichten:",
  "help.quota.stale": "Älter als 15 Minuten: blass mit „Stand: vor …“. Ohne Statuszeile nur die Token. Das Cockpit liest keine Zugangsdaten und baut keine Verbindung nach außen auf.",
  "status.running.label": "läuft",
  "status.running.line": "Arbeitet…",
  "status.waiting.label": "wartet",
  "status.waiting.line": "Wartet…",
  "status.queued.label": "geplant",
  "status.queued.line": "Geplant",
  "status.done.label": "fertig",
  "status.done.line": "Fertig",
  "status.failed.label": "fehlgeschlagen",
  "status.failed.line": "Fehlgeschlagen",
  "status.unknown.label": "unklar",
  "status.unknown.line": "Status unklar",
  "status.sr": "(Status: {label})",

  "time.justNow": "gerade eben",
  "time.sec": "vor {n} Sek.",
  "time.min": "vor {n} Min.",
  "time.hour": "vor {n} Std.",
  "time.day": "vor {n} Tagen",
  "time.now": "jetzt",

  "common.close": "Schließen",
  "common.closeEsc": "Schließen (Escape)",
  "common.noOutput": "Noch keine Ausgabe",
  "common.unknown": "unbekannt",

  "tile.gripPinned": "Ziehen: Reihenfolge ändern, nach rechts herausziehen löst",
  "tile.gripLane": "Ziehen: neben den Master anheften",
  "tile.pin": "Anheften",
  "tile.unpin": "Lösen",
  "tile.pinTitle": "Anheften: bleibt neben dem Master",
  "tile.unpinTitle": "Lösen: zurück in die Reihe (verschieben: am Titel ziehen oder Alt+←/→)",
  "tile.minimize": "Minimieren",
  "tile.minimizeTitle": "Minimieren: als Reiter an den rechten Rand",
  "tile.closeTitle": "Schließen: zurück zu den Karteikarten",
  "tile.finished": "Beendet",
  "tile.noAction": "Keine aktive Aktion",

  "master.restore": "Master wiederherstellen ({label})",
  "master.restoreTitle": "Master – {label}. Klick stellt die Spalte wieder her.",
  "master.toolCalls": "{n} Tool-Aufrufe",
  "master.minimize": "Master minimieren",
  "master.minimizeTitle": "Master minimieren: schmale Leiste am linken Rand (Taste 1)",

  "lane.label": "Agents, {n} Spalten, mit Pfeiltasten blättern",
  "lane.left": "Nach links blättern",
  "lane.right": "Nach rechts blättern",
  "pinned.label": "Angeheftete Agents, Reihenfolge durch Ziehen am Titel oder mit Alt+Pfeiltasten ändern",

  "stream.label": "Textstrom",
  "stream.jump": "↓ Neue Zeilen",

  "drawer.label": "Beendete Agents ({n})",
  "drawer.collapse": "Einklappen",
  "drawer.collapseTitle": "Karteikasten einklappen (Escape)",
  "drawer.taskLabel": "Hintergrund-Task {state}, Details anzeigen: {cmd}",
  "drawer.taskTitle": "Hintergrund-Task {state} – Klick zeigt Details",
  "drawer.cardTitle": "{title} ({type}) – {label}, aufklappen",
  "drawer.moreLabel": "Alle anzeigen: {n} weitere beendete Agents",
  "drawer.moreTitle": "Alle beendeten Agents anzeigen",
  "drawer.more": "weitere Agents",
  "drawer.showAll": "▴ alle anzeigen",

  "dock.label": "Minimierte Agents ({agents}), laufende Hintergrund-Tasks ({tasks})",
  "dock.taskExpand": "Hintergrund-Task {state}, Details aufklappen: {cmd}",
  "dock.taskCollapse": "Hintergrund-Task {state}, Details einklappen: {cmd}",
  "dock.taskExpandTitle": "Hintergrund-Task {state} – Klick klappt die Details auf",
  "dock.taskCollapseTitle": "Hintergrund-Task {state} – Klick klappt die Details ein",
  "dock.more": "Alle anzeigen: {n} weitere Einträge im Dock",
  "dock.moreTitle": "{n} weitere Einträge anzeigen",
  "dock.less": "Dock-Liste einklappen",
  "dock.lessTitle": "Liste einklappen (Escape)",
  "dock.restore": "Wiederherstellen: {title} ({label})",
  "dock.restoreTitle": "{title} – {label}. Klick stellt die Spalte wieder her.",

  "task.label": "Hintergrund-Task {id}",
  "task.command": "Befehl",
  "task.status": "Status",
  "task.duration": "Dauer",
  "task.startedAgo": "Gestartet vor",
  "task.runningFor": "Läuft seit",
  "task.exitCode": "Exit-Code",
  "task.exitByStatus": "0 (laut Status)",
  "task.message": "Meldung",
  "task.startedBy": "Gestartet von",
  "task.showColumn": "Spalte zeigen",
  "task.unclear": "Keine Aktivität mehr sichtbar – ob der Befehl noch läuft, ist unklar. ",
  "task.noOutput": "Ausgabe wird nicht gelesen.",

  "pets.title": "Pets ein- oder ausblenden (Taste p)"
} as const;

export type TextKey = keyof typeof de;
type Dict = Record<TextKey, string>;

const en: Dict = {
  "app.connecting": "Connecting …",
  "app.noAgents": "No agents in this session yet",
  "app.allMinimized": "All {n} active agents are minimized – their tabs are on the right edge.",
  "app.noActive": "No active agents.",
  "app.exitFullscreen": "esc exit fullscreen",

  "empty.noSession": "No session yet",
  "empty.step1": "Optional: set up hooks –",
  "empty.step1b": "(shows only, changes nothing)",
  "empty.step2": "Start a Claude Code session in VS Code",
  "empty.step3": "This page updates by itself",
  "missing.title": "Session not found",
  "missing.text": "The selected session does not exist (any more). It shows up here as soon as it is back.",
  "missing.auto": "Back to Automatic",
  "source.title": "✕ Source not readable",
  "source.missing": "Directory not found",
  "source.unreadable": "No read permission",
  "source.empty": "Directory is empty – no Claude Code sessions yet",
  "source.other": "Source not readable",

  "header.selection": "Selection",
  "header.project": "Project",
  "header.allProjects": "All projects",
  "header.session": "Session",
  "header.auto": "Automatic",
  "header.autoPicked": "Picked automatically: {label}",
  "header.pickSession": "Choose session",
  "header.lastEvent": "Last event",
  "header.noEvent": "No event yet",
  "header.active": "active",
  "header.done": "done",
  "header.failed": "failed",
  "header.unknown": "unclear",
  "header.failedTitle": "{n} failed: agents and tasks",
  "header.toolbar": "View",
  "header.keyHint": "{label} (key {key})",
  "header.view": "color",
  "header.mode": "mode",
  "header.mode1": "Mode: standard",
  "header.mode2": "Mode: 2 rows",
  "header.mode3": "Mode: 3 rows",
  "header.modeLocked": "Needs more agents",
  "header.colorAuto": "Color: auto (follows the system)",
  "header.colorDark": "Color: dark",
  "header.colorLight": "Color: light",
  "header.fullscreen": "fullscreen",
  "header.fullscreenLabel": "Fullscreen",
  "header.feed": "feed",
  "header.help": "help",
  "header.helpLabel": "Help",

  "usage.tokens": "{n} tok",
  "usage.sessionTitle": "Tokens in this session (master and all agents): {total}",
  "usage.agentTitle": "Tokens of this agent: {total}",
  "usage.breakdown": "input {input} · output {output} · cache read {cacheRead} · cache write {cacheWrite}",
  "usage.sessionLabel": "Session tokens",
  "quota.label": "Quota",
  "quota.fiveHour": "5h",
  "quota.sevenDay": "7d",
  "quota.fiveHourName": "5-hour window",
  "quota.sevenDayName": "Weekly window",
  "quota.title": "{name}: {pct} % used · resets {reset}",
  "quota.stale": "as of {ago}",
  "quota.source": "Source: Claude Code status line in the terminal",
  "quota.setupHint": "No quota bars: set up the status line, see help (h)",

  "key.onlyActive": "Active agents only",
  "key.collapseAll": "Collapse all",
  "key.toggleMaster": "Minimize master",
  "key.noAnim": "Animations off",
  "key.light": "Color: auto / dark / light",
  "key.view": "Mode: 1 / 2 / 3 rows",
  "key.export": "Export session",
  "key.fullscreen": "Fullscreen",
  "key.help": "This help",
  "key.pets": "Pets on / off",
  "key.feed": "Feed the Clawds",
  "key.close": "Close",
  "key.row": "Scroll row",
  "key.pageKeys": "PgUp PgDn",
  "key.page": "Page by page",
  "key.move": "Move column",

  "help.title": "Help",
  "help.close": "Close help",
  "help.closeTitle": "Close (Escape)",
  "help.content": "Help content",
  "help.lang": "Language",
  "help.roles": "Roles and colors",
  "help.status": "Status",
  "help.stream": "Text stream",
  "help.controls": "Controls",
  "help.keys": "Shortcuts",
  "help.role.master": "Main session, full height on the left",
  "help.role.agent": "Sub-agent started by the master",
  "help.role.worker": "Agent from a workflow",
  "help.role.explore": "Search agent",
  "help.role.plan": "Planning agent",
  "help.role.task": "Background command",
  "help.st.running": "active or tool running",
  "help.st.waiting": "idle, not finished",
  "help.st.queued": "no output yet",
  "help.st.done": "reported finished",
  "help.st.failed": "error or aborted",
  "help.st.unknown": "silent for long, no end",
  "help.fail.label": "failed",
  "help.fail.text": "top counter, with tasks",
  "help.sample.text": "Updating `accent` in web/src/theme.ts.",
  "help.lg.text": "Agent text",
  "help.lg.done": "tool done",
  "help.lg.error": "error",
  "help.lg.active": "running",
  "help.lg.result": "Tool result",
  "help.lg.diff": "Diff: added / removed",
  "help.lg.path": "path/file.ts",
  "help.lg.bash": "Shell commands in pink",
  "help.ctl.pin": "Pin next to the master, again: unpin",
  "help.ctl.min": "Minimize to a tab in the right dock",
  "help.ctl.close": "Close, back to the card",
  "help.ctl.card": "Card",
  "help.ctl.cardText": "Finished, click opens the column",
  "help.ctl.stack": "Stack",
  "help.ctl.more": "+N more agents",
  "help.ctl.moreText": "expands",
  "help.ctl.drag": "Drag",
  "help.ctl.dragText": "Chip/title: reorder, pin, unpin",
  "help.ctl.row": "Row",
  "help.ctl.rowText": "◀ ▶, ←/→, Shift+wheel to scroll",
  "help.ctl.task": "Click shows command, status, duration",
  "help.viewNote": "only works when the agents do not all fit side by side.",
  "help.auto": "the session with the latest typed master prompt; switches only on a newer one.",
  "help.quota": "Tokens and quota",
  "help.quota.tokens": "Session tokens (master and all agents) at the top, per agent in its column. Tooltip: input, output, cache read, cache write.",
  "help.quota.bars": "Use of the plan quota (Pro/Max) in the 5-hour and weekly window:",
  "help.quota.ok": "below 70 %",
  "help.quota.warn": "from 70 %",
  "help.quota.hot": "from 85 %",
  "help.quota.setup": "The bars come from the Claude Code status line in the terminal (the VS Code extension has none). Set up:",
  "help.quota.stale": "Older than 15 minutes: dimmed with “as of … ago”. Without the status line only tokens are shown. The cockpit reads no credentials and makes no outgoing connections.",
  "status.running.label": "running",
  "status.running.line": "Working…",
  "status.waiting.label": "waiting",
  "status.waiting.line": "Waiting…",
  "status.queued.label": "queued",
  "status.queued.line": "Queued",
  "status.done.label": "done",
  "status.done.line": "Done",
  "status.failed.label": "failed",
  "status.failed.line": "Failed",
  "status.unknown.label": "unclear",
  "status.unknown.line": "Status unclear",
  "status.sr": "(status: {label})",

  "time.justNow": "just now",
  "time.sec": "{n} s ago",
  "time.min": "{n} min ago",
  "time.hour": "{n} h ago",
  "time.day": "{n} days ago",
  "time.now": "now",

  "common.close": "Close",
  "common.closeEsc": "Close (Escape)",
  "common.noOutput": "No output yet",
  "common.unknown": "unknown",

  "tile.gripPinned": "Drag: reorder, drag out to the right to unpin",
  "tile.gripLane": "Drag: pin next to the master",
  "tile.pin": "Pin",
  "tile.unpin": "Unpin",
  "tile.pinTitle": "Pin: stays next to the master",
  "tile.unpinTitle": "Unpin: back to the row (move: drag the title or Alt+←/→)",
  "tile.minimize": "Minimize",
  "tile.minimizeTitle": "Minimize: to a tab on the right edge",
  "tile.closeTitle": "Close: back to the cards",
  "tile.finished": "Finished",
  "tile.noAction": "No active action",

  "master.restore": "Restore master ({label})",
  "master.restoreTitle": "Master – {label}. Click restores the column.",
  "master.toolCalls": "{n} tool calls",
  "master.minimize": "Minimize master",
  "master.minimizeTitle": "Minimize master: slim rail on the left edge (key 1)",

  "lane.label": "Agents, {n} columns, scroll with arrow keys",
  "lane.left": "Scroll left",
  "lane.right": "Scroll right",
  "pinned.label": "Pinned agents, reorder by dragging the title or with Alt+arrow keys",

  "stream.label": "Text stream",
  "stream.jump": "↓ New lines",

  "drawer.label": "Finished agents ({n})",
  "drawer.collapse": "Collapse",
  "drawer.collapseTitle": "Collapse the card box (Escape)",
  "drawer.taskLabel": "Background task {state}, show details: {cmd}",
  "drawer.taskTitle": "Background task {state} – click shows details",
  "drawer.cardTitle": "{title} ({type}) – {label}, expand",
  "drawer.moreLabel": "Show all: {n} more finished agents",
  "drawer.moreTitle": "Show all finished agents",
  "drawer.more": "more agents",
  "drawer.showAll": "▴ show all",

  "dock.label": "Minimized agents ({agents}), running background tasks ({tasks})",
  "dock.taskExpand": "Background task {state}, expand details: {cmd}",
  "dock.taskCollapse": "Background task {state}, collapse details: {cmd}",
  "dock.taskExpandTitle": "Background task {state} – click expands the details",
  "dock.taskCollapseTitle": "Background task {state} – click collapses the details",
  "dock.more": "Show all: {n} more dock entries",
  "dock.moreTitle": "Show {n} more entries",
  "dock.less": "Collapse the dock list",
  "dock.lessTitle": "Collapse the list (Escape)",
  "dock.restore": "Restore: {title} ({label})",
  "dock.restoreTitle": "{title} – {label}. Click restores the column.",

  "task.label": "Background task {id}",
  "task.command": "Command",
  "task.status": "Status",
  "task.duration": "Duration",
  "task.startedAgo": "Started",
  "task.runningFor": "Running for",
  "task.exitCode": "Exit code",
  "task.exitByStatus": "0 (per status)",
  "task.message": "Message",
  "task.startedBy": "Started by",
  "task.showColumn": "Show column",
  "task.unclear": "No more activity visible – unclear whether the command is still running. ",
  "task.noOutput": "Output is not read.",

  "pets.title": "Show or hide pets (key p)"
};

const DICTS: Record<Lang, Dict> = { de, en };

export type TextVars = Readonly<Record<string, string | number>>;

export function isLang(value: unknown): value is Lang {
  return value === "de" || value === "en";
}

export function langFromNavigator(language: string | null | undefined): Lang {
  return typeof language === "string" && language.trim().toLowerCase().startsWith("de") ? "de" : "en";
}

export function resolveLang(stored: string | null | undefined, language: string | null | undefined): Lang {
  return isLang(stored) ? stored : langFromNavigator(language);
}

function readStored(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(LANG_KEY);
  } catch {
    return null;
  }
}

function writeStored(lang: Lang): boolean {
  try {
    localStorage.setItem(LANG_KEY, lang);
    return true;
  } catch {
    return false;
  }
}

function navigatorLanguage(): string | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.language;
}

let current: Lang = resolveLang(readStored(), navigatorLanguage());
const listeners = new Set<() => void>();

function applyDocumentLang(): void {
  if (typeof document !== "undefined") document.documentElement.lang = current;
}

applyDocumentLang();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  writeStored(lang);
  applyDocumentLang();
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function translate(lang: Lang, key: TextKey, vars?: TextVars): string {
  const text = DICTS[lang][key];
  return vars ? text.replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all)) : text;
}

export function t(key: TextKey, vars?: TextVars, lang: Lang = current): string {
  return translate(lang, key, vars);
}

export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang, getLang);
}

export type Translate = (key: TextKey, vars?: TextVars) => string;

export function useT(): Translate {
  const lang = useLang();
  return useCallback((key: TextKey, vars?: TextVars) => translate(lang, key, vars), [lang]);
}

export function dictionary(lang: Lang): Readonly<Dict> {
  return DICTS[lang];
}
