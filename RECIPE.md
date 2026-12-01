# AI Usage Monitor

A native Herdr pane and floating window for checking AI coding subscription quotas, remaining percentages, rolling reset timers, and AI Credits — starting with Google Antigravity (`agy`) and structured with pluggable tabs for Claude Code, Grok, and Codex.

![AI Usage Monitor](preview.png)

## What you see

From top to bottom inside the mod's full-height container (`background` fill, `foreground` text):

- **Header bar** (`chrome` fill, 1px bottom `border`, 14px horizontal / 10px vertical padding):
  - Left: 16px `accent`-tinted gauge icon (`icons/gauge.svg`), title **"AI Usage Monitor"** (13.5px semibold `foreground`), and a 11px `dim` status line (`Updated just now`, `Updated Xm ago`, or `Syncing from <machine>…`).
  - Right controls (24px tall, 6px radius, 1px `border`):
    - Optional **machine selector pill** (shown whenever Herdr knows at least one remote machine): displays `auto · <host>` or the pinned host name in 11px `muted` text on `surface`.
    - **Auto-refresh pill** (`Auto 5m` on `selected` with `accent` border when on, or `Manual` on `surface` with `border` when off).
    - **Refresh button** on `raised` with a 12px refresh icon (`icons/refresh.svg`) and `"Refresh"` (rotates smoothly with `.spin(900)` and reads `"Syncing"` while fetching).
    - When opened as an overlay (`props().overlay` is set): a **"Dock Pane"** button and a 24×24 **`×`** close button.
- **Provider tab strip** (`surface` fill, 1px bottom `border`, 12px horizontal / 8px vertical padding, 6px gap):
  - Four 28px-tall pills (`Antigravity`, `Claude`, `Grok`, `Codex`), each with a 6px status dot (`done` >40%, `working` 16–40%, `blocked` ≤15%, `dim` for unconfigured slots), 12px label, and compact badge (lowest remaining percentage like `95%`, or `Soon` for planned slots). Active pill uses `selected` fill and `accent` border.
- **Scrollable body** (`flex_1`, `min_h(0)`, `overflow_y_scrollbar`, 12px padding, 12px vertical gap):
  - **Error banner** (only when a refresh fails): `surface` card with 1px `blocked` border, error message, and a **Retry** button; previously cached data remains visible below.
  - **Summary row** (3 equal-width `surface` cards, 8px gap, 10px padding, 8px radius, 1px `border`):
    - `LOWEST QUOTA` — 18px semibold percentage colored by health (`done` / `working` / `blocked`).
    - `AI CREDITS` — 18px semibold remaining credit count.
    - `NEXT RESET` — 18px semibold relative duration (e.g. `4h 56m` or `None`) with local clock time (`At 18:38`) underneath.
  - **Model group cards** (one `surface` card per quota pool, 12px padding, 10px radius, 1px `border`), e.g. **Gemini Models** and **Claude and GPT models**:
    - Group header with 13px semibold title, pill showing the group's lowest remaining percentage, and 11px `dim` model list.
    - One meter per window (`5-Hour Window` sorted before `Weekly Window`): label on the left, `X% used` (`dim`) + remaining percentage (`done`/`working`/`blocked`) on the right, a 7px rounded progress bar (`border` track, percentage-width fill), and reset text (`Resets in 4h 56m (18:38)` or `Full — rolling window starts on first use`).
  - **Collapsible note card** (`How Antigravity quota works`) showing the provider's quota model description when expanded.
  - **Planned provider card** (when `Claude`, `Grok`, or `Codex` is selected): explains that the slot is scaffolded and prints the exact provider module path (`mods/ai-usage-monitor/providers/<id>.js`).
- **Footer strip** (`chrome` fill, 1px top `border`, 12px horizontal / 7px vertical padding, 10.5px `dim`): active provider command hint on the left, `r refresh · 1-4 switch` on the right.

## How it behaves

- **Opening:** Opens as a split pane (`Cmd+Shift+U` via `keys.json`, or `pane.split { direction: "right" | "down", mod: "ai-usage-monitor" }`), as a new tab (`tab.new { name: "AI Usage", mod: "ai-usage-monitor" }`), or as a 480×580 floating window overlay (`mod.open { name: "ai-usage-monitor" }`). All four modes are listed in the Command Palette under the `Usage` group.
- **Instant cache + background sync:** Renders the last cached snapshot for `(machine, provider)` from `localStorage` immediately on open, then fetches fresh data asynchronously without blocking the UI.
- **Polling & power behavior:** A 60-second timer updates relative countdowns and age labels and triggers an auto-refresh every 5 minutes when `Auto 5m` is enabled. The timer skips all work when `window()?.visible === false`.
- **Clicks:**
  - Machine pill cycles through `auto` (follows the active space's machine), `local`, and each connected remote machine, immediately refreshing the active provider.
  - `Auto 5m` / `Manual` toggles periodic polling and persists the choice in `localStorage`.
  - `Refresh` / `Retry` re-fetches immediately.
  - `Dock Pane` closes the overlay and opens the mod as a right split pane.
  - Provider pills switch tabs and refresh if the newly selected provider's cache is missing or older than 5 minutes.
  - `How Antigravity quota works` expands or collapses the explanation text.
- **Keyboard:** Clicking the pane or navigating with `pane.go` (`focusable: true`) focuses the view: `r` refreshes, `1`–`4` switch provider tabs, and `Esc` closes an overlay.

## Built from

- **Mod folder:** `mods/ai-usage-monitor/`
  - `mod.json` — `"place": "none"`, `"title": "AI Usage"`, `"focusable": true`, `"overlay": { "kind": "window", "key": "ai-usage-monitor", "width": 480, "height": 580 }`, and 4 `"palette"` entries (`pane.split` right/down, `tab.new`, `mod.open`).
  - `main.js` — `AIUsageMonitor` (`View` from `gpui-kit`, `v_flex`/`h_flex` from `gpui-base`).
  - `format.js` — pure helpers for clamping percentages, filtering epoch timestamps, relative durations, clock formatting, and theme health colors.
  - `providers/index.js` — provider registry and normalized snapshot contract.
  - `providers/antigravity.js` — live Google Antigravity provider.
  - `providers/claude.js`, `providers/grok.js`, `providers/codex.js` — scaffolded provider stubs (`implemented: false`).
  - `icons/gauge.svg`, `icons/refresh.svg` — 16×16 stroke SVGs tinted via `.text_color(...)`.
- **`herdr` APIs used:** `exec`, `home`, `readTextFile`, `spaces`, `machines`, `theme`, `props`, `run`, `closeOverlay`, `nextCommand`, `checking`, `window`.
- **Herdr commands called:** `pane.split` (from `Dock Pane` button and palette/keybind), `tab.new` and `mod.open` (from `mod.json` palette).
- **External programs executed:**
  - `agy -p "/usage" --output-format json` and `agy -p "/credits" --output-format json` in parallel (30s timeout, zero LLM turns/tokens). If direct `agy` lookup fails on a remote PATH, falls back to `/bin/zsh -lc` checking `command -v agy` then `"$HOME/.local/bin/agy"`.
- **Keybindings:** `keys.json` binds `cmd-shift-u` in `global` to `pane.split` right with `mod: "ai-usage-monitor"`.

## Watch out

- **Remote Herdr setups:** Herdr loads mods from the machine running `Herdr.app`, while `agy` may live on a remote `herdr-core` machine. Always pass `{ on: machine }` to `exec` (using `spaces().find(s => s.active)?.machine`), and keep the login-shell fallback so `~/.local/bin/agy` is found remotely.
- **Unused quota buckets:** `agy -p "/usage" --output-format json` reports `reset_time: "1970-01-01T00:00:00Z"` when a 100%-full pool has not started its rolling window yet. Treat timestamps before year 2000 as `null` rather than rendering 1970 dates.
- **Static check coverage:** `herdr-app check` runs `init()` with empty `localStorage`. Guard side effects with `if (checking()) { ... return; }` and populate an in-memory fixture snapshot inside that branch so `herdr-app check` still validates the full card and progress-bar render tree without invoking `exec`.
- **Planned providers:** `Claude`, `Grok`, and `Codex` tabs currently show scaffolded placeholder cards (`implemented: false`) until their provider fetchers are implemented.
- **Quota units:** Antigravity exposes remaining quota as percentages per model group plus AI Credits rather than raw token counts.
- **Prerequisites:** Requires the official Antigravity CLI (`agy`) installed and signed in on the target machine (local or connected via `herdr-core`).

## Done when

- `herdr-app check ~/.config/herdr-app/mods/ai-usage-monitor` exits 0 with no warnings.
- Opening the mod via `Cmd+Shift+U` or the Command Palette (`AI Usage: Open Split Pane (Right)`) renders the header, 4 provider tabs, and Antigravity's live 5-hour/weekly quota bars, reset countdowns, and AI Credits balance.
- Clicking the machine pill in a multi-machine Herdr setup switches between `auto`, `local`, and connected remote machines and fetches `agy` on the chosen host.
- Clicking `Refresh` or pressing `r` spins the refresh icon smoothly and updates the timestamp; pressing `1`–`4` switches provider tabs.
- Opening via `AI Usage: Toggle Floating Window` shows the `Dock Pane` and `×` buttons; clicking `Dock Pane` converts it into a right split pane and `Esc` closes the floating window.
