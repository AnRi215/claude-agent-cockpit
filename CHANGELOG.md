# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [1.1.0] - 2026-12-08

### Added
- Token usage per agent and per session with a breakdown tooltip, counted from the full transcript, also for long sessions.
- Account quota (5-hour and weekly window) as progress bars, fed by the Claude Code status line. Install it with `node hooks/install-hooks.mjs --statusline` (dry run by default, `--apply`, `--uninstall`); an existing foreign status line is never overwritten. No OAuth tokens are read and no outgoing connections are made.
- Feeding the Clawds: key `y` or the feed button opens a draggable bowl of tokens; Clawds walk over, are full after five tokens and go home.

### Changed
- Windows: the exe is now a native app window (WebView2) instead of a console plus browser tab. Closing the window stops the server, a second launch focuses the open window, window size, zoom and settings are remembered. Needs the WebView2 runtime (preinstalled on Windows 10 and 11).
- The focus ring is shown only for keyboard navigation.

## [1.0.0] - 2026-12-07

Initial public release.

### Added
- Live dashboard: main session plus one column per subagent, finished agents as cards, background tasks, many sessions, light and dark theme, keyboard shortcuts, English and German UI, text export.
- macOS app (Apple Silicon), Windows exe and Docker image.
- Optional Claude Code HTTP hooks for faster updates, with an installer that previews every change.
- License: AGPL-3.0.
