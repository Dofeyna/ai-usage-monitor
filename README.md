# AI Usage Monitor (Herdr Mod)

A native [Herdr](https://herdr.dev) pane, floating window, and bottom status-bar glimpse mod for monitoring AI coding subscription quotas, remaining percentages, rolling reset timers, and credits across **Google Antigravity**, **Claude Code**, **Grok**, and **OpenAI Codex**.

## Features

- **All 4 AI Coding Subscriptions (Zero Tokens Burned)**:
  - **Antigravity (`AGY`)** — Queries `agy -p "/usage" --output-format json` and `agy -p "/credits" --output-format json`.
  - **Claude Code (`CLD`)** — Reads the freshest Claude.ai OAuth token on the target machine (macOS Keychain or `~/.claude/.credentials.json`, read-only without touching refresh tokens) and queries `/api/oauth/usage` for 5-hour, 7-day, and model-scoped limits.
  - **Grok (`GRK`)** — Queries `grok usage --json` and `grok whoami --format json`.
  - **Codex (`CDX`)** — Queries Codex's official JSON-RPC app-server (`codex app-server --stdio` → `account/rateLimits/read`) for 5-hour, weekly, and reset-credit status.
- **Bottom Bar Glimpse + HoverCard** — Optional quiet status-bar strip (`AGY 95% · CLD 97% · GRK 98% · CDX 99%`) docked right beside Herdr's `workspace-status` bar. Automatically hides providers that aren't installed on the active space's machine, dynamically sizes/hides itself so no space is wasted, highlights the agent running in your active pane, shows an inline reset countdown + one-time sound alert if a quota drops to `≤ 20%`, and opens a compact read-only hover card with 5h/7d windows, account/plan tags, credits, burn-rate pace ETA, and host health (`CPU / RAM / Tailscale`).
- **Persistent Cross-Tab Side Panel** — Docked inside the `main-usage` layout beside your tabs (`Cmd+Shift+U` / `Ctrl+Shift+U`) so opening the full monitor keeps it visible across every tab and space.
- **Multi-Account & Multi-Machine Support** — Compare accounts across all connected Herdr machines (`all` mode in the header selector) and/or configure multiple local profiles per provider (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, or isolated profile `HOME` folders) in `~/.config/herdr-app/ai-usage-accounts.json`. All accounts appear stacked together in the panel and hover card, with a compact range/count (`42–97%` or `97%×2`) in the bottom bar.
- **Shared Live Cache** — Shares snapshots between the bottom bar and full panes via Herdr's `shared` state so opening a pane renders immediately and both views stay in sync.
- **Native Herdr Integration** — Follows your active Herdr theme automatically and supports Split Pane, New Tab, Floating Window overlay, Command Palette actions, and keyboard shortcuts.

## Installation (on the machine running Herdr.app)

```sh
git clone https://github.com/Dofeyna/ai-usage-monitor.git ~/Development/ai-usage-monitor
~/Development/ai-usage-monitor/scripts/install.sh --with-keybind --with-bar
```

Flags for `scripts/install.sh`:
- `--with-keybind` — Adds `Cmd+Shift+U` (macOS) / `Ctrl+Shift+U` (Linux) to `~/.config/herdr-app/keys.json`.
- `--with-bar` — Clones Herdr's default `main` layout to a personal `main-usage` layout (leaving Herdr's shipped `main` untouched), docks the compact usage strip with HoverCard on the bottom bar beside `workspace-status`, and switches to it. (Press `Ctrl+Shift+L` anytime to switch layouts.)

Already cloned? Pull updates and apply the bar layout:
```sh
cd ~/Development/ai-usage-monitor && git pull && ./scripts/install.sh --with-keybind --with-bar
```

## Usage in Herdr

- **Bottom Bar Glimpse** — Always visible on the bottom-right of the `main-usage` layout (auto-hides on spaces with no installed models). Hover to see a compact read-only summary of available providers (remaining %, 5h/7d windows, account/plan, credits, burn-rate pace, reset time, and host CPU/RAM/Tailscale).
- **`Cmd+Shift+U`** (macOS) / **`Ctrl+Shift+U`** (Linux) — Toggle the persistent **AI Usage** side panel (stays visible across all tabs).
- **Command Palette (`Cmd+Shift+P`)** — Search **"AI Usage"** for Toggle Side Panel (All Tabs), Toggle Floating Window, Split Right, Split Down, or New Tab.
- **Inside the pane**:
  - `r` — Refresh all accounts for the active provider
  - `Shift+R` — Reload `ai-usage-accounts.json` and refresh all providers
  - `1`–`4` — Switch between Antigravity, Claude, Grok, and Codex
  - `Esc` — Close when opened as a side panel or floating overlay

## Multi-Account Setup

1. **Across multiple machines (zero config)** — Click the machine pill in the panel header to switch to **`all`** to see your MacBook and remote Herdr machines stacked side by side.
2. **Multiple profiles on the same machine** — Copy `ai-usage-accounts.example.json` to `~/.config/herdr-app/ai-usage-accounts.json` and edit it:

```json
{
  "accounts": [
    { "id": "default", "provider": "claude", "label": "Personal", "machine": "local" },
    { "id": "work", "provider": "claude", "label": "Work", "machine": "local", "configDir": "~/.claude-work" },
    { "id": "work", "provider": "codex", "label": "Work", "machine": "remote-host", "configDir": "~/.codex-work" }
  ]
}
```

- `machine`: `"local"` (or omit) for this computer, a Herdr machine name for a remote host, or `"*"` for every machine.
- `configDir` maps automatically to `CLAUDE_CONFIG_DIR` (Claude, including macOS hashed Keychain lookup), `CODEX_HOME` (Codex), or isolated `HOME` (Antigravity / Grok). You can also pass an arbitrary `"env": { ... }` map.
- Changes to `~/.config/herdr-app/ai-usage-accounts.json` reload automatically within a minute (or press `Shift+R`).

## Repository Layout (`herdr.dev/mods` compatible)

```text
ai-usage-monitor/
├── RECIPE.md                     # Herdr mod recipe for herdr.dev/mods
├── keys.json                     # Suggested keybinding (Cmd+Shift+U)
├── preview.png                   # Screenshot (add via `herdr-app shot preview.png`)
├── mods/
│   └── ai-usage-monitor/
│       ├── mod.json              # Mod metadata, focusable, overlay, palette actions
│       ├── main.js               # Native GPUI view (full pane + bottom bar HoverCard)
│       ├── format.js             # Formatting & threshold helpers
│       ├── icons/                # Tinted SVG icons
│       └── providers/            # antigravity, claude, grok, codex, runtime helpers
└── scripts/
    └── install.sh                # Links mod, optional keybind & bottom-bar layout setup
```
