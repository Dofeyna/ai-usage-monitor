# AI Usage Monitor (Herdr Mod)

A native [Herdr](https://herdr.dev) pane and floating window mod for monitoring AI subscription quotas, remaining percentages, rolling reset timers, and AI Credits — starting with **Google Antigravity** (`agy`) and structured cleanly to add **Claude Code**, **Grok**, and **Codex**.

## Features

- **Live Antigravity Quotas & Credits** — Queries the official `agy -p "/usage" --output-format json` and `agy -p "/credits" --output-format json` commands in parallel (zero LLM turns, zero tokens consumed).
- **Remote Herdr Machine Support** — Automatically targets the active space's Herdr machine (`exec(..., { on: machine })`), with a clickable machine pill in the header to switch between `auto`, `local`, and any connected remote machine.
- **Clear Visual Meters** — Shows 5-hour and weekly remaining percentages per model group (`Gemini Models`, `Claude and GPT models`), reset countdowns + local clock times, and AI Credits balance.
- **Instant Open with Cache** — Caches your last reading per `(machine, provider)` in `localStorage` so opening the pane renders immediately while fresh data syncs in the background.
- **Native Herdr Integration** — Follows your active Herdr theme automatically and supports Split Pane, New Tab, Floating Window overlay, Command Palette actions, and keyboard shortcuts.

## Repository Layout (`herdr.dev/mods` compatible)

```text
ai-usage-monitor/
├── RECIPE.md                     # Herdr mod recipe for herdr.dev/mods
├── keys.json                     # Suggested keybinding (Cmd+Shift+U)
├── preview.png                   # Screenshot (add via `herdr-app shot preview.png`)
├── mods/
│   └── ai-usage-monitor/
│       ├── mod.json              # Mod metadata, focusable, overlay, palette actions
│       ├── main.js               # Native GPUI view
│       ├── format.js             # Formatting & threshold helpers
│       ├── icons/                # Tinted SVG icons
│       └── providers/            # Pluggable provider modules (antigravity, claude, grok, codex)
└── scripts/
    └── install.sh                # Links mod into ~/.config/herdr-app/mods/ and checks it
```

## Installation

### Option 1: Install locally on the machine running Herdr.app

```sh
git clone https://github.com/<your-username>/ai-usage-monitor.git ~/Development/ai-usage-monitor
~/Development/ai-usage-monitor/scripts/install.sh --with-keybind
```

### Option 2: Copy from a remote Herdr machine over `hc`

If you developed or cloned this repo on a remote machine (like a Mac mini) connected to Herdr on your laptop:

```sh
mkdir -p ~/Development && \
hc exec --on <machine-name> 'tar -czf - -C ~/Development ai-usage-monitor | base64' | \
base64 -d | tar -xzf - -C ~/Development && \
~/Development/ai-usage-monitor/scripts/install.sh --with-keybind
```

## Usage in Herdr

- **`Cmd+Shift+U`** (macOS) / **`Ctrl+Shift+U`** (Linux) — Open AI Usage Monitor as a right split pane.
- **Command Palette (`Cmd+Shift+P`)** — Search **"AI Usage"** for Split Right, Split Down, New Tab, or Toggle Floating Window.
- **Inside the pane**:
  - `r` — Refresh active provider
  - `1`–`4` — Switch between Antigravity, Claude Code, Grok, and Codex
  - `Esc` — Close when opened as a floating overlay

## Publishing to `herdr.dev/mods`

1. Open the pane in Herdr and capture a screenshot:
   ```sh
   herdr-app shot preview.png
   ```
   (Crop to the pane or keep the full Herdr frame, then commit `preview.png` to the repo root.)
2. Push this repository to a **public** GitHub repo.
3. Add the GitHub repository topic **`herdr-mod`**.
4. Herdr's directory at `https://herdr.dev/mods` automatically indexes public repos with the `herdr-mod` topic within the hour.

## Adding Future Providers (Claude Code, Grok, Codex)

1. Open `mods/ai-usage-monitor/providers/claude.js`, `grok.js`, or `codex.js`.
2. Implement `async fetch({ exec, home, readTextFile, machine })` returning the normalized snapshot shape documented in `mods/ai-usage-monitor/providers/index.js`.
3. Set `implemented: true`.
4. Save — Herdr hot-reloads the mod automatically.
