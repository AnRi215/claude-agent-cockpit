# Agent Cockpit (Deutsch)

[English](../README.md) · Deutsch

Lokales, rein lesendes Dashboard, das im Browser zeigt, was Claude-Code-Agents gerade tun: links der Master (die VS-Code-Session), rechts daneben eine Kachel pro Agent mit Status, Textstrom und Tool-Aufrufen, am unteren Rand über die volle Breite Karteikarten für beendete Agents. Die Optik folgt Claude Code (Farben, `⏺`/`⎿`-Zeichen im Textstrom), hell und dunkel.

- Liest nur die Transcripts unter `~/.claude/projects` (read-only gemountet). Keine Datenbank, keine Cloud, keine Telemetrie.
- Schickt nichts an Claude Code. Kein Eingabefeld, keine Steuerung.
- Läuft ohne Hooks (Scanner pollt jede Sekunde). Hooks sind optional und machen die Anzeige nur schneller.
- Zeigt den Token-Verbrauch je Agent und Session; mit der optionalen Statuszeile auch das Kontingent (5 Stunden, Woche).

## Voraussetzungen

Docker Desktop läuft. Sonst nichts (Node wird nur für Tests, Simulator und Hook-Installer gebraucht).

## Start

Im Ordner `claude-agent-cockpit/` (nach `git clone https://github.com/AnRi215/claude-agent-cockpit.git`):

```sh
docker compose up -d
```

Dann **http://127.0.0.1:4790** öffnen. Fertig: Jede neue Claude-Code-Session in VS Code erscheint automatisch, ohne weitere Schritte.

## Stopp

```sh
docker compose down
```

## Nutzung ohne Terminal (Mac-App, empfohlen)

Fertige App für Apple Silicon: `Agent-Cockpit-mac-arm64.dmg` oder `.zip` unter [Releases](https://github.com/AnRi215/claude-agent-cockpit/releases/latest).

Einmal auf einem Mac bauen: `npm ci && npm run package:mac` (braucht die Xcode Command Line Tools für `swiftc`). Ergebnis: `dist/mac/Agent-Cockpit-mac-<arm64|x64>.zip` (rund 50 MB).
Die App ist eine native Fenster-App (Swift, WKWebView) und enthält Node und alle Abhängigkeiten. Auf den Ziel-Macs werden weder Docker noch Node gebraucht. Sie läuft nur auf Macs derselben Architektur (Apple Silicon = arm64).

1. Zip auf andere Macs kopieren, entpacken, App in „Programme“ legen. Erster Start siehe Variante A oder B unten.
2. Mit `COCKPIT_DMG=1 npm run package:mac` entsteht zusätzlich `Agent-Cockpit-mac-<arch>.dmg` (App und Verknüpfung „Programme“ zum Hineinziehen).
3. Doppelklick öffnet ein Fenster „Agent Cockpit“ mit Dock-Symbol. Bis der Server bereit ist, steht dort „Starte Cockpit …“; scheitert der Start, zeigt das Fenster den Fehler mit „Log öffnen“ und „Erneut versuchen“.
4. Fenstergröße und -position, Zoom (⌘+ / ⌘− / ⌘0) und die Einstellungen im Cockpit bleiben erhalten. ⌘R lädt neu, ⌃⌘F schaltet Vollbild. Die Titelleiste folgt dem Cockpit-Theme (dunkel oder hell); im Farbmodus Auto wechselt das Cockpit mit der Systemdarstellung.
5. Fenster schließen oder ⌘Q beendet die App und den Server, den sie selbst gestartet hat. Läuft auf dem Port schon ein anderes Cockpit (z. B. der Docker-Container auf 4790), zeigt die App dieses an und lässt es beim Beenden laufen. Ein zweiter Start holt das offene Fenster nach vorne.
6. Exporte (Taste `e`) landen in `~/Downloads`.
7. Start bei der Anmeldung: Systemeinstellungen → Allgemein → Anmeldeobjekte → „+“ → Agent Cockpit.
8. Anderer Port (z. B. neben dem Container): `COCKPIT_PORT=4791 "/Applications/Agent Cockpit.app/Contents/MacOS/agent-cockpit"`.
9. Deinstallieren: App löschen, dazu unter `~/Library` die Ordner `Application Support/Agent Cockpit` und `Logs/Agent Cockpit` sowie die Einträge `local.agentcockpit` in `WebKit`, `Caches`, `HTTPStorages` und `Preferences`.

### Erster Start, Variante A: ohne Developer ID (eigene Macs)

Standard-Build, nur ad-hoc signiert. macOS warnt nur, wenn die App das Quarantäne-Attribut trägt. Das setzen Browser, Mail, Nachrichten und AirDrop.

- Ohne Quarantäne kopieren, dann startet die App sofort: USB-Stick oder Netzlaufwerk im Finder, oder `rsync -a`, `scp -r`, `ditto` (z. B. `ditto "Agent Cockpit.app" "/Volumes/Stick/Agent Cockpit.app"`).
- Quarantäne nachträglich entfernen: `xattr -dr com.apple.quarantine "/Applications/Agent Cockpit.app"`
- Ohne Terminal, macOS 15 und neuer: App einmal öffnen, Warnung schließen, dann Systemeinstellungen → Datenschutz & Sicherheit → ganz unten „Dennoch öffnen“ (erscheint etwa eine Stunde lang), Passwort eingeben, „Öffnen“. Rechtsklick → „Öffnen“ umgeht die Warnung seit macOS 15 nicht mehr.
- macOS 14 und älter: Rechtsklick auf die App → „Öffnen“ → „Öffnen“.

### Erster Start, Variante B: mit Developer ID und Notarisierung (ohne Warnung)

Ein Zertifikat „Apple Development“ oder „Apple Distribution“ reicht dafür nicht. Nötig sind „Developer ID Application“ und die Notarisierung durch Apple. App Store Connect oder ein App-Eintrag werden nicht gebraucht.

Einmalig:

1. Kostenpflichtige Mitgliedschaft im Apple Developer Program, Rolle „Account Holder“ (oder Admin mit Zugriff auf Cloud-verwaltete Developer-ID-Zertifikate). Nur diese Rollen dürfen Developer-ID-Zertifikate anlegen.
2. Xcode → Einstellungen → Accounts → Team wählen → „Manage Certificates…“ → „+“ → „Developer ID Application“. Prüfen: `security find-identity -v -p codesigning` zeigt `Developer ID Application: Name (TEAMID)`.
3. Auf account.apple.com → Anmelden und Sicherheit → App-spezifische Passwörter ein Passwort erzeugen.
4. Zugangsdaten im Schlüsselbund ablegen (fragt nach dem App-spezifischen Passwort):
   `xcrun notarytool store-credentials agent-cockpit --apple-id name@example.com --team-id TEAMID`

Bei jedem Build:

```sh
COCKPIT_SIGN_IDENTITY="Developer ID Application: Name (TEAMID)" \
COCKPIT_NOTARY_PROFILE=agent-cockpit \
COCKPIT_DMG=1 \
npm run package:mac
```

Das Skript signiert Node und die App mit Hardened Runtime und Zeitstempel, reicht Zip und DMG bei Apple ein (`notarytool --wait`, meist wenige Minuten), heftet das Ticket an (`stapler`) und packt neu. Beim ersten Signieren fragt macOS eventuell nach Zugriff auf den Schlüssel: „Immer erlauben“. Danach startet die App überall per Doppelklick, auch nach Download oder AirDrop. Ohne `COCKPIT_NOTARY_PROFILE` wird nur signiert; die Warnung bleibt dann.

Log: `~/Library/Logs/Agent Cockpit/cockpit.log`.

Sicherheit gegenüber Docker: Es gibt keine Container-Härtung (kein schreibgeschütztes Dateisystem, keine entzogenen Rechte). Der Server lauscht aber nur auf `127.0.0.1`, liest `~/.claude/projects` ausschließlich lesend und prüft Host- und Origin-Header wie im Container.

## Windows (eine .exe, ohne Installation)

Fertige Datei: `Agent-Cockpit-win-x64.exe` unter [Releases](https://github.com/AnRi215/claude-agent-cockpit/releases/latest). Enthält Node und die Oberfläche, braucht weder Docker noch Node.

1. Exe herunterladen und per Doppelklick starten. Die Datei ist nicht signiert: SmartScreen zeigt beim ersten Start „Der Computer wurde durch Windows geschützt“ → „Weitere Informationen“ → „Trotzdem ausführen“.
2. Es öffnet sich ein eigenes Fenster „Agent Cockpit“, ohne Konsole und ohne Browser-Tab. Bis der Server bereit ist, steht dort „Starte Cockpit …“; scheitert der Start, zeigt das Fenster den Fehler.
3. Fenster schließen beendet das Cockpit und den Server, den die App gestartet hat. Läuft auf dem Port schon ein Cockpit, zeigt das Fenster dieses an. Ein zweiter Start holt das offene Fenster nach vorne.
4. Fenstergröße und -position, Zoom und die Einstellungen im Cockpit bleiben erhalten.
5. Das Fenster braucht die Laufzeit Microsoft Edge WebView2. Sie ist unter Windows 10 und 11 vorinstalliert; fehlt sie, zeigt die App einen Hinweis. Download: [developer.microsoft.com/microsoft-edge/webview2](https://developer.microsoft.com/microsoft-edge/webview2/).
6. Transcripts: `%USERPROFILE%\.claude\projects` (oder `%CLAUDE_CONFIG_DIR%\projects`, falls gesetzt).
7. Anderer Port: in `cmd` `set COCKPIT_PORT=4791` und danach die Exe aus demselben Fenster starten.
8. Log, entpackter Server und Fensterdaten: `%LOCALAPPDATA%\Agent Cockpit` (Log: `cockpit.log`). Deinstallieren: Exe und diesen Ordner löschen.

Selbst bauen (auf macOS oder Windows, Node 22.12 oder neuer): `npm ci && npm run package:win`. Ergebnis: `dist/win/Agent-Cockpit-win-x64.exe`. Das Skript lädt die zur laufenden Node-Version passende offizielle `node.exe` von nodejs.org, prüft deren SHA-256, setzt Icon und Versionsinfo und bettet Server und Oberfläche als Single Executable Application ein.

## Ausprobieren

Einen **leeren Ordner** in VS Code öffnen, eine neue Claude-Code-Session starten, daneben das Cockpit unter http://127.0.0.1:4790 öffnen und den Prompt unten einfügen. Nach wenigen Sekunden steht links der Master, fünf Agents (drei Haiku, zwei Sonnet) erscheinen als Spalten, rechts ein Hintergrund-Task als TASK-Reiter. Der Lauf dauert etwa zwei Minuten und schreibt nur in einen neuen Ordner `cockpit-demo/`, der danach gelöscht werden kann.

Tipp: Für diese Session Dateiänderungen und Bash erlauben (oder Auto-Modus), sonst wartet jeder Schritt auf eine Freigabe.

```text
Das ist ein Demo-Lauf für Agent Cockpit. Arbeite ausschließlich in einem neuen Ordner cockpit-demo/ im aktuellen Projekt. Nichts installieren, nichts aus dem Netz laden, keine anderen Dateien anfassen.

1. Starte zuerst einen Shell-Befehl im Hintergrund (run_in_background), der 2 Minuten lang alle 10 Sekunden "tick N" ausgibt und sich dann beendet, z. B. for i in $(seq 1 12); do echo "tick $i"; sleep 10; done (ohne Bash das PowerShell-Gegenstück).

2. Starte direkt danach diese fünf Subagents parallel, alle auf einmal:
   - Modell haiku, „Dichter“: schreibe drei kurze Gedichte über Leuchttürme nach cockpit-demo/gedichte/, je Gedicht eine Datei.
   - Modell haiku, „Listen“: schreibe drei Dateien nach cockpit-demo/listen/: 10 Obstsorten, 10 Städte, 10 Farben.
   - Modell haiku, „Zähler“: schreibe cockpit-demo/zahlen.md mit einer Tabelle der Quadrat- und Kubikzahlen von 1 bis 20, lies sie danach wieder ein und prüfe jede Zeile.
   - Modell sonnet, „Entwickler“: schreibe ein JavaScript-Modul ohne Abhängigkeiten cockpit-demo/calc.js (addieren, subtrahieren, multiplizieren, dividieren, mit Fehler bei Division durch null) und cockpit-demo/calc.test.js nur mit node:assert, lies beide wieder ein und prüfe sie.
   - Modell sonnet, „Prüfer“: warte, bis Dateien in cockpit-demo/ auftauchen, lies dann jede vorhandene Datei und schreibe cockpit-demo/PRUEFUNG.md mit einer Anmerkung pro Datei.
   Jeder Subagent arbeitet in mindestens vier getrennten Schritten, schreibt vor jedem Schritt eine Statuszeile und führt zwischen den Schritten sleep 10 aus, damit jeder etwa 1,5 Minuten läuft.

3. Wenn alle Subagents fertig sind und der Hintergrundbefehl beendet ist, lies seine Ausgabe und antworte mit einer kurzen Tabelle: Agent, Modell, geschriebene Dateien, Dauer.
```

## Konfiguration (optional)

`.env.example` nach `.env` kopieren und anpassen:

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `COCKPIT_PORT` | `4790` | Port auf dem Host. Er wird immer nur an `127.0.0.1` gebunden. |
| `COCKPIT_AUTOSTART` | leer | `true` = Container startet nach einem Neustart von Docker wieder (`restart: unless-stopped`). Leer lassen oder Zeile löschen = kein Autostart. Achtung: Jeder nicht-leere Wert schaltet Autostart ein, auch `false`. |
| `COCKPIT_PROJECTS_DIR` | `~/.claude/projects` | Quelle der Transcripts, z. B. `./sim-data` für den Simulator. |
| `COCKPIT_HISTORY_HOURS` | `24` | Nur Sessions, die in diesem Zeitraum geschrieben wurden, werden geladen. |
| `COCKPIT_POLL_MS` | `1000` | Scan-Intervall in Millisekunden. |

Nach Änderungen: `docker compose up -d --force-recreate`.

## Hooks aktivieren (optional, schneller)

Der Installer ändert ohne ausdrückliches `--apply` nie etwas. Empfohlen ist die Installation pro Projekt, nicht global.

```sh
node hooks/install-hooks.mjs                                                    # nur Snippet und Anleitung zeigen
node hooks/install-hooks.mjs --target ~/Projekte/mein-projekt/.claude/settings.local.json            # Trockenlauf mit Diff
node hooks/install-hooks.mjs --target ~/Projekte/mein-projekt/.claude/settings.local.json --apply    # eintragen, mit Sicherung
node hooks/install-hooks.mjs --target ~/Projekte/mein-projekt/.claude/settings.local.json --uninstall --apply   # wieder entfernen
```

Eingetragen werden HTTP-Hooks (`type: "http"`, Timeout 2 s, `onFailure: "continue"`) für `SubagentStart`, `SubagentStop`, `PreToolUse`, `PostToolUse`, `Stop`, `SessionEnd`, `Notification` an `http://127.0.0.1:4790/hook?src=cockpit`. `SessionStart` wird nicht registriert, weil HTTP-Hooks dort nicht unterstützt werden. Der Endpunkt antwortet immer sofort mit `200` und leerem Body; läuft das Cockpit nicht, behandelt Claude Code das als nicht blockierenden Fehler und arbeitet normal weiter.

**Wichtig:** Laut Dokumentation übernimmt Claude Code geänderte Einstellungen meist ohne Neustart. Falls die Hooks nicht ankommen (`hookEvents` in `/api/debug` bleibt leer), eine **neue Session** starten.

Globale Installation (`~/.claude/settings.json`) verweigert der Installer, außer mit `--i-know-this-is-global`.

## Kontingent-Balken aktivieren (optional)

Die Balken für das 5-Stunden- und das Wochenlimit stammen aus der Statuszeile von Claude Code. Der Installer trägt dafür `statusLine` mit einem `curl`-Einzeiler ein, der die Statuszeilen-Daten an `http://127.0.0.1:4790/statusline?src=cockpit` schickt (an einem eingestellten Proxy vorbei) und die Antwort des Cockpits als Statuszeile zeigt. Wie bei den Hooks ändert er ohne `--apply` nichts; empfohlen ist die Installation pro Projekt.

```sh
node hooks/install-hooks.mjs --statusline                                                                         # nur Snippet zeigen
node hooks/install-hooks.mjs --statusline --target ~/Projekte/mein-projekt/.claude/settings.local.json            # Trockenlauf mit Diff
node hooks/install-hooks.mjs --statusline --target ~/Projekte/mein-projekt/.claude/settings.local.json --apply    # eintragen, mit Sicherung
node hooks/install-hooks.mjs --statusline --target ~/Projekte/mein-projekt/.claude/settings.local.json --uninstall --apply   # wieder entfernen
```

- Eine schon vorhandene fremde Statuszeile überschreibt der Installer nie (Exit-Code 4). `--uninstall` entfernt nur die eigene.
- Nur Claude Code im Terminal führt die Statuszeile aus, die VS-Code-Erweiterung nicht.
- Limit-Daten liefern nur Claude.ai-Pläne Pro, Max und Ultra. Ohne sie zeigt das Cockpit nur die Token-Zahlen.
- Farben der Balken: grün unter 70 %, orange 70 bis 84 %, rot ab 85 %.
- Das Cockpit liest keine OAuth-Tokens und baut keine Verbindungen nach außen auf. Die Werte liegen nur im Speicher und stehen nie im Log. Läuft das Cockpit nicht, bleibt die Zeile leer; Claude Code arbeitet normal weiter.

## Diagnose

```sh
curl -s http://127.0.0.1:4790/api/debug
```

Liefert nur Zähler und Metadaten, keine Texte, Prompts oder Pfade: Anzahl Sessions, Agents je Status, übersprungene Zeilen, letzter Scan, empfangene Hook-Events je Typ, Fertig-Signale je Quelle, Fehlerklassen. Diese Ausgabe kann gefahrlos weitergegeben werden.

## Tests

```sh
npm ci
npm test                 # Unit-, Integrations-, Installer-, Sicherheits- und Oberflächen-Tests (Playwright)
npm run test:docker      # Ende-zu-Ende mit Docker und Simulator (ersetzt kurz den laufenden Container)
npm run check:repo       # prüft, dass keine echten Pfade oder Session-IDs im Repo stehen
npm run test:mac         # Mac-Starter (launcher.sh)
```

Playwright nutzt ein projektlokales Chromium (`PLAYWRIGHT_BROWSERS_PATH=0`). Einmalig installieren mit `PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium`.

## Simulator

Erzeugt synthetische Sessions im Format von `~/.claude/projects`, schreibt zeitversetzt und in Teilstücken und kann Hooks senden.

```sh
node simulator/run.mjs --scenario workflow16 --target ./sim-data --clean
COCKPIT_PROJECTS_DIR=./sim-data docker compose up -d --force-recreate
```

Szenarien: `single`, `team`, `workflow16`, `workflow150`, `chaos`. Optionen: `--speed <n>`, `--once` (Endzustand sofort), `--loop`, `--seed <n>`, `--hook-url http://127.0.0.1:4790/hook?src=cockpit`, `--hook-drop <0..1>`, `--hook-delay-ms <n>`.

## Bedienung

- Kopfzeile: Projekt, Session (Standard: automatisch die neueste aktive), Zähler, Verbindungsanzeige, Zeit des letzten Ereignisses.
- Beendete Agents liegen als Karteikarten am unteren Rand (höchstens zwei Reihen). Passen nicht alle hinein, wird die letzte Karte zu „… +N“: Klick klappt den Bereich auf (höchstens ein Drittel der Fensterhöhe, darin scrollen). „Einklappen“ oder Escape schließt ihn wieder.
- Aktive Agents stehen als Spalten in voller Höhe nebeneinander rechts vom Master, nie übereinander. Maßeinheit ist die Karteikarte unten (U = Kartenbreite plus Abstand): Der Master ist 2 U breit. Ein oder zwei Agents füllen die Reihe ganz, bis auf einen Abstand zum rechten Rand oder zur Seitenleiste. Nur auf sehr breiten Bildschirmen greifen Obergrenzen (ein Agent 6 U, zwei je 3,5 U), der Rest bleibt dann rechts frei. Ab drei teilen sie sich den Platz gleich, mindestens 2 U; danach blättert die Reihe waagerecht. Passen die Spalten nur wegen der Seitenleiste nicht mehr, geben sie deren Breite ab, statt zu blättern.
- Blättern: ◀ ▶ am unteren Rahmen, Pfeiltasten ←/→ (Bild auf/ab seitenweise), Umschalt+Mausrad oder Trackpad. Die Reihe gleitet weich und rastet nach der Geste auf einem Spaltenanfang ein.
- Reihenfolge: Die Reihe sortiert sich selbst, aktive Agents wandern nach links. Bewertet wird Status, Aktivität der letzten Sekunden und das Modell. Geprüft wird höchstens alle 10 Sekunden; getauscht wird nur bei einem klaren Vorsprung über etwa 9 Sekunden, alle Änderungen in einem Schritt. Eine bewegte Spalte bleibt danach mindestens 20 Sekunden stehen und blinkt kurz auf. Die Spalte unter dem Mauszeiger oder mit Tastaturfokus bewegt sich nicht.
- Klick auf eine Karteikarte klappt den Agent als Spalte auf, immer am ersten freien Platz rechts neben den angehefteten; die zuletzt geöffnete steht vorn. `[×]` oder ein Klick auf die Kopfzeile schließt sie wieder.
- Titelleiste jeder Spalte: die Reißzwecke heftet sie fest neben den Master (bleibt beim Blättern stehen, Reißzwecke im Titel), erneut gedrückt löst es sie. `[—]` minimiert einen laufenden Agent zu einem senkrechten Reiter am rechten Rand; ein Klick darauf stellt ihn wieder her. Angeheftet und minimiert wird je Session gemerkt.
- Angeheftete Spalten umsortieren: etwa eine Drittelsekunde irgendwo auf die Spalte drücken, dann ziehen und loslassen; Escape bricht ab. Mit Tastatur: Spalte fokussieren, Alt+←/→.
- Hintergrund-Tasks sind nie Spalten. Laufende stehen als TASK-Reiter am rechten Rand, beendete als TASK-Karte unten. Ein Klick zeigt Befehl, Status, Dauer und den startenden Agent. Die Ausgabe eines Tasks wird nicht gelesen.
- Shortcuts: `a` Nur aktive, `z` Alle zuklappen, `1` Master minimieren/wiederherstellen, `m` Animationen aus (automatisch aus bei reduzierter Bewegung), `c` Farbe Auto/dunkel/hell (Auto folgt dem System und wechselt mit ihm; Standard), `v` Modus (Standard, 2 oder 3 Zeilen), `e` Export, `f` Vollbild (ohne Kopfzeile und Master, für einen zweiten Monitor; Escape beendet), `p` Pets an/aus, `y` Clawds füttern (Napf mit Tokens; Tokens auf ein Pet ziehen, nach fünf ist es satt; Escape schließt), `h` Hilfe (Rollen, Agent-Farben, Status, Shortcuts). In der Kopfzeile stehen nur `c`, `v`, `f`, `y` und `h`; die übrigen Tasten (`a`, `z`, `1`, `m`, `e`, `p`) wirken trotzdem und stehen in der Hilfe.
- Token-Verbrauch: Je Agent und je Session werden die Tokens angezeigt; ein Tooltip zeigt die Aufteilung (Eingabe, Ausgabe, Cache). Gezählt wird aus dem vollständigen Transcript, auch bei langen Sessions.
- Kontingent: 5-Stunden- und Wochenlimit als Fortschrittsbalken, nur mit eingetragener Statuszeile (siehe oben).
- Clawds füttern: `y` oder der Knopf „füttern“ öffnet einen verschiebbaren Napf mit Tokens. Die Clawds (die Pets, an/aus mit `p`) laufen heran; Tokens per Ziehen auf ein Clawd legen, nach fünf ist es satt und geht nach Hause. `y` oder Escape schließt den Napf.
- Fokusring: erscheint nur bei Tastaturbedienung, nicht nach Mausklicks.
- Sprache: Deutsch, wenn die Browsersprache mit `de` beginnt, sonst Englisch; umschaltbar mit `DE | EN` in der Hilfe, gespeichert in `cockpit.lang`.
- Der Zähler „Fehler“ in der Kopfzeile zählt gescheiterte Agents und gescheiterte Hintergrund-Tasks.
- Alles ist per Tastatur bedienbar (Tab, Enter, Leertaste).

## Sicherheit

- Port nur an `127.0.0.1` veröffentlicht (fest im Compose-File).
- Server lehnt fremde `Host`-Header ab (Schutz vor DNS-Rebinding) und prüft `Origin` bei Stream und Hook. Kein CORS.
- Mount `:ro`, kein Docker-Socket, Container ohne root, Root-Dateisystem nur lesbar, `cap_drop: ALL`, `no-new-privileges`, Speicher- und CPU-Limit.
- Strenge Content-Security-Policy ohne `unsafe-inline`; alle Texte werden als reiner Text dargestellt.
- Keine ausgehenden Verbindungen, keine externen Schriften oder Skripte.
- Logs enthalten nur Ereignisnamen, Zahlen und Fehlerklassen.

## Deinstallation

```sh
node hooks/install-hooks.mjs --target <projekt>/.claude/settings.local.json --uninstall --apply   # falls Hooks installiert
node hooks/install-hooks.mjs --statusline --target <projekt>/.claude/settings.local.json --uninstall --apply   # falls Statuszeile installiert
docker compose down --rmi local --volumes
rm -rf sim-data tmp node_modules dist
```

Danach kann der Ordner `claude-agent-cockpit/` gelöscht werden.

## Aufbau

Siehe [ARCHITECTURE.md](ARCHITECTURE.md) (Schnittstellen, Datenformat-Annahmen, Statusmodell) und [DECISIONS.md](../DECISIONS.md) (Entscheidungsprotokoll). Alle Annahmen über das nicht dokumentierte Transcript-Format stehen in `server/src/transcript-adapter.ts`.

## Lizenz

Copyright (C) 2026 AnRi215. Lizenziert unter der [GNU Affero General Public License, Version 3](../LICENSE) (AGPL-3.0-only), ohne jede Gewährleistung. Wer eine geänderte Fassung über ein Netzwerk für andere erreichbar betreibt, muss ihnen den Quellcode anbieten. Die Release-Dateien enthalten Fremdsoftware unter eigenen Lizenzen, u. a. die Node.js-Laufzeit, Fastify und React (jeweils MIT); die vollständigen Texte stehen in `THIRD-PARTY-NOTICES.txt` an jedem Release (erzeugt mit `npm run notices`).

Inoffizielles Community-Projekt, nicht mit Anthropic verbunden. Claude und Claude Code sind Marken von Anthropic, PBC.
