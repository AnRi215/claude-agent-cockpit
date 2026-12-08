# Agent Cockpit – Architektur und Schnittstellen

Dieses Dokument ist der Vertrag zwischen den Modulen. Code und Bezeichner auf Englisch, keine Kommentare im Code.

## Verzeichnisse

```
shared/protocol.ts            Typen für SSE-Protokoll (Server und Browser)
server/src/config.ts          Konfiguration aus Umgebungsvariablen
server/src/transcript-adapter.ts  ALLE Format-Annahmen (Pfade, JSONL, meta.json, journal, Hook-Payload)
server/src/line-tail.ts       Liest neue vollständige Zeilen ab Dateiposition (Buffer, UTF-8-sicher)
server/src/usage-backfill.ts  Streamt den beim Tail-Lesen übersprungenen Dateianfang und summiert Token-Verbrauch
server/src/store.ts           Zustand im Speicher, Statusmodell, Änderungs-Benachrichtigung
server/src/status.ts          Reine Statusfunktion
server/src/scanner.ts         Pollt /data/projects, entdeckt Dateien, füttert Store
server/src/hook-handler.ts    POST /hook, validiert, beschleunigt
server/src/statusline.ts      POST /statusline, nimmt Kontingent-Daten der Claude-Code-Statuszeile an
server/src/quota.ts           Kontingent: Validierung, Speicher (nur RAM), Antworttext der Statuszeile
server/src/stream.ts          SSE-Clients, Batching (max. 10 Batches/s)
server/src/security.ts        Host/Origin-Prüfung, Sicherheits-Header, CSP
server/src/static.ts          Ausliefern von dist/web aus dem Speicher
server/src/debug.ts           Zähler für /api/debug (keine Inhalte)
server/src/log.ts             Logger: nur IDs, Zahlen, Fehlerklassen
server/src/app.ts             buildApp(config) -> Fastify-Instanz (für Tests)
server/src/main.ts            Startpunkt
web/                          React + Vite Oberfläche
simulator/run.mjs             Simulator ohne Abhängigkeiten
hooks/install-hooks.mjs       Installer ohne Abhängigkeiten
packaging/lib.mjs             Reine Hilfsfunktionen für Mac- und Windows-Pakete (getestet)
packaging/launcher.sh         Mac: startet und stoppt den Server (vom Swift-Fenster aufgerufen)
packaging/mac-app/main.swift  Mac: natives Fenster mit WKWebView
packaging/win-entry.mjs       Windows: Startpunkt der Server-Exe (Assets entpacken, Server starten; Browser nur ohne COCKPIT_NO_BROWSER)
packaging/win-app/            Windows: natives Fenster (C#, WinForms + WebView2), bettet die Server-Exe ein
scripts/package-mac.mjs       npm run package:mac
scripts/package-win.mjs       npm run package:win (Node-SEA-Server + .NET-Fenster, eine Exe)
tests/                        vitest (unit, integration, installer, security), Playwright (ui)
```

Imports im Server mit `.js`-Endung (NodeNext). `shared/protocol.ts` wird von Server (`../../shared/protocol.js`) und Web importiert.

## Windows-App (`packaging/win-app/`)

`dist/win/Agent-Cockpit-win-x64.exe` ist eine .NET-11-Single-File-Anwendung (self-contained, win-x64, GUI-Subsystem) mit WinForms und dem WebView2-SDK. Sie wird auf macOS oder Windows mit `npm run package:win` gebaut:

1. Server wie bisher: rolldown-Bundle von `win-entry.mjs` plus Weboberfläche als Node-SEA auf der offiziellen `node.exe` (SHA-256 geprüft), Icon und Versionsinfo per resedit → `agent-cockpit-server.exe` (Konsolen-Subsystem).
2. Diese Exe wird mit gzip gepackt und als eingebettete Ressource `server.exe.gz` in `AgentCockpit.dll` übernommen; SHA-256 und Größe stehen als `AssemblyMetadata` in der Assembly.
3. Icon, Versionsinfo und `app.manifest` schreibt das Skript als `.res`-Datei (`Win32Resource`); das SDK kopiert sie auch beim Bau auf macOS in den App-Host.
4. `dotnet publish` mit `RestoreLockedMode` (`packages.lock.json`, `nuget.config` nur nuget.org, `global.json` SDK 11.0.1xx), `Deterministic`, `PathMap` auf `/_/`, `DebugType none`, ohne SourceLink und Commit-Hash.
5. `verifyApp()` prüft PE-Kopf (x64, GUI), Icon, Manifest, Versionsinfo, dass die eingebettete Payload genau die geprüfte Server-Exe ist, und durchsucht die Exe, alle entpackten Bundle-Einträge, die Server-Exe und den SEA-Blob nach dem Repo-Pfad, dem Home-Verzeichnis und `/Users/` (UTF-8 und UTF-16). Ein Treffer bricht den Bau ab. Zwei saubere Bauten auf demselben Rechner ergeben byte-gleiche Exes.

Laufzeit (`Program.cs`, `MainForm.cs`, `ServerHost.cs`):

- Einzelinstanz über den Mutex `Local\AgentCockpit.SingleInstance`; ein zweiter Start sendet die registrierte Nachricht `AgentCockpit.Activate` an alle Fenster und beendet sich, das erste Fenster stellt sich wieder her und holt sich den Vordergrund.
- Antwortet `GET http://127.0.0.1:<port>/api/health` mit `{ok:true}`, wird dieser Server benutzt und beim Schließen nicht beendet. Sonst prüft die App, ob der Port frei ist (belegt → Meldung „Port belegt“).
- Die Server-Exe liegt in `%LOCALAPPDATA%\Agent Cockpit\bin\<version>\agent-cockpit-server.exe`; vor jeder Benutzung werden Größe und SHA-256 geprüft, bei Abweichung wird neu entpackt (temporäre Datei, dann umbenennen). Alte Versionsordner werden nach erfolgreichem Start gelöscht.
- Start mit `CreateNoWindow`, umgeleiteter Ein- und Ausgabe (letzte Zeilen für Fehlermeldungen), `COCKPIT_NO_BROWSER=1`, `COCKPIT_PORT`, `COCKPIT_APP_DIR`. Der Prozess kommt in ein Job-Objekt mit `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`: beim Schließen des Fensters (und wenn die App abstürzt oder hart beendet wird) endet der Server mit. Die Server-Exe behält das Konsolen-Subsystem: `CreateNoWindow` reicht gegen ein sichtbares Fenster, Kindprozesse erben die unsichtbare Konsole, und von Hand gestartet zeigt sie weiter ihre Statuszeilen.
- Fehler als Dialog (deutsch oder englisch nach UI-Sprache): WebView2 Runtime fehlt (mit Link zur Download-Seite), Port belegt, Server startet nicht (letzte Zeilen aus `cockpit.log`, Knöpfe „Erneut versuchen“, „Log öffnen“, „Schließen“), Server unerwartet beendet, Seite nicht ladbar.
- Fenster: Titel „Agent Cockpit“, Icon, Mindestgröße 720 × 480 (DPI-skaliert), Größe, Position, Maximiert und Zoom in `%LOCALAPPDATA%\Agent Cockpit\window.json`. Titelleiste: vor dem Laden nach Systemeinstellung hell/dunkel, danach Farbe aus `<meta name="theme-color">` (per Skript beobachtet) als Beschriftungsfarbe (Windows 11) und Dunkelmodus nach Helligkeit wie in der Mac-App.
- WebView2: Benutzerdaten in `%LOCALAPPDATA%\Agent Cockpit\WebView2`, nur Ziele auf `http://127.0.0.1:<port>` (oder `localhost`), `about:` und `blob:`; Links nach außen (http, https, mailto) öffnet der Standardbrowser, neue Fenster ebenso. Browser-Tastenkürzel, DevTools, Statusleiste, Autofill und Wischgesten sind aus, das Kontextmenü enthält nur Bearbeiten-Einträge (Debug-Build: alles an). Die App selbst belegt F5/Strg+R (neu laden bzw. Server neu starten), Strg+Plus/Minus/0 (Zoom in den Stufen der Mac-App) und F11 (Vollbild). Die Fullscreen-API der Seite (Taste `f`) schaltet das Fenster randlos auf Bildschirmgröße, Esc beendet es.
- Protokoll der App (ohne URLs und Inhalte) in `%LOCALAPPDATA%\Agent Cockpit\host.log`. `COCKPIT_SELFTEST=1` nutzt ein eigenes WebView2-Profil, speichert keine Fenstergröße, prüft Seite, `/api/sessions`, SSE, externen Link und Vollbild und schreibt `probe …` ins Protokoll; mit `COCKPIT_SELFTEST_EXIT=1` schließt sich die App danach.

## Konfiguration (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `COCKPIT_DATA_DIR` | `/data/projects` | Wurzel wie `~/.claude/projects` |
| `COCKPIT_SOURCE_LABEL` | Wert von `COCKPIT_DATA_DIR` | Pfad, der in Fehlermeldungen der Oberfläche steht (Host-Pfad) |
| `COCKPIT_LISTEN_HOST` | `127.0.0.1` | Bind-Adresse im Prozess (im Container `0.0.0.0`, Veröffentlichung nur an Loopback im Compose-File) |
| `COCKPIT_LISTEN_PORT` | `4790` | Port im Prozess |
| `COCKPIT_PORT` | `4790` | Öffentlicher Port auf dem Host (für Host-/Origin-Prüfung) |
| `COCKPIT_POLL_MS` | `1000` | Scan-Intervall |
| `COCKPIT_RUNNING_MS` | `15000` | Stille, ab der `running` zu `waiting` wird (ohne offenen Tool-Aufruf) |
| `COCKPIT_PENDING_TOOL_MS` | `300000` | Wie lange ein offener Tool-Aufruf als `running` zählt |
| `COCKPIT_UNKNOWN_MS` | `1800000` | Stille, ab der ein nicht beendeter Agent `unknown` wird |
| `COCKPIT_HISTORY_HOURS` | `24` | Nur Sessions, deren Dateien jünger sind, werden geladen |
| `COCKPIT_INITIAL_TAIL_BYTES` | `2097152` | Beim ersten Lesen großer Dateien nur das Ende lesen |
| `COCKPIT_MAX_LINES_AGENT` | `120` | Gehaltene Stream-Zeilen pro Agent |
| `COCKPIT_MAX_LINES_MASTER` | `400` | Gehaltene Stream-Zeilen Master |
| `COCKPIT_MAX_LINE_CHARS` | `600` | Kürzung je Stream-Zeile (Tool-Aufrufe, Ergebnisse, Fehler) |
| `COCKPIT_MAX_TEXT_CHARS` | `6000` | Kürzung für Fließtext und Eingaben (Antworten sollen vollständig lesbar sein) |
| `COCKPIT_STATIC_DIR` | `dist/web` | Gebaute Oberfläche |
| `COCKPIT_DEV_ORIGINS` | leer | Zusätzliche erlaubte Origins (nur Entwicklung, z. B. Vite) |

## Pfadkonventionen (gemessen bzw. beobachtet, im Adapter gekapselt)

Relativ zu `COCKPIT_DATA_DIR`:

| Pfad | Bedeutung |
| --- | --- |
| `<projectDir>/<sessionId>.jsonl` | Master-Transcript |
| `<projectDir>/<sessionId>/subagents/agent-<agentId>.jsonl` | Subagent-Transcript |
| `<projectDir>/<sessionId>/subagents/agent-<agentId>.meta.json` | Subagent-Metadaten |
| `<projectDir>/<sessionId>/subagents/workflows/<workflowId>/agent-<agentId>.jsonl` | Workflow-Agent-Transcript (beobachtet: `workflowId` wie `wf_<hex>-<hex>`) |
| `<projectDir>/<sessionId>/subagents/workflows/<workflowId>/agent-<agentId>.meta.json` | Workflow-Agent-Metadaten |
| `<projectDir>/<sessionId>/subagents/workflows/<workflowId>/journal.jsonl` | Workflow-Journal |

`agentId` darf beliebige Zeichen `[A-Za-z0-9_-]` enthalten (beobachtet: Hex, aber auch Namen mit Bindestrichen). Die Agent-Suche unter `subagents/` ist rekursiv (maximale Tiefe 4). `sessionId` ist eine UUID oder `[A-Za-z0-9_-]{1,128}`. `projectDir` ist der kodierte Projektpfad (z. B. `-Users-x-proj`); der Anzeigename kommt aus `cwd` der Transcript-Zeilen (Basisname), sonst aus dem letzten Segment des kodierten Namens.

Session-Schlüssel: `sessionKey = projectDir + "/" + sessionId`. Agent-ID im Modell: `agentId` (ohne `agent-`-Präfix). Master-ID: `"master"`. Hintergrund-Tasks liegen in derselben Agent-Liste mit ID `task:<taskId>`, `kind: "task"`, `parentId` (`master` oder Agent-ID, der sie startete), `command` (gekürzt) und `description`; Titel = `description ?? command`. Status `running` bis zur Notification, dann `done`/`failed`; ohne Notification wird ein laufender Task `unknown`, sobald weder Master noch der startende Agent seit `COCKPIT_UNKNOWN_MS` Aktivität zeigen (Zeitstempel der Zeilen, nach einem Neustart also auch alte Tasks) oder nach dem `SessionEnd`-Hook; neue Aktivität macht ihn wieder `running` (Claude Code schreibt bei beendeter Sitzung keine Notification, der Task-Ausgang ist dann unbekannt); `startedAt` = Zeit des `tool_use`, `endedAt` = Zeit der Notification. Tasks haben keinen eigenen Stream (höchstens eine System-Zeile mit der Summary), zählen nicht in `agentCount`/`counts` und sind pro Session auf 200 begrenzt (zuerst älteste beendete, dann älteste laufende fliegen raus). `/api/debug` liefert `backgroundTasks` als Zähler pro Status. `AgentMeta.kind` ist `"agent"` oder `"task"`.

## JSONL-Format (Annahme, nicht dokumentiert)

Jede Zeile ist ein JSON-Objekt. Relevante Felder:

```json
{"type":"user","uuid":"u1","parentUuid":null,"sessionId":"S","timestamp":"2026-11-30T10:00:00.000Z","cwd":"/work/alpha","version":"2.1.332","isSidechain":false,"message":{"role":"user","content":"Text des Prompts"}}
{"type":"assistant","uuid":"a1","parentUuid":"u1","sessionId":"S","timestamp":"...","cwd":"/work/alpha","isSidechain":false,"message":{"id":"msg_1","role":"assistant","model":"claude-opus-5-5","content":[{"type":"text","text":"Ich lese die Dateien."},{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"/work/alpha/src/app.ts"}}],"stop_reason":null}}
{"type":"user","uuid":"u2","parentUuid":"a1","sessionId":"S","timestamp":"...","isSidechain":false,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"...","is_error":false}]}}
```

- `message.content` ist String oder Array von Blöcken: `text`, `thinking` (wird nicht angezeigt, nur gezählt), `tool_use` (`id`, `name`, `input`), `tool_result` (`tool_use_id`, `content` als String oder Array von `{type:"text",text}`, `is_error`).
- Subagent-Zeilen haben zusätzlich `"isSidechain":true` und `"agentId":"<agentId>"`.
- Andere `type`-Werte (`system`, `summary`, `attachment`, `file-history-snapshot`, `queue-operation`, …) sind bekannt-ignoriert, nicht „kaputt“.
- Spawn eines Subagents im Master: `tool_use` mit `name` `Agent` oder `Task`, `input.description`, `input.subagent_type`. Die `meta.json` des Agents trägt `toolUseId` = diese `id`.
- Ende eines Subagents im Master (synchron): `tool_result` mit `tool_use_id` = `toolUseId` aus meta.json. Ausnahme: Ist der Ergebnistext eine Startbestätigung eines Hintergrund-Agents, ist das KEIN Ende. Startbestätigung = Text beginnt (nach Leerraum) mit `Async agent launched`, oder der Spawn hatte `input.run_in_background: true` und die ersten 500 Zeichen enthalten `working in the background`. Steht die Phrase nur irgendwo in einer Abschlussantwort, beendet das Ergebnis den Agent.
- Ende eines Hintergrund-Agents im Master: User-Nachricht (String-Content oder Text-Block), die `<task-notification>` enthält, mit `<task-id>AGENTID</task-id>` und `<status>completed|failed|killed|error|cancelled</status>`. `completed` = done, die anderen = failed.
- Hintergrund-Task (kein Agent): `tool_use` mit `input.run_in_background: true` (Bash typisch, `input.command`, `input.description`) oder `name` `Monitor` bzw. `Workflow`; `Agent`/`Task` sind ausgenommen (das sind Agents, nicht doppelt zählen). Die Task-ID steht im `tool_result` zu dieser `tool_use_id`: Text `... running in background with ID: <id>. Output is being written to: ...` (Regex `with ID:? <id>`) oder `task id: <id>` (Monitor/Workflow, ohne Groß-/Kleinschreibung), gesucht nur in den ersten 300 Zeichen des Ergebnisses. Ein synchrones `Workflow`-Ergebnis ohne ID (z. B. `Workflow finished: …`) erzeugt daher keinen Task. Ohne erkennbare ID oder bei `is_error` entsteht kein Task. Die Output-Datei wird nie gelesen.
- Ende eines Tasks: dieselbe `<task-notification>` wie bei Hintergrund-Agents mit `<task-id>ID</task-id>`; zusätzlich optional `<summary>` (einzeilig, max. 200 Zeichen) und `<exit-code>N</exit-code>` (oder `exit code N` in der Summary). `failed|killed|error|cancelled` oder Exit-Code ungleich 0 = failed, sonst done. Trifft die Notification vor der ID-Bestätigung ein, wird sie gemerkt (gedeckelt) und beim Anlegen des Tasks angewendet.
- `SubagentHandback`: `tool_use` mit `name` `SubagentHandback` im Agent-Transcript = Ende dieses Agents (done).
- Token-Verbrauch: `assistant`-Zeilen tragen `message.usage` (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, weitere Felder ignoriert) und `message.id`. Claude Code schreibt pro Inhaltsblock derselben API-Antwort eine eigene Zeile mit gleicher `message.id` und wiederholter `usage`.

## Token-Verbrauch

Der Adapter erzeugt pro `assistant`-Zeile mit gültiger `usage` einen Datensatz `usage` (`messageId`, `input`, `output`, `cacheRead`, `cacheWrite`). Zahlen: endlich, ≥ 0, abgerundet, gedeckelt bei 10^12; fehlende Cache-Felder = 0; mindestens `input_tokens` oder `output_tokens` muss eine Zahl sein. `messageId` nur bei `[A-Za-z0-9_-]{1,200}`.

Der Store zählt pro Agent (Master eingeschlossen) jede `messageId` genau einmal: Kommt dieselbe ID erneut, wird der alte Beitrag abgezogen und der neue addiert (die letzte gesehene `usage` gilt, `output_tokens` kann wachsen). Die gemerkten IDs sind pro Agent auf die letzten 64 begrenzt (`USAGE_IDS_PER_AGENT`, älteste fliegt raus; ihr Beitrag bleibt in der Summe). Zeilen ohne ID zählen einzeln. Beim Neulesen einer Datei (`reset`: Datei kürzer oder neue Inode) werden Summe und IDs des Ziels gelöscht und neu gezählt. Hintergrund-Tasks haben keinen Verbrauch.

Protokoll: `AgentMeta.usage?` und `SessionSummary.usage?` (`{input, output, cacheRead, cacheWrite}`), nur wenn etwas gezählt wurde. Die Session-Summe ist Master plus alle Agents.

Backfill: Beim ersten Lesen großer Dateien wird nur das Ende gelesen (`COCKPIT_INITIAL_TAIL_BYTES`). Den übersprungenen Anfang `[0, headEnd)` (`headEnd` = erste Zeilengrenze im Tail, von `LineTail` gemeldet) liest `server/src/usage-backfill.ts` einmal asynchron und gestreamt nach (1-MiB-Blöcke, `setImmediate`-Pause pro Block, Speicher begrenzt; Vorfilter auf Bytes: nur Zeilen mit `"usage"` und `"assistant"` werden mit `JSON.parse` gelesen). Das gilt für Master- und Subagent-Dateien (Journals nicht), höchstens 2 Backfills gleichzeitig, nur für Sessions im Verlaufsfenster, das der Scanner ohnehin liest. Die Summe des Anfangs wird zur Agent-Summe addiert und läuft über den normalen Batch-Pfad (`touch` entfällt bewusst: nachgereichter Verbrauch ist keine Aktivität). Bis dahin ist die Summe zu niedrig.

Grenze Anfang/Tail: Der Backfill zählt wie der Live-Pfad (letzte Zeile je `messageId` gilt, 64 IDs). Eine ID kann hinter und vor `headEnd` stehen. Damit der begrenzte 64-IDs-Speicher nicht zu Doppelzählung führt, merkt der Store ab Beginn des Tail-Lesens jede gezählte `messageId` in einer eigenen Menge (`earlyIds`, bis zum Backfill-Ende, Obergrenze 200 000). Beim Zusammenführen werden die letzten 64 IDs des Anfangs, die in `earlyIds` stehen, wieder abgezogen, denn die spätere (Tail-)Zeile gilt. Restgrenze wie im Live-Pfad: Eine ID, die im Anfang schon aus den 64 herausgefallen ist und später wieder auftaucht, zählt doppelt.

Abbruch: Wird die Datei während des Backfills gekürzt oder ersetzt (kleinere Größe, andere Inode, `reset`), Session verworfen oder Datei entfernt, bricht der Backfill ab. `resetTarget` verwirft das Token, das Neulesen zählt neu und startet bei Bedarf einen neuen Backfill.

## Kontingent (Statuszeile)

Quelle ist ausschließlich die Statuszeile von Claude Code (laut offizieller Doku code.claude.com/docs/en/statusline): Claude Code ruft den `statusLine`-Befehl mit JSON auf stdin auf; das JSON enthält für Claude.ai-Abos (Pro/Max) nach der ersten Antwort `rate_limits.five_hour` und `rate_limits.seven_day` mit `used_percentage` (0–100) und `resets_at` (Unix-Sekunden); jedes Fenster kann fehlen. Nur Claude Code im Terminal führt die Statuszeile aus, die VS-Code-Erweiterung nicht. Das Cockpit liest keine OAuth-Daten und baut keine Verbindung nach außen auf.

Befehl (vom Installer mit `--statusline` eingetragen, braucht kein Node zur Laufzeit):

```
curl -s -m 1 --noproxy '*' -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:4790/statusline?src=cockpit' || true
```

Läuft das Cockpit nicht, druckt der Befehl nichts und endet mit 0. Unter Windows führt Claude Code ihn über Git Bash aus. `--noproxy '*'` ist nötig, weil curl `http_proxy`/`ALL_PROXY` auch für 127.0.0.1 beachtet; ohne die Option gingen die Statuszeilen-Daten (Arbeitsverzeichnis, Transcript-Pfad, Session-ID, Kosten) an einen eingestellten Proxy. Die einfachen Anführungszeichen halten `*` in zsh, bash und Git Bash wörtlich. Als eigene Statuszeile erkennt der Installer nur genau diesen Befehl (beliebiger Port, auch die frühere Form ohne `--noproxy`); ein zusammengesetzter Befehl mit derselben URL gilt als fremd und wird weder überschrieben noch entfernt.

Verarbeitung: Prozent auf 0–100 begrenzt, `resets_at` endlich, > 0 und vor dem Jahr 3000, sonst wird das Fenster verworfen. Gespeichert werden nur `fiveHour`/`sevenDay` (`usedPct`, `resetsAt` in ms) und `receivedAt` (Serverzeit), nur im Speicher, nie im Log. Eine Meldung ohne `rate_limits` ändert das gespeicherte Kontingent nicht; eine Meldung mit `rate_limits` ersetzt es vollständig. Ein Fenster gilt nur bis `resetsAt`, danach fällt es weg (Server beim Senden, Browser bei jeder Sekunde). Im Browser: älter als 15 Minuten (`receivedAt`) = blass mit „Stand: vor …“; ohne Fenster nur die Token-Summe mit Hinweis auf die Einrichtung.

Anzeige: Balken nur für das Kontingent (Kopfzeile, „5h“ und „Woche“/„7d“, Prozent, Reset im Tooltip). Farben nach gerundetem Prozent: grün < 70, orange 70–84, rot ≥ 85 (`--quota-ok|warn|hot`, beide Themes geprüft). Token nur als Zahlen: Session-Summe in der Kopfzeile, je Agent in der Meta-Zeile der Spalte und beim Master; Tooltip mit Eingabe, Ausgabe, Cache gelesen, Cache geschrieben.

## meta.json (gemessen: Schlüssel)

`agentType` (str), `description` (str), `model` (str, optional), `toolUseId` (str, optional), `spawnDepth` (int), `workflowPhase` (str, optional), `name` (str, optional), `finished` (optional; bool oder Zahl/String-Zeitstempel; Wahrheitswert = beendet). Weitere Schlüssel werden ignoriert. Hinweis: In der beobachteten Version fehlt `finished` meist; Fertig-Signale kommen dann aus Journal, Master-Transcript oder Hooks.

## journal.jsonl (gemessen: Schlüssel)

Zeilen `{type, agentId, key, label, phase}` (Start/Planung) und `{type, agentId, key, result}` (Ergebnis). Regel: Zeile mit `agentId` und Schlüssel `result` = Agent beendet (`journal-result`, done; failed nur wenn `result` ein Objekt mit `error`/`isError: true` ist). `label` dient als Titel-Fallback, `phase` als `workflowPhase`. Zeilen ohne `agentId` werden ignoriert.

## Hook-Payload (laut offizieller Doku)

Gemeinsam: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, optional `agent_id`, `agent_type`. `PreToolUse`/`PostToolUse`: `tool_name`, `tool_input`, `tool_use_id`, `tool_response`. `SubagentStop`: `agent_transcript_path`, `last_assistant_message`. `SessionEnd`: `reason`. `Notification`: `message`, `notification_type`. `agent_id` kann mit oder ohne Präfix `agent-` kommen und wird normalisiert. `transcript_path` ist ein Host-Pfad; die letzten zwei Segmente (`<projectDir>/<sessionId>.jsonl`) ergeben den Session-Schlüssel.

Wirkung:
- jedes Event: sofortiger Scan der betroffenen Session (entprellt 50 ms)
- `PreToolUse`: Aktivität jetzt, `currentAction` aus `tool_name` + `tool_input`, offener Tool-Aufruf
- `PostToolUse`: Aktivität jetzt, Tool-Aufruf geschlossen
- `SubagentStart` mit nicht-leerem `agent_type`: Agent anlegen (vorläufig)
- `SubagentStop`: nur für bekannte Agents (Start gesehen oder Datei vorhanden): beendet. Sonst als Hilfsagent gezählt und ignoriert
- `Stop`: Master-Zug beendet (Master `done`, bis neue Zeilen kommen)
- `SessionEnd`: Master `done`
- Antwort immer `200` mit LEEREM Body (ein Body mit Text gilt bei Claude Code als Fehler)

## Statusmodell (`server/src/status.ts`)

Eingaben: `finished` (mit `failed`), `hasLines`, `lastActivityAt`, `pendingTools` (Anzahl offener Tool-Aufrufe), `now`, Schwellwerte.

1. beendet: `failed ? "failed" : "done"`
2. keine Zeilen und keine Hook-Aktivität: `"queued"`, außer bekannt seit mehr als `unknownMs` -> `"unknown"`
3. `age = now - lastActivityAt`: `age < runningMs` -> `"running"`; `pendingTools > 0 && age < pendingToolMs` -> `"running"`; `age < unknownMs` -> `"waiting"`; sonst `"unknown"`

Nie wird `done` geraten. Master: `finished` wird durch neue Zeilen vom Typ `user` (neuer Prompt) zurückgesetzt. Agents (Fertig-Grund Handback, Task-Notification, Master-`tool_result`, `SubagentStop`, `meta.finished`; nicht Journal-Ergebnis) werden wieder aktiv, sobald im eigenen Transcript eine Zeile mehr als 2 s nach `endedAt` steht, die eine zugestellte Nachricht oder neue Arbeit zeigt: jede `assistant`-Zeile (auch nur Thinking), jede `user`-Zeile außer reinen `tool_result`- oder `<task-notification>`-Zeilen (auch `isMeta`), und `attachment`-Zeilen mit `attachment.type` `queued_command`. Ein Fertig-Signal mit Zeitstempel vor dem Wiederaufnahme-Zeitpunkt wird ignoriert (erneut gelesene alte Notification). Ein späteres Fertig-Signal (Notification, Master-`tool_result`, Handback) mit Zeitstempel mehr als 2 s nach `endedAt` beendet einen Agent neu (Status, `failed`, `endedAt`), wenn sein Transcript Zeilen nach dem alten Ende hat.

## Server-Endpunkte

| Methode | Pfad | Antwort |
| --- | --- | --- |
| GET | `/` und Assets | Oberfläche aus `dist/web` |
| GET | `/api/health` | `{ok:true}` |
| GET | `/api/sessions` | `SessionsEvent` |
| GET | `/api/session/:projectDir/:sessionId` | `SessionDetail` oder 404 |
| GET | `/api/stream?session=<sessionKey>` | SSE |
| GET | `/api/debug` | Zähler ohne Inhalte |
| POST | `/hook?src=cockpit` | immer 200, leerer Body |
| POST | `/statusline?src=cockpit` | `200 text/plain`: eine Zeile, z. B. `Cockpit · 5h 42 % · 7d 18 %` (ohne Kontingent `Cockpit`); `415` ohne JSON-Content-Type, `413` über 64 KB, `400` kein JSON-Objekt, `403` Browser-Anfrage oder falscher Host (alle mit leerem Body) |

### SSE

Ereignisse (`event:` Name, `data:` JSON, `id:` fortlaufende Nummer pro Verbindung):

1. `hello` (`HelloEvent`, mit `quota`: aktuelles Kontingent oder `null`)
2. `sessions` (`SessionsEvent`) sofort und danach bei Änderung, höchstens 1/s
3. `snapshot` (`SnapshotEvent`) für die gewählte Session; ohne `session`-Parameter die neueste aktive (sonst neueste)
4. `batch` (`BatchEvent`) gesammelte Änderungen der gewählten Session, höchstens alle 100 ms
5. `quota` (`QuotaEvent` oder `null`) an alle Clients, sobald sich das Kontingent ändert oder ein Fenster abläuft
6. Kommentar `: ping` alle 15 s

Sessionwechsel im Browser = neue EventSource-Verbindung mit anderem Parameter. Wird die gewählte Session neu angelegt, kommt ein neuer `snapshot`.

## Sicherheit

- `Host` muss `127.0.0.1:<port>` oder `localhost:<port>` sein, `<port>` aus `COCKPIT_PORT` oder `COCKPIT_LISTEN_PORT`. Sonst 403 (leerer Body).
- `/api/stream` und `/hook`: vorhandener `Origin` muss `http://127.0.0.1:<port>` oder `http://localhost:<port>` (oder `COCKPIT_DEV_ORIGINS`) sein, sonst 403. Kein `Access-Control-Allow-Origin`.
- Header auf allen Antworten: `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`.
- `/hook`: Body-Limit 1 MB, jeder Fehler -> 200 leer.
- `/statusline`: wie `/hook` Host- und Origin-Prüfung, zusätzlich 403 für jede Anfrage mit `Origin`, `Sec-Fetch-Mode` oder `Sec-Fetch-Site` (auch vom eigenen Origin; nur curl/Kommandozeile erlaubt). Nur `Content-Type: application/json`, Body-Limit 64 KB. `/api/debug` zählt nur `statuslineReceived`, `statuslineWithQuota` und Ablehnungsgründe.
- Logs: nur Ereignisnamen, Zahlen, Fehlerklassen. Nie Pfade, Prompts, Texte.
