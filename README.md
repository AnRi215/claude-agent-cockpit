<div align="center">

<img src="web/public/icon-192.png" alt="Agent Cockpit icon" width="96" height="96">

# Agent Cockpit

**See what your Claude Code agents are doing, live, side by side.**

A local, read-only dashboard: the main session on the left, one live column per subagent next to it, finished agents as index cards along the bottom.

[![Release](https://img.shields.io/github/v/release/AnRi215/claude-agent-cockpit?sort=semver&color=d97757)](https://github.com/AnRi215/claude-agent-cockpit/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/AnRi215/claude-agent-cockpit/total?color=d97757)](https://github.com/AnRi215/claude-agent-cockpit/releases)
[![Last commit](https://img.shields.io/github/last-commit/AnRi215/claude-agent-cockpit)](https://github.com/AnRi215/claude-agent-cockpit/commits/main)
[![Issues](https://img.shields.io/github/issues/AnRi215/claude-agent-cockpit)](https://github.com/AnRi215/claude-agent-cockpit/issues)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue)](LICENSE)
[![Stars](https://img.shields.io/github/stars/AnRi215/claude-agent-cockpit?style=social)](https://github.com/AnRi215/claude-agent-cockpit/stargazers)

[![Node.js >=22.12](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)](https://fastify.dev)
[![Docker](https://img.shields.io/badge/Docker-compose-2496ED?logo=docker&logoColor=white)](#docker)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Docker-lightgrey)](#install)

[![Download for macOS](https://img.shields.io/badge/Download-macOS_(Apple_Silicon)-000000?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/AnRi215/claude-agent-cockpit/releases/latest/download/Agent-Cockpit-mac-arm64.dmg)
[![Download for Windows](https://img.shields.io/badge/Download-Windows_(x64)-0078D4?style=for-the-badge)](https://github.com/AnRi215/claude-agent-cockpit/releases/latest/download/Agent-Cockpit-win-x64.exe)
[![Run with Docker](https://img.shields.io/badge/Run_with-Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white)](#docker)

English · [Deutsch](docs/README.de.md)

</div>

![Agent Cockpit with a team of six agents](docs/screenshots/team-live-6-tiles-1920x1080.png)

## Why

Claude Code can fan out work to subagents, teams and workflows with dozens of parallel agents. In the editor you only see a summary. Agent Cockpit shows every agent's text stream, tool calls and status as it happens, without a terminal multiplexer and without touching your Claude Code setup.

- **Read-only.** It only reads the transcripts under `~/.claude/projects`. No input field, no control over agents, nothing is sent to Claude Code.
- **Local only.** Binds to `127.0.0.1`. No database, no cloud, no telemetry, no outgoing connections.
- **Zero setup per session.** Every new Claude Code session appears automatically. Optional hooks make updates faster.
- **Scales.** Tested with 150 parallel workflow agents.

## Features

| | |
| --- | --- |
| **Live columns** | One full-height column per running agent with status, model, runtime, text stream and tool calls in the familiar `⏺` / `⎿` style. |
| **Finished agents** | Collapse into index cards along the bottom; click one to open it again. |
| **Smart ordering** | Active agents drift to the left, calmly: no jumping while you read. |
| **Pin, minimize, reorder** | Pin columns next to the main session, minimize them to side tabs, drag pinned columns into place. |
| **Background tasks** | Running and finished shell tasks as separate tabs and cards. |
| **Many sessions** | Switch between projects and sessions; by default the newest active one is shown. |
| **Light and dark** | Follows the system, or toggle with `c`. Full-screen mode `f` for a second monitor. |
| **Keyboard first** | Everything works with the keyboard; press `h` for help. English and German UI. |
| **Token usage** | Tokens per agent and per session, with a breakdown tooltip (input, output, cache). Counted from the full transcript, also for long sessions. |
| **Account quota** | 5-hour and weekly limit as progress bars (green below 70 %, orange 70-84 %, red from 85 %). Optional, see [account quota](#optional-account-quota). |
| **Clawds** | Small pixel pets walk along the columns (toggle with `p`). Press `y` or the feed button to open a bowl of tokens and drag them onto the Clawds; after five they are full and go home. |
| **Export** | Press `e` to save the current session as text. |

![Workflow with 16 agents](docs/screenshots/workflow16-1920x1080.png)

## Install

Pick one. All three show the dashboard at **http://127.0.0.1:4790**.

### macOS app

Download [`Agent-Cockpit-mac-arm64.dmg`](https://github.com/AnRi215/claude-agent-cockpit/releases/latest/download/Agent-Cockpit-mac-arm64.dmg) (Apple Silicon), open it and drag **Agent Cockpit** into **Applications**. It is a native window app with Node bundled; no Docker or Node needed.

The app is not notarized, so macOS blocks the first launch of a downloaded copy. Either:

- open it once, close the warning, then **System Settings → Privacy & Security → Open Anyway**, or
- remove the quarantine flag: `xattr -dr com.apple.quarantine "/Applications/Agent Cockpit.app"`

Closing the window stops the server. Logs: `~/Library/Logs/Agent Cockpit/cockpit.log`.

### Windows

Download [`Agent-Cockpit-win-x64.exe`](https://github.com/AnRi215/claude-agent-cockpit/releases/latest/download/Agent-Cockpit-win-x64.exe) and double-click it. No installation, no Node needed.

The exe is not code-signed, so SmartScreen may show *"Windows protected your PC"*: click **More info → Run anyway**.

It opens its own app window (no console, no browser tab). Closing the window stops the server. A second launch brings the open window to the front. Window size and position, zoom and the cockpit settings are remembered. The window needs the Microsoft Edge WebView2 runtime, which is preinstalled on Windows 10 and 11; if it is missing, install it from [developer.microsoft.com/microsoft-edge/webview2](https://developer.microsoft.com/microsoft-edge/webview2/). Logs and app data: `%LOCALAPPDATA%\Agent Cockpit` (log: `cockpit.log`).

### Docker

```sh
git clone https://github.com/AnRi215/claude-agent-cockpit.git
cd claude-agent-cockpit
docker compose up -d
```

Stop with `docker compose down`. The container mounts `~/.claude/projects` read-only, runs as non-root with a read-only root file system, all capabilities dropped and memory/CPU limits.

## Try it

Open an **empty folder** in VS Code, start a new Claude Code session, open the cockpit at http://127.0.0.1:4790 next to it and paste the prompt below. Within seconds the main session appears on the left, five agents (three Haiku, two Sonnet) open as columns, and a background task shows up as a TASK tab on the right. The run takes about two minutes and only writes into a new `cockpit-demo/` folder, which you can delete afterwards.

Tip: allow file edits and Bash for this session (or use auto mode), otherwise every step waits for a permission prompt.

```text
This is a demo run for Agent Cockpit. Work only inside a new folder cockpit-demo/ in the current project. Do not install anything, do not use the network and do not touch any other files.

1. First start a background shell command (run_in_background) that prints "tick N" every 10 seconds for 2 minutes and then exits, e.g. for i in $(seq 1 12); do echo "tick $i"; sleep 10; done (use the PowerShell equivalent if Bash is not available).

2. Right after that, spawn these five subagents in parallel, all in one go:
   - model haiku, "Poet": write three short poems about lighthouses into cockpit-demo/poems/, one file per poem.
   - model haiku, "Lister": write three files into cockpit-demo/lists/: 10 fruits, 10 cities, 10 colors.
   - model haiku, "Counter": write cockpit-demo/numbers.md with a table of the squares and cubes of 1 to 20, then read it back and check every row.
   - model sonnet, "Coder": write a dependency-free JavaScript module cockpit-demo/calc.js (add, subtract, multiply, divide, with an error on division by zero) and cockpit-demo/calc.test.js using only node:assert, then read both back and review them.
   - model sonnet, "Reviewer": wait until files appear in cockpit-demo/, then read every file that exists and write cockpit-demo/REVIEW.md with one remark per file.
   Every subagent works in at least four separate steps, writes a one-line status before each step and runs sleep 10 between steps, so that each one takes about 1.5 minutes.

3. When all subagents are done and the background command has finished, read its output and answer with a short table: agent, model, files written, duration.
```

## Configuration

All settings are optional environment variables (for Docker: copy `.env.example` to `.env`).

| Variable | Default | Meaning |
| --- | --- | --- |
| `COCKPIT_PORT` | `4790` | Port, always bound to `127.0.0.1` only. |
| `COCKPIT_HISTORY_HOURS` | `24` | Only sessions written within this window are loaded. |
| `COCKPIT_POLL_MS` | `1000` | Scan interval in milliseconds. |
| `COCKPIT_PROJECTS_DIR` | `~/.claude/projects` | Transcript source for Docker (e.g. `./sim-data` for the simulator). |
| `COCKPIT_DATA_DIR` | `~/.claude/projects` | Transcript source for the macOS and Windows apps. |
| `COCKPIT_AUTOSTART` | empty | Docker only: `true` restarts the container with Docker. |

## Optional: hooks for faster updates

Without hooks the cockpit polls the transcripts once per second. With Claude Code HTTP hooks, starts, stops and tool calls arrive instantly. The installer needs Node and never changes anything without `--apply`; per-project installation is recommended.

```sh
node hooks/install-hooks.mjs --target path/to/project/.claude/settings.local.json            # dry run with diff
node hooks/install-hooks.mjs --target path/to/project/.claude/settings.local.json --apply    # install (with backup)
node hooks/install-hooks.mjs --target path/to/project/.claude/settings.local.json --uninstall --apply
```

The hooks post to `http://127.0.0.1:4790/hook` with a 2 s timeout and `onFailure: "continue"`, so Claude Code keeps working normally when the cockpit is not running.

## Optional: account quota

The 5-hour and weekly limit bars come from the Claude Code status line. The installer adds a `statusLine` entry that posts the status data to `http://127.0.0.1:4790/statusline?src=cockpit` with `curl` (bypassing any configured proxy) and shows the cockpit's reply as the status line. It never overwrites a status line you already have (exit code 4) and changes nothing without `--apply`; per-project installation is recommended.

```sh
node hooks/install-hooks.mjs --statusline --target path/to/project/.claude/settings.local.json            # dry run with diff
node hooks/install-hooks.mjs --statusline --target path/to/project/.claude/settings.local.json --apply    # install (with backup)
node hooks/install-hooks.mjs --statusline --target path/to/project/.claude/settings.local.json --uninstall --apply
```

- Only Claude Code in the terminal runs status lines, not the VS Code extension.
- Only Claude.ai Pro, Max and Ultra plans report rate limits. Without them the cockpit shows token numbers only.
- The cockpit reads no OAuth tokens and makes no outgoing connections. Quota values stay in memory and are never logged.
- If the cockpit is not running, the status line stays empty and Claude Code works normally.

## Security and privacy

- Listens on `127.0.0.1` only; rejects foreign `Host` headers (DNS rebinding) and checks `Origin` on the stream and hook endpoints. No CORS.
- Strict Content Security Policy without `unsafe-inline`; all transcript text is rendered as plain text.
- No external fonts, scripts or requests.
- Logs contain only event names, counters and error classes. `GET /api/debug` returns counters and metadata only and is safe to share.

## Development

```sh
npm ci
npm test               # unit, integration, installer, security and Playwright UI tests
npm run sim -- --scenario workflow16 --target ./sim-data --clean   # synthetic sessions
npm run package:mac    # macOS app (on a Mac, needs Xcode Command Line Tools)
npm run package:win    # Windows exe (on macOS or Windows)
npm run notices        # dist/THIRD-PARTY-NOTICES.txt for a release
```

Playwright uses a project-local Chromium: `PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium`.

The Windows build is a [Node.js single executable application](https://nodejs.org/api/single-executable-applications.html): the server is bundled into one file, the web UI is embedded as assets, and the official `node.exe` matching your Node version is downloaded from nodejs.org and verified against its SHA-256 checksum.

More: [architecture](docs/ARCHITECTURE.md) · [decision log](DECISIONS.md) · [detailed German guide](docs/README.de.md) (all in German).

## License

Copyright (C) 2026 AnRi215

Agent Cockpit is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0-only). It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

If you run a modified version where others can reach it over a network, the AGPL requires you to offer them its source code. The release binaries bundle third-party software under its own licenses, including the Node.js runtime, Fastify and React (all MIT); the full texts are in `THIRD-PARTY-NOTICES.txt`, attached to every release.

## Disclaimer

Unofficial community project. Not affiliated with, endorsed by or sponsored by Anthropic. Claude and Claude Code are trademarks of Anthropic, PBC. The transcript format it reads is undocumented and may change; all assumptions live in [`server/src/transcript-adapter.ts`](server/src/transcript-adapter.ts).
