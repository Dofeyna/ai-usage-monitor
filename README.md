# AI Usage Monitor (Herdr Mod)

A native [Herdr](https://herdr.dev) cross-tab side panel, floating window, and bottom status-bar glimpse mod for monitoring AI subscription quotas, API balances, local model VRAM, local token ROI & cache efficiency, upstream provider incidents, reset timers, burn pace, and host health — with **zero tokens burned**.

## Supported Providers

### Core AI Coding Subscriptions (enabled by default)
- **Antigravity (`AGY`)** — `agy -p "/usage" --output-format json` and `"/credits"` (5-hour/weekly quotas + AI Credits).
- **Claude Code (`CLD`)** — Read-only Claude.ai OAuth usage query (`/api/oauth/usage`) using the freshest token in macOS Keychain (including SHA-256 hashed Keychain services for custom `CLAUDE_CONFIG_DIR`) or `~/.claude/.credentials.json`, never touching refresh tokens.
- **Grok (`GRK`)** — `grok usage --json` and `grok whoami --format json`.
- **Codex (`CDX`)** — Official `codex app-server --stdio` JSON-RPC (`account/rateLimits/read`) for 5-hour/weekly windows, plan, and free reset credits.

### Optional Providers (Opt-in via `+`)
Hidden by default so unused providers never clutter your tabs or run background checks — click **`+`** in the tab bar (or **Profiles** in the header) anytime to add or hide any of the **15 supported providers**:
- **GitHub Copilot (`COP`)** — Read-only `/copilot_internal/user` quota snapshots (premium interactions, chat, completions, monthly reset) via `~/.config/github-copilot/` or `gh auth token`.
- **Cursor (`CUR`)** — Read-only `/api/usage` monthly fast-request quota using your local Cursor desktop login (`state.vscdb`).
- **OpenRouter (`OR`)** — Read-only `/api/v1/credits` and `/api/v1/auth/key` prepaid balance via `OPENROUTER_API_KEY` or `~/.openrouter/api_key`.
- **DeepSeek (`DSK`)** — Official `/user/balance` prepaid wallet balance via `DEEPSEEK_API_KEY` or `~/.deepseek/api_key`.
- **Kimi / Moonshot (`KMI`)** — Official `/v1/users/me/balance` prepaid wallet balance (`.ai` or `.cn`) via `MOONSHOT_API_KEY` or `~/.moonshot/api_key`.
- **Z.ai / GLM (`ZAI`)** — Official `/api/monitor/usage/quota/limit` GLM Coding Plan quota windows via `ZAI_API_KEY` / `ZHIPU_API_KEY` or `~/.zai/api_key`.
- **MiniMax (`MMX`)** — Official `/v1/api/openplatform/coding_plan/remains` Coding Plan allowances via `MINIMAX_API_KEY` or `~/.minimax/api_key`.
- **Vercel AI Gateway (`VCL`)** — Official `/v1/credits` unified gateway balance via `AI_GATEWAY_API_KEY` or `~/.vercel-ai/api_key`.
- **OpenAI API (`OAI`)** — Official `/v1/organization/costs` month-to-date USD spend via `OPENAI_ADMIN_KEY` (or `~/.openai/admin_key`, with optional `OPENAI_MONTHLY_BUDGET` cap).
- **Ollama (`OLM`)** — Queries local `http://127.0.0.1:11434` (`/api/ps` & `/api/tags`) to display loaded models, VRAM usage, and system RAM headroom.
- **LM Studio (`LMS`)** — Queries local `http://127.0.0.1:1234` (`/api/v0/models`) to report loaded local models, quantization, and context lengths.

> You can show or hide **any** provider (including the core 4) via the **`+`** button in the tab bar, and providers not installed on the active space's machine are automatically hidden from the bottom bar and hover card.

## Permissions & Privacy

This mod runs programs, reads credentials and logs outside its own folder, and makes network requests. Here is exactly what it does. It has no telemetry and sends nothing to any server other than the providers' own usage endpoints and their public status pages.

**Where it runs.** Provider checks run on the machine of the space you're looking at: your own computer, or a remote Herdr machine through Herdr's connection. Credentials are read and used on that machine; only usage numbers come back. Optional providers are off until you enable them with **`+`**, and a provider whose CLI or key isn't present is skipped.

**Programs it runs**
- `python3` (falls back to `/usr/bin/python3`): short inline scripts that make the HTTP requests and parse logs. Standard library only.
- Read-only usage commands: `agy -p "/usage"` and `agy -p "/credits"` (`--output-format json`), `grok usage --json`, `grok whoami --format json`, and `codex app-server --stdio` (`account/rateLimits/read`). Codex handles its own login, and may refresh it, inside that process.
- These CLIs talk to their own services with their own logins, as they do when you use them.
- `security find-generic-password` (macOS Keychain, Claude only) and `gh auth token` (Copilot, if no Copilot token file is found).
- Host health: `sysctl`, `vm_stat`, `tailscale ip -4`, `ifconfig`.
- Only when you click: `pbcopy` / `wl-copy` / `xclip` (**Copy**), `/bin/sh` to write an export (**JSON** / **CSV**), and the provider's CLI in a new Herdr tab (**Launch**).

**Credentials it reads (read-only, never written, never refreshed by the mod)**
- **Claude:** the OAuth access token from the Keychain item `Claude Code-credentials` (or `…-<hash>` for a custom `CLAUDE_CONFIG_DIR`) or `~/.claude/.credentials.json`, plus email and plan from `.claude.json`. The refresh token is never used. All requests identify themselves as `User-Agent: ai-usage-monitor/1.0`.
- **Codex:** email and plan from the token claims in `~/.codex/auth.json` (`CODEX_HOME`); the usage request itself is made by `codex app-server`.
- **Copilot:** `~/.config/github-copilot/apps.json` / `hosts.json`, or `gh auth token`.
- **Cursor:** the access token in Cursor's local `state.vscdb`.
- **API keys** from environment variables or key files: `OPENROUTER_API_KEY` (`~/.openrouter/api_key`), `DEEPSEEK_API_KEY` (`~/.deepseek/api_key`), `MOONSHOT_API_KEY` / `KIMI_API_KEY` (`~/.moonshot/api_key`), `ZAI_API_KEY` / `ZHIPU_API_KEY` (`~/.zai/api_key`), `MINIMAX_API_KEY` (`~/.minimax/api_key`), `AI_GATEWAY_API_KEY` (`~/.vercel-ai/api_key`), `OPENAI_ADMIN_KEY` (`~/.openai/admin_key`).

**Local logs it reads (for token and cost stats)**
- Claude Code `~/.claude/projects/*/*.jsonl`, Codex `~/.codex/sessions/**/*.jsonl`, Antigravity `~/.gemini/antigravity-cli/brain/*/.system_generated/logs/transcript.jsonl`, LM Studio `conversations/` and `server-logs/`, Ollama `~/.ollama/logs/server*.log`, and OpenCode `~/.local/share/opencode/storage/message/`.
- These files contain your conversations. They are parsed on the machine they're on, and only token counts, model names, timestamps and project folder names are kept. Message text is never stored, shown, exported or sent anywhere.

**Network requests**
- Usage endpoints, only for providers you have enabled: `api.anthropic.com/api/oauth/usage`, `api.github.com/copilot_internal/user`, `www.cursor.com/api/usage`, `openrouter.ai/api/v1/credits` and `/auth/key`, `api.deepseek.com/user/balance`, `api.moonshot.ai` or `api.moonshot.cn` `/v1/users/me/balance`, `api.z.ai` or `open.bigmodel.cn` `/api/monitor/usage/quota/limit`, `api.minimax.io` or `www.minimaxi.com` `/v1/api/openplatform/coding_plan/remains`, `ai-gateway.vercel.sh/v1/credits`, and `api.openai.com/v1/organization/costs`. Each credential goes only to its own provider.
- Public status pages (no credentials sent): `status.anthropic.com`, `status.openai.com`, `www.githubstatus.com`, `status.cursor.com`.
- Local model servers: Ollama `127.0.0.1:11434` and LM Studio `127.0.0.1:1234`, or `OLLAMA_HOST` / `LMSTUDIO_HOST`.

**Files it writes**
- `~/.config/herdr-app/ai-usage-accounts.json`: your profiles, when you save them in **Settings**.
- `~/.config/herdr-app/layouts/main-usage.json`: when you click **Set up bar & side panel**. **Delete main-usage** removes it.
- `~/Downloads/ai-usage-report-YYYY-MM-DD.{json,csv}`: when you click **JSON** or **CSV**. Reports hold profile labels, plans, machine names, quota percentages and token totals. They contain no tokens, keys, emails or message text.
- Herdr's own shared state and `localStorage`: cached usage readings, 24-hour history and your preferences.

## Features

- **"All" Overview Dashboard (`0`)** — Single-screen view of every live provider and account with progress bars, next reset timers, burn-rate ETAs, live upstream incident alerts, parallel-agent counts, local ROI analytics, host health, and low-quota switch suggestions.
- **Quiet Bottom Bar + Read-Only HoverCard** — Compact inline indicators (`● AGY 95%  ● CLD 42–97%  ● GRK 98%  ● CDX 99%`) docked beside Herdr's `workspace-status` bar:
  - **3 Bar Density Modes** — Switch between `Minimal` (single active/lowest pill), `Compact` (all active providers), and `Detailed` (inline reset timers) in **Profiles**.
  - **Bottom-Bar Window Selector (`Lowest` / `5h` / `7d`)** — Choose whether the bottom bar tracks each provider's lowest window, only 5-hour session limits, or only 7-day weekly caps.
  - Auto-resizes to fit available providers and **auto-hides** on spaces with no detected models so `⌘K commands` stays flush on the right.
  - **Active-agent highlight** — highlights whichever provider is running in your focused Herdr pane.
  - **Low-quota & Reset-Ready Alerts** — shows an inline reset countdown when crossing below your threshold (`Off` / `10%` / `20%` / `30%`), with an optional one-time sound and a clickable notification: **click to start your healthiest other account in a new tab** (or open the panel). When a depleted quota resets to `≥ 90%`, a `"done"` chime and a notification offer to start that account again.
  - **"Runs out before reset" forecast** — when your burn rate will empty a provider before its window resets, the bar shows `· out ~40m` in red and cards say `Empty in ~40m, resets in 2h`. Shown only when every account of that provider is on track to run dry.
  - **Dock icon badge (macOS)** — the lowest bar percentage on Herdr's Dock icon (`When low` by default, or `Always` / `Off`), or `!` during a major provider outage.
  - **Outage notifications** — one notification per major/critical incident on an enabled provider's status page.
  - **Read-only HoverCard** — shows all available providers & accounts stacked with 5h/7d windows, plan/account tags, credits, running-agent count, incident & 429 backoff badges, burn-rate pace, reset countdowns, and a host health footer (`CPU % · RAM % · Tailscale IP`).
- **Smart `429` Backoff & `Retry-After` Respect** — Honors HTTP `Retry-After` headers and exponential backoff (`5m → 10m → 20m → 30m`) per `(machine, provider, profile)` when an upstream usage endpoint rate-limits polling. Keeps the last good snapshot visible with a calm countdown badge and a manual **Retry now** action instead of flashing red errors.
- **Live Provider Outage / Incident Detection** — Passively polls official Statuspage JSON feeds (`status.anthropic.com`, `status.openai.com`, `www.githubstatus.com`, `status.cursor.com`) for enabled providers and surfaces `Degraded` / `Outage` alerts in Overview, provider tabs, bottom bar dots, and HoverCard.
- **Parallel-Agent Burn Indicator** — Reads Herdr's live `agents()` state to display an `N running` badge on providers currently running active worker tabs so you know immediately when parallel sessions share one quota pool.
- **Local Token Analytics, Active-Repo Cost, Model Breakdown & Monthly Plan ROI** — Parses local **Claude Code**, **Codex**, and **Antigravity** numeric token logs on-device (never reads prompt text) to display:
  - Today, 7-day, and Month-to-Date (MTD) token volume, context cache hit %, and API-equivalent USD value.
  - Optional **Monthly plan / ROI target** (`Off` / `$20` / `$100` / `$200`) in **Profiles** with a live ROI multiplier (`1.6× value`) and progress bar.
  - **Active-space repo highlight** matching the current Herdr space folder (`This repo (<name>) today: $X.XX · N tok`).
  - **Top Models (7d)** and **Top Repos (7d)** breakdowns.
- **Local LLM Token Consumption & Cloud Savings Comparison** — Tracks numeric input/output token counts from **LM Studio** (conversations & server logs), **Ollama** (`~/.ollama/logs/server*.log`), and local/open-weight models routed through **Claude Code / Codex / OpenCode** (never reads prompts), showing:
  - Today, 7-day, and MTD tokens consumed (`in / out`) and estimated USD saved.
  - **Per-local-model savings** (`qwen2.5-coder:32b`, `deepseek-r1:32b`, `llama`, `gemma`, etc.) auto-matched to its closest cloud tier (`Opus` / `Sonnet` / `GPT-5` / `Gemini` / `Mini`) or locked to your preferred baseline in **Profiles** (`Auto` / `Sonnet` / `Opus` / `GPT-5` / `Gemini`).
  - **4-Way Cloud Comparison Strip** showing what your 7d local tokens would have cost on **Claude Opus**, **Claude Sonnet**, **GPT-5 / Codex**, and **Gemini Pro** (click any chip to compare against that cloud model).
  - Surfaces automatically in `All` Overview (hidden when 0 local LLM tokens exist) and inside the **Ollama** and **LM Studio** provider tabs, plus included in **JSON / CSV** exports and **Copy** summary.
- **One-Click JSON / CSV Export & Copy Summary** — Click **JSON** or **CSV** in the Local ROI card to export a privacy-safe report to `~/Downloads/ai-usage-report-YYYY-MM-DD.{json,csv}`, or click **Copy** in the header for a clean plain-text status summary.
- **Persistent Cross-Tab Side Panel (`Cmd+Shift+U`)** — Docked inside the `main-usage` layout beside your tabs so it stays open across every tab and space until you close it.
- **Customizable Provider List (`+`) & Refresh Interval** — Click **`+`** at the end of the tab strip to enable any of the 15 providers (or hide any you don't use), and click the header interval pill to cycle `1m` / `5m` / `15m` / `Off`.
- **Multi-Account & Multi-Machine Support** — Compare all connected Herdr machines (`all` mode in the header) and/or configure multiple local profiles (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, isolated `HOME`, `COPILOT_CONFIG_DIR`, `CURSOR_CONFIG_DIR`, `OPENROUTER_CONFIG_DIR`, `DEEPSEEK_CONFIG_DIR`, `MOONSHOT_CONFIG_DIR`, `OPENAI_CONFIG_DIR`, `OLLAMA_HOST`, `LMSTUDIO_HOST`).
- **In-Panel Profile Manager & Settings** — Click **Profiles** in the header to toggle visible providers, choose bottom-bar style & window lane, configure alert thresholds, sound, notifications and the Dock badge, monthly plan ROI targets, and add/enable/remove profiles with Herdr's native folder picker (`pickFolder`) — no manual JSON editing required.
- **One-Click Account Launch** — Click **Launch** on any account card (or switch suggestion) to open a new Herdr tab running that agent with its profile environment already exported.
- **24-Hour Quota Timeline Sparkline, Daily Burn & Window Pacing Markers** — Persists rolling snapshots across restarts in `localStorage`, renders a 24-bar hourly timeline plus `Today -X%` burn total, and draws an expected-remaining pace tick on every rolling window bar (`5h`, `24h`, `7d`, `30d`).

## Installation (on the machine running Herdr.app)

### From herdr.dev/mods

Add it from [herdr.dev/mods](https://herdr.dev/mods) (or ask your Herdr agent to add `herdr.dev/mods/Dofeyna/ai-usage-monitor`). Then:

1. Press **`Cmd+Shift+U`** (macOS) / **`Ctrl+Shift+U`** (Linux) to open the floating **AI Usage** window.
2. Click **Set up** in the hint at the top (or **Settings → Bottom Bar & Side Panel → Set up bar & side panel**). The mod copies your current layout (or Herdr's `main`) to a personal `main-usage` layout with the bottom usage bar and the cross-tab side panel, and switches to it. Your own layout is not changed.
3. In `main-usage`, the same shortcut toggles the side panel. `Ctrl+Shift+L` cycles layouts; **Settings → Switch back** returns to your previous one, and **Delete main-usage** (shown from any other layout) removes it.

> Linux: the shipped `keys.json` binds `cmd-shift-u`; bind `ctrl-shift-u` the same way (both the `global` and `layout:main-usage` entries).

### From a clone (with the install script)

```sh
git clone https://github.com/Dofeyna/ai-usage-monitor.git ~/Development/ai-usage-monitor
~/Development/ai-usage-monitor/scripts/install.sh --with-keybind --with-bar
```

Flags for `scripts/install.sh`:
- `--with-keybind` — Binds `Cmd+Shift+U` (macOS) / `Ctrl+Shift+U` (Linux) in `~/.config/herdr-app/keys.json`: globally to the floating window (`mod.open`), and in a `layout:main-usage` section to toggle the persistent cross-tab `ai-usage-panel`. Never replaces a binding that isn't this mod's.
- `--with-bar` — Clones Herdr's default `main` layout to a personal `main-usage` layout (leaving Herdr's shipped `main` untouched), adds the auto-sizing bottom bar (`ai-usage-bar`) and persistent right side panel (`ai-usage-panel`), and switches to `main-usage`. (Press `Ctrl+Shift+L` anytime to switch layouts.)

Already cloned? Pull updates and apply layout changes:
```sh
cd ~/Development/ai-usage-monitor && git pull && ./scripts/install.sh --with-keybind --with-bar
```

### Uninstall

```sh
~/Development/ai-usage-monitor/scripts/uninstall.sh --all
```

Flags for `scripts/uninstall.sh`:
- *(no flags)* — Unlinks `~/.config/herdr-app/mods/ai-usage-monitor` (preserves your keybinds, layouts, and `ai-usage-accounts.json`).
- `--remove-keybind` — Also removes this mod's bindings (`global` and `layout:*` sections) from `~/.config/herdr-app/keys.json`.
- `--remove-layout` — Also removes `~/.config/herdr-app/layouts/main-usage.json` and resets `settings.json` back to `main` if active.
- `--all` — Runs all of the above (keeps `~/.config/herdr-app/ai-usage-accounts.json` intact in case you reinstall later).

## Usage in Herdr

- **Bottom Bar Glimpse** — Always visible on the bottom-right of `main-usage` when at least one provider is available on the active space's machine. Hover for the compact read-only breakdown and host health.
- **`Cmd+Shift+U`** (macOS) / **`Ctrl+Shift+U`** (Linux) — In `main-usage`: toggle the persistent **AI Usage** side panel (stays visible across all tabs). In any other layout: toggle the floating window.
- **Command Palette (`Cmd+Shift+P`)** — Search **"AI Usage"** for Toggle Side Panel (All Tabs), Toggle Floating Window, Split Right, Split Down, New Tab, Refresh All Providers, Copy Summary, or Settings & Profiles. (Refresh and Copy need the bar, panel or window to be showing.)
- **Inside the panel**:
  - `0` — **All** overview dashboard
  - `1`–`9` — Switch between visible provider tabs
  - `r` — Refresh active tab (bypasses 429 backoff for manual retry)
  - `Shift+R` — Reload `ai-usage-accounts.json` and refresh all providers
  - `Esc` — Close provider picker, Profiles view, side panel, or floating window

## Multi-Account Configuration

1. **In-Panel UI (easiest)** — Click **Profiles** in the panel header, pick a provider, target machine, label, and click **Browse…** to select the profile directory, then click **Save Profile**.
2. **Manual JSON (optional)** — Profiles are saved outside the repo in `~/.config/herdr-app/ai-usage-accounts.json` (see [ai-usage-accounts.example.json](ai-usage-accounts.example.json)):

```json
{
  "accounts": [
    { "id": "default", "provider": "claude", "label": "Personal", "machine": "local" },
    { "id": "work", "provider": "claude", "label": "Work", "machine": "local", "configDir": "~/.claude-work" },
    { "id": "work", "provider": "codex", "label": "Work", "machine": "remote-host", "configDir": "~/.codex-work" }
  ]
}
```

- `machine`: `"local"` (or omit), a remote Herdr machine name, or `"*"` for every machine.
- `configDir` maps automatically to `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_CONFIG_DIR`, `CURSOR_CONFIG_DIR`, `OPENROUTER_CONFIG_DIR`, `DEEPSEEK_CONFIG_DIR`, `MOONSHOT_CONFIG_DIR`, `OPENAI_CONFIG_DIR`, `OLLAMA_HOST` / `LMSTUDIO_HOST` (for `http://...` URLs), or isolated `HOME` (Antigravity / Grok). Arbitrary `"env": { ... }` overrides are also supported.

## Repository Layout (`herdr.dev/mods` compatible)

```text
ai-usage-monitor/
├── RECIPE.md                        # Herdr mod recipe for herdr.dev/mods
├── keys.json                        # Cmd+Shift+U: floating window (global), side panel (layout:main-usage)
├── ai-usage-accounts.example.json   # Optional multi-account config template
├── preview.png                      # Screenshot (capture via `herdr-app shot preview.png`)
├── mods/
│   └── ai-usage-monitor/
│       ├── mod.json                 # Mod metadata, focusable, kept overlay, palette actions
│       ├── main.js                  # AIUsageMonitor controller, shared state, polling, 429 backoff
│       ├── layoutSetup.js           # In-app bar + side panel setup (main-usage layout)
│       ├── format.js                # Formatting, burn-rate ETA, pacing, sparkline & switch suggestions
│       ├── icons/                   # Tinted SVG icons
│       ├── ui/                      # Modular GPUI views: components, bar, overview, providerView, settings
│       └── providers/               # 15 provider fetchers + accounts, machineHealth, localTokens,
│                                    # localLlmSavings, statusPage, exportReport, runtime
└── scripts/
    ├── install.sh                   # Symlinks mod, configures keybind, bottom bar & cross-tab panel
    └── uninstall.sh                 # Cleanly unlinks mod and optionally removes keybind & layout
```
