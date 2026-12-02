# AI Usage Monitor

A native Herdr cross-tab side panel, floating window, and auto-sizing bottom status-bar glimpse for monitoring AI subscription quotas, API balances, local model VRAM, local token ROI & cache efficiency, rolling window pacing markers, burn-rate ETAs, daily burn, and host health across **15 providers** (**Antigravity**, **Claude Code**, **Grok**, **Codex** by default, plus opt-in **GitHub Copilot**, **Cursor**, **OpenRouter**, **DeepSeek**, **Kimi/Moonshot**, **Z.ai (GLM)**, **MiniMax**, **Vercel AI Gateway**, **OpenAI API**, **Ollama**, and **LM Studio**) — with multi-machine and multi-account support and zero tokens burned.

![AI Usage Monitor](preview.png)

## What you see

The mod renders in three layout modes driven by `props().mode`:

### 1. Quiet Bottom Status Bar (`props: { mode: "bar" }`)
Docked beside `workspace-status` in the `main-usage` layout (`28px` tall, `chrome` fill, 1px top/left `border`):
- Shows only providers that exist on the active space's machine (`● AGY 95%  ● CLD 42–97%  ● GRK 98%  ● CDX 99%`).
- Auto-resizes (`layout.resize`) to fit 1–7 active providers and auto-hides (`layout.hide`) when a space has 0 detected models.
- Highlights the provider currently active in your focused pane (`selected` pill, bright `foreground` text).
- When all accounts for a provider drop below the configured threshold (default `20%`), appends an inline reset countdown (`· 45m`).
- Resting the pointer opens a read-only `HoverCard` (`316px` wide, `popover` fill, `bottom_right` anchor) listing every available provider and stacked account (remaining %, `5h`/`7d` windows, account/plan tag, credits, reset countdown, burn-rate pace) plus a host health footer (`CPU % · RAM % · Tailscale IP`).

### 2. Persistent Cross-Tab Side Panel (`props: { mode: "panel" }`) & Full Pane / Floating Window
Inside the full-height container (`background` fill, `foreground` text; `rounded(10)` + 1px `border` when docked as `ai-usage-panel`):
- **Header bar** (`chrome` fill, 1px bottom `border`): gauge icon, title **"AI Usage Monitor"**, relative sync age, machine scope pill (`auto · <host>` / `all (N)` / `local` / remotes), `5m` / `Off` auto-refresh toggle, **Profiles** settings toggle, spinning refresh button, and `Dock` / `×` controls for overlay/panel modes.
- **Customizable tab strip** (`surface` fill): **`All`** overview tab (with live account count), your enabled providers (defaults to the 4 core subscriptions: `Antigravity`, `Claude`, `Grok`, `Codex`), and a **`+`** button that opens an inline **Show / hide providers** bar so you can opt into `Copilot`, `Cursor`, `OpenRouter`, `DeepSeek`, `Kimi`, `Z.ai`, `MiniMax`, `Vercel AI`, `OpenAI API`, `Ollama`, and `LM Studio` or hide any provider you don't use. Each visible tab shows a health dot (`done` / `working` / `blocked` / `dim`) and compact summary (`97%`, `14–97%`, or `97%×2`).
- **`All` Overview body**:
  - **Switch Suggestion Banner** (when any account is at or below the alert threshold and a healthy `≥ 50%` alternative exists) with one-click **Open** launch buttons.
  - 3-card summary strip (`LIVE ACCOUNTS`, `LOWEST QUOTA`, `NEXT RESET`).
  - Compact clickable cards for every live account with progress bar, `5h`/`7d` + credits, reset countdown, burn-rate ETA, and one-click **Launch** button.
  - **Host Health** summary card (`CPU`, `RAM`, `Tailscale IP`) per machine in scope.
- **Provider detail body** (single-account or stacked multi-account cards):
  - Summary cards (`LOWEST QUOTA` / `BEST AVAILABLE`, plan/credits, `NEXT RESET`).
  - Per-account / per-model-group quota cards with percentage meters, reset countdowns + local clock times, per-account **Launch** & refresh buttons, burn-rate pace hint, and a **24h Quota Timeline** native bar sparkline (`24` hourly bars persisted in `localStorage`).
- **Profiles & Alerts view** (toggled by **Profiles** in the header):
  - Low-quota threshold selector (`Off` / `10%` / `20%` / `30%`) and `Sound On` / `Sound Off` toggle.
  - Interactive **Add Account Profile** form (`InputState` + Herdr `pickFolder` folder browser) and list of configured profiles with On/Off and delete controls, persisted atomically to `~/.config/herdr-app/ai-usage-accounts.json`.

## How it behaves

- **Shared live state:** Snapshots, 24h history, host health, preferences, and accounts config sync across the bottom bar, side panel, and floating windows via Herdr's `shared` / `setShared` state (with 24h history persisted across restarts in `localStorage`).
- **Power-friendly polling:** 60-second tick updates relative timers and triggers 5-minute background refreshes when `5m` auto-refresh is enabled; skips all work while `window()?.visible === false`. A 1-second check detects active space switches and adjusts the bottom bar width/visibility without unnecessary layout churn.
- **One-click launch:** Clicking **Launch** runs `tab.new` with `argv` executing the provider's CLI after exporting that profile's `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `COPILOT_CONFIG_DIR` / `HOME` / custom `env`.
- **Keyboard:** `0` opens `All` overview, `1`–`7` switch provider tabs, `r` refreshes active tab, `Shift+R` reloads profiles and refreshes all, and `Esc` closes Profiles view, side panel, or overlay.

## Built from

- **Mod folder:** `mods/ai-usage-monitor/`
  - `mod.json` — `"place": "none"`, `"title": "AI Usage"`, `"focusable": true`, `"overlay": { "kind": "window", "key": "ai-usage-monitor", "keep": true, "width": 480, "height": 580 }`, and 5 `"palette"` actions (`layout.toggle`, `mod.open`, `pane.split` right/down, `tab.new`).
  - `main.js` — `AIUsageMonitor` (`View`, `div`, `svg` from `gpui-kit`; `v_flex`, `h_flex`, `HoverCard`, `Input`, `InputState` from `gpui-base`).
  - `format.js` — percentage/duration/clock formatting, burn-rate ETA estimation, 24h sparkline bucketing, and low-quota switch suggestions.
  - `providers/index.js` — 7-provider registry and normalized snapshot contract.
  - `providers/antigravity.js`, `claude.js`, `grok.js`, `codex.js`, `copilot.js`, `openrouter.js`, `ollama.js` — zero-token read-only fetchers with per-profile `env` / `configDir` support.
  - `providers/accounts.js` — loads/saves `~/.config/herdr-app/ai-usage-accounts.json` and builds safe profile launch `argv`.
  - `providers/machineHealth.js` — cross-platform macOS/Linux CPU, RAM, and Tailscale IP reader.
  - `providers/runtime.js` — local/remote `runCli` and `runPython` helpers with safe env injection and binary resolution before `HOME` overrides.
  - `icons/gauge.svg`, `icons/refresh.svg` — 16×16 stroke SVGs tinted via `.text_color(...)`.
- **`herdr` APIs used:** `exec`, `home`, `appHome`, `readTextFile`, `writeTextFile`, `pickFolder`, `spaces`, `machines`, `panes`, `focused`, `layout`, `playSound`, `theme`, `props`, `run`, `openOverlay`, `closeOverlay`, `shared`, `setShared`, `nextCommand`, `checking`, `window`.
- **Installer & keybinding:** `scripts/install.sh` symlinks the mod, clones `main` into `main-usage` with `ai-usage-bar` + `ai-usage-panel`, and binds `Cmd+Shift+U` / `Ctrl+Shift+U` to `layout.toggle { "id": "ai-usage-panel" }` (also documented in `keys.json`).

## Watch out

- **Herdr `props()` vs `View.init`:** Layout/overlay props arrive via `props()` from `"herdr"`, not as `init(initialProps, cx)`. Always read `props()` so bar and panel modes activate properly.
- **Claude Keychain isolation on macOS:** Custom `CLAUDE_CONFIG_DIR` profiles hash the absolute config dir path (`sha256(abs_path)[:8]`) into Keychain service `Claude Code-credentials-<hash>` and never fall back to the default Keychain item.
- **Privacy:** User profile paths and labels live exclusively in `~/.config/herdr-app/ai-usage-accounts.json` (outside the mod repository); OAuth tokens and API keys are read on the target host and never leave it.
- **Static check coverage:** `if (checking())` populates realistic fixtures (including multi-account, low-quota switch suggestion, 24h sparkline history, and host health) so `herdr-app check` exercises all render paths without invoking `exec`.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/ai-usage-monitor` exits 0 with no warnings in full-pane, bottom-bar, and side-panel modes.
- Bottom bar shows only installed providers on the active space's machine, hides completely when 0 exist, highlights the active pane's agent, and opens the read-only HoverCard on hover.
- Pressing `Cmd+Shift+U` toggles `ai-usage-panel` on the right and keeps it visible across every tab and space.
- `All` overview, individual provider tabs (`1`–`7`), 24h sparklines, one-click **Launch**, low-quota switch suggestions, and the in-panel **Profiles** manager all work cleanly across local and remote Herdr machines.
