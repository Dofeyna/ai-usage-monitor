# AI Usage Monitor

See how much of every AI coding quota you have left — Claude Code, Codex, Grok, Antigravity, Copilot, Cursor, OpenCode and 9 more — in a Herdr bottom bar, compact sidebar, side panel and floating window. It covers several accounts and Herdr machines, warns before you run out, and checking burns zero tokens. (macOS and Linux.)

## Permissions & Privacy

This mod runs programs, reads credentials and logs outside its own folder, and makes network requests. Here is exactly what it does. The mod has no telemetry. It contacts enabled providers, their public status services, and models.dev for optional live pricing. Remote machine operations use Herdr's connection.

**Where it runs.** Provider checks run on the machine of the space you're looking at: your own computer, or a remote Herdr machine through Herdr's connection. Provider credentials are read on the target machine. Usage data comes back to Herdr; account identity fields and Tailscale IP addresses are only collected and cached if you enable **Show names, emails & addresses**. Optional providers are off until you enable them with **`+`**, and a provider whose CLI or key isn't present is skipped. On first run the mod checks which AI tools and API keys exist on this computer and on each remote Herdr machine you're connected to, and offers to show just those; it never changes your providers unless you click **Show these**.

**Programs it runs**
- `python3` (falls back to `/usr/bin/python3`): short inline scripts that make the HTTP requests and parse logs. Standard library only.
- Auto-detect (first run, or **`+` → Detect installed**): one `python3` script, run on this computer and each connected remote machine, that only checks whether the provider programs, credential files and folders, and API-key environment variables listed below *exist*. It doesn't open files, read keys or make network requests.
- Read-only usage commands: `agy -p "/usage"` and `agy -p "/credits"` (`--output-format json`), `grok usage --json` (and `grok whoami --format json` only when identity display is on), and `codex app-server --stdio` (`account/rateLimits/read`). Codex handles its own login, and may refresh it, inside that process.
- These CLIs talk to their own services with their own logins, as they do when you use them.
- `security find-generic-password` (macOS Keychain, Claude only) and `gh auth token` (Copilot, if no Copilot token file is found).
- Host health: `sysctl`, `vm_stat`, `tailscale ip -4`, `ifconfig`.
- Agent tabs, through Herdr’s `hc`: with per-machine log stats enabled, the monitor looks up agent process IDs (`ps` / `lsof` on macOS or `/proc` on Linux) to match Claude Code, Codex, and Antigravity session logs on the machine they run on. **Settings → Privacy → Inspect agent screens for usage limits** is off by default. When enabled, the monitor reads stopped agent screens, including remote ones, and checks the last 15 nonempty lines for a limit notice. It caches the detected status and reset time. Screen text is discarded. Sending `continue` or `/compact` requires clicking the button on that tab.
- System notifications on this computer: `osascript` (macOS Notification Center) or `notify-send` (Linux), with the title and text passed as arguments. **Settings → Alerts → System notifications** turns them off.
- Only when you click: `pbcopy` / `wl-copy` / `xclip` (**Copy**), write a private file in Downloads (**JSON** / **CSV**), and the provider's CLI in a new Herdr tab (**Launch**).

**Credentials it reads (read-only, never written, never refreshed by the mod)**
- **Claude:** the OAuth access token from the Keychain item `Claude Code-credentials` (or `…-<hash>` for a custom `CLAUDE_CONFIG_DIR`) or `~/.claude/.credentials.json`, plus email and plan from `.claude.json`. The refresh token is never used. All requests identify themselves as `User-Agent: ai-usage-monitor/1.0`.
- **Codex:** email and plan from the token claims in `~/.codex/auth.json` (`CODEX_HOME`); the usage request itself is made by `codex app-server`.
- **Copilot:** `~/.config/github-copilot/apps.json` / `hosts.json`, or `gh auth token`.
- **Cursor:** the access token in Cursor's local `state.vscdb`.
- **OpenCode:** Go/Zen credentials from `~/.local/share/opencode/opencode.db` (read-only), `auth.json`, or `OPENCODE_API_KEY`.
- **API keys** from environment variables or key files: `OPENROUTER_API_KEY` (`~/.openrouter/api_key`), `DEEPSEEK_API_KEY` (`~/.deepseek/api_key`), `MOONSHOT_API_KEY` / `KIMI_API_KEY` (`~/.moonshot/api_key`), `ZAI_API_KEY` / `ZHIPU_API_KEY` (`~/.zai/api_key`), `MINIMAX_API_KEY` (`~/.minimax/api_key`), `AI_GATEWAY_API_KEY` (`~/.vercel-ai/api_key`), `OPENAI_ADMIN_KEY` (`~/.openai/admin_key`).

**Local logs it reads (for token and cost stats, off until you turn them on)**
- Claude Code `~/.claude/projects/*/*.jsonl`, Codex `~/.codex/sessions/**/*.jsonl`, Antigravity `~/.gemini/antigravity-cli/brain/*/.system_generated/logs/transcript.jsonl`, Gemini CLI `~/.gemini/tmp/*/chats/session-*.json`, Pi `~/.pi/agent/sessions/**/*.jsonl`, OpenCode `~/.local/share/opencode/storage/message/`, OMP `~/.omp/agent/sessions/**/*.jsonl`, Hermes `~/.hermes/{sessions,logs}/**/*.jsonl`, Aider `~/.aider.analytics.jsonl` / `~/.aider/analytics.jsonl`, Kiro `~/.kiro/sessions/**/*.{json,jsonl}`, LM Studio `conversations/` and `server-logs/`, and Ollama `~/.ollama/logs/server*.log`.
- These files contain your conversations. They are parsed on the machine they're on, and only token counts, model names, timestamps and project folder names are kept. Message text is never stored, shown, exported or sent anywhere.
- Per-tab spend reads only the session log of each open Claude Code, Codex, or Antigravity tab: Claude's `~/.claude/sessions/<pid>.json` names the session, Codex's is matched by folder and start time, and Antigravity's by session ID or start time, plus `ps -o rss=` for process memory footprint. Same rules: numbers and model names only (tokens, context fill, prompt cache timestamp, RSS MB).
- Log scanning is off by default. Enable it for this computer or individually for named remote machines in **Settings → Privacy**. A previous **All machines** selection now enables this computer only. Disabling access drops cached statistics for that machine and discards pending results.

**Network requests**
- Usage endpoints, only for providers you have enabled: `api.anthropic.com/api/oauth/usage`, `api.github.com/copilot_internal/user`, `www.cursor.com/api/usage`, `opencode.ai/inference/go/v1/usage` (`zen/go/v1/usage` & `console/api/billing/status`), `openrouter.ai/api/v1/credits` and `/auth/key`, `api.deepseek.com/user/balance`, `api.moonshot.ai` or `api.moonshot.cn` `/v1/users/me/balance`, `api.z.ai` or `open.bigmodel.cn` `/api/monitor/usage/quota/limit`, `api.minimax.io` or `www.minimaxi.com` `/v1/api/openplatform/coding_plan/remains`, `ai-gateway.vercel.sh/v1/credits`, and `api.openai.com/v1/organization/costs`. Each credential goes only to its own provider, over HTTPS to that provider's listed hosts only; redirects are refused (so a key is never forwarded to another host), and Kimi / Z.ai / MiniMax use one region you choose (`*_REGION`, default global) with no fallback to the other. Profile keys are references (`{"file"}`, `{"fromEnv"}`, `{"keychain"}`) resolved on the machine that uses them, never passed in a command line. If an explicit credential reference cannot be resolved, the refresh or launch stops.
- Public status pages (no credentials sent): `status.anthropic.com`, `status.openai.com`, `www.githubstatus.com`, `status.cursor.com`.
- Current API prices (no credentials sent; at most once a day, from this computer; off with **API prices → Built-in**): `models.dev/api.json`.
- Optional webhook alerts (off by default): only when you enable **Settings → Alerts → Webhook alerts** and configure a `"webhook"` entry in `~/.config/herdr-app/ai-usage-accounts.json`. Enforces HTTPS-only, refuses redirects, supports secret URL references (`file`/`fromEnv`/`keychain`), and scrubs emails, IPs and home paths from alert payloads.
- Local model servers: Ollama `127.0.0.1:11434` and LM Studio `127.0.0.1:1234`, or `OLLAMA_HOST` / `LMSTUDIO_HOST`.

**Files it writes**
- `~/.config/herdr-app/ai-usage-accounts.json`: your profiles, when you save them in **Settings**.
- `~/.config/herdr-app/layouts/main-usage.json`: when you click **Set up bar & side panel**. **Delete main-usage** removes it.
- `~/Downloads/ai-usage-report-YYYY-MM-DD.{json,csv}`: when you click **JSON** or **CSV**, readable only by you (`0600`). Reports hold plans, quota percentages and token totals; machine, profile and project names are replaced with `machine-1`, `profile-1`, `project-1` unless you turn on **Settings → Privacy → Reports and copied summaries include real names**. They contain no tokens, keys, emails or message text, and CSV cells that a spreadsheet would run as formulas are defused.
- **Copy Summary** masks profile labels by default using the same privacy setting as reports. The clipboard command reads from a private temporary file that the monitor removes after copying.
- Herdr's own shared state and `localStorage`: cached usage readings, 24-hour history (older points are dropped at startup) and your preferences. **Settings → Privacy → Clear cached data** clears current monitoring data. Preferences and profiles are retained, and collection continues on the next refresh. Previously exported files remain in Downloads.

Who you are stays off screen unless you turn on **Settings → Privacy → Show names, emails & addresses**. Until then accounts show their profile label or plan (never an email, account name or login), other machines show as `Remote 1`, `Remote 2`…, the Tailscale address is neither returned nor cached, and IP addresses, emails and home folder names are masked in paths and error messages. Readings are stored without emails, names, organization names, account ids or Tailscale IPs.

## What you see

The mod renders in four layout modes driven by `props().mode`: (`"bar"`, `"sidebar"`, `"panel"`, and default full pane / floating window).

### 1. Quiet Bottom Status Bar (`props: { mode: "bar" }`)
Docked beside `workspace-status` in the `main-usage` layout (`28px` tall, `chrome` fill, 1px top/left `border`):
- Shows only enabled providers that exist on the active space's machine (`● AGY 95%  ● CLD 42–97%  ● GRK 98%  ● CDX 99%`).
- Supports **3 density modes** (`Minimal`, `Compact`, `Detailed`) and **3 primary window lanes** (`Lowest`, `5h`, `7d`).
- Auto-resizes (`layout.resize`) to fit active providers and auto-hides (`layout.hide`) when a space has 0 detected models.
- Highlights the provider currently active in your focused pane (`selected` pill, bright `foreground` text), and tints provider dots amber/red on active upstream incidents.
- When all accounts for a provider drop below the configured threshold (default `20%`), appends an inline reset countdown (`· 45m`).
- Resting the pointer opens a read-only `HoverCard` (`324px` wide, `popover` fill, `bottom_right` anchor) listing every available provider and stacked account (remaining %, `5h`/`7d` windows, account/plan tag, credits, running-agent count, incident & 429 backoff badges, reset countdown, burn-rate pace) plus a host health footer (`CPU % · RAM % · Tailscale IP`).

### 2. Persistent Cross-Tab Side Panel (`props: { mode: "panel" }`) & Full Pane / Floating Window
Inside the full-height container (`background` fill, `foreground` text; `rounded(10)` + 1px `border` when docked as `ai-usage-panel`):
- **Header bar** (`chrome` fill, 1px bottom `border`): gauge icon, title **"AI Usage Monitor"**, relative sync age, machine scope pill (`auto · <host>` / `all (N)` / `local` / remotes), `1m`/`5m`/`15m`/`Off` auto-refresh cycle button, **Copy** plain-text summary button, **Profiles** settings toggle, spinning refresh button, and `Dock` / `×` controls for overlay/panel modes.
- **Customizable tab strip** (`surface` fill): **`All`** overview tab (with live account count), your enabled providers (defaults to the 4 core subscriptions: `Antigravity`, `Claude`, `Grok`, `Codex`), and a **`+`** button that opens an inline **Show / hide providers** bar for all 15 providers.
- **`All` Overview body**:
  - **Upstream Provider Incident Banner** when any enabled provider reports a `minor`/`major`/`critical` Statuspage incident.
  - **Switch Suggestion Banner** (when any account is at or below the alert threshold and a healthy `≥ 50%` alternative exists) with one-click **Open** launch buttons.
  - 3-card summary strip (`LIVE ACCOUNTS`, `LOWEST QUOTA`, `NEXT RESET`).
  - Compact clickable cards for every live account with progress bar, `5h`/`7d` + credits, `N running` parallel-agent badge, incident/backoff badges, reset countdown, burn-rate ETA, and one-click **Launch** button.
  - **Local Tokens & API-Equivalent ROI Card** (Claude Code + Codex + Antigravity logs): Today / 7d / MTD totals, cache hit %, optional Monthly Plan ROI progress bar, active Herdr space repo highlight (`This repo (<name>) today`), Top Models (7d), Top Repos (7d), and **JSON** / **CSV** export buttons writing to `~/Downloads/`.
  - **Local LLM Savings Card** (LM Studio conversations/server logs, Ollama server logs, and local models via Claude Code / Codex / OpenCode): Today / 7d / MTD local tokens consumed (`in / out`), per-local-model dollar savings vs auto-matched or chosen cloud baseline (`Auto` / `Sonnet` / `Opus` / `GPT-5` / `Gemini`), and a clickable 4-way cloud comparison strip (`Opus`, `Sonnet`, `GPT-5`, `Gemini`). Also rendered inside the `Ollama` and `LM Studio` provider tabs.
  - **Host Health** summary card (`CPU`, `RAM`, Tailscale; the IP only with names shown) per machine in scope.
- **Provider detail body** (single-account or stacked multi-account cards):
  - Upstream incident strip and calm `429` rate-limit backoff banner (retains cached reading + **Retry now** button).
  - Summary cards (`LOWEST QUOTA` / `BEST AVAILABLE`, plan/credits, `NEXT RESET`).
  - Per-account / per-model-group quota cards with percentage meters, expected-remaining pace ticks, reset countdowns + local clock times, per-account **Launch** & refresh buttons, burn-rate pace hint, and a **24h Quota Timeline** native bar sparkline (`24` hourly bars persisted in `localStorage`) with `Today -X%` daily burn.
- **Profiles, Bar, Alerts & ROI view** (toggled by **Profiles** in the header):
  - Visible provider toggles, bottom-bar style (`Minimal`/`Compact`/`Detailed`), bottom-bar window (`Lowest`/`5h`/`7d`), alert threshold (`Off`/`10%`/`20%`/`30%`), monthly plan ROI target (`Off`/`$20`/`$100`/`$200`), `Sound On`/`Sound Off`, `Toasts On`/`Toasts Off`, and Dock icon badge (`Off`/`When low`/`Always`).
  - Interactive **Add Account Profile** form (`InputState` + Herdr `pickFolder` folder browser) and list of configured profiles with On/Off and delete controls, persisted atomically to `~/.config/herdr-app/ai-usage-accounts.json`.

## How it behaves

- **Shared live state:** Snapshots, 24h history, host health, local token analytics, upstream incidents, 429 backoffs, preferences, and accounts config sync across the bottom bar, side panel, and floating windows via Herdr's `shared` / `setShared` state (with 24h history persisted across restarts in `localStorage`).
- **Power-friendly polling & 429 resilience:** 60-second tick updates relative timers and triggers background refreshes at the configured interval; skips all work while `window()?.visible === false` and honors HTTP `Retry-After` / exponential backoff (`5m → 10m → 20m → 30m`) on rate limits. A 1-second check detects active space switches and adjusts the bottom bar width/visibility without unnecessary layout churn.
- **Live token stats:** `watchFolder` on `~/.claude/projects`, `~/.codex/sessions` and `~/.gemini/antigravity-cli/brain` (this computer only). A change marks the stats dirty; one task loop rescans once writes have been quiet for 10s, claimed in shared state so only one copy scans. A folder that can't be watched (missing, or Herdr's 64-folder limit) is retried every 10 minutes; remote machines and Linux trees over 4096 folders keep the interval refresh.
- **Alerts:** when an account crosses below the threshold (`low`) or recovers to `≥ 90%` from below it (`reset`), it alerts once per `(account, kind, threshold, reset time)`, deduplicated across copies in shared state. Every alert goes through `deliverAlert(event, …)`: the event's own switch (`alertLowQuota`, `alertReset`, `alertIncidents`, `inspectAgentScreens`) must be on, then each enabled channel fires: sound (`playSound("blocked" | "done")`), `notify` toasts, and a system notification (`osascript` / `notify-send`, arguments only). A low toast's action is `tab.new` for the top `findSwitchSuggestion` alternative (else `layout.show ai-usage-panel` when the layout has it, or `mod.open`); a reset toast starts that same account. Status-page incidents that turn `major`/`critical` toast once each (`level: "error"`).
- **Forecast:** `estimateBurnEta` reads the current drop in the 24h history; when the ETA is before the window's reset, the label becomes `Empty in ~X, resets in Y` in `blocked` red. The bar shows `· out ~X` (red, in place of the reset countdown) only when every live account in that provider group is forecast to run out (`groupDepletionForecast`, longest ETA).
- **Agent tabs:** `agents()` joined with `spaces()` for the machine. Every 60s (one copy, and after a log change) `hc get <address> --json` gives each Claude/Codex tab's foreground pid, folder and argv; one `python3` script per machine maps Claude via `sessions/<pid>.json` → `projects/*/<session>.jsonl` (+ `subagents/`), Codex via `codex resume <id>` or session_meta folder + start time (`ps -o lstart=`), and sums numeric usage only. Stored per address in shared state.
- **Usage limits:** every 5s one copy looks at agents that stopped since their last `seq` (`hc read <address>`), and `parseLimitNotice` checks the last 15 non-empty lines for limit phrases, reading the reset from `resets 3pm` / `Mon 9am` / `Dec 5, 9am` / `try again at …` / `in 2h 5m` / `|epoch`. Without a time it uses the provider's `nextResetMs`. Armed entries get `hc send <address> continue` a minute after the reset (or once a newer reading shows quota left), only when the agent is idle/done, at most twice, 5 minutes apart; an agent working again clears its entry.
- **Switch suggestions:** `findSwitchSuggestion(items, threshold, dismissed)` skips accounts dismissed at their current `nextResetMs`, so a dismissal lapses at the next reset; cards use `switchAlternatives` for their own **Switch to …** button.
- **Dock badge:** `setBadge` with the lowest bar-group percentage (`When low`: only at or below the threshold; `Always`), else `!` for a major/critical incident on a visible provider, else cleared. Called only when the text changes (each refresh and the 60s tick).
- **Palette commands:** `ai-usage-monitor.refresh` / `.copy` go to every shown copy through `nextCommand()`; the first copy to claim the command in shared state (2s window) acts. Settings opens with `tab.new { mod, props: { settings: true } }`, so it works with no copy showing.
- **One-click launch:** Clicking **Launch** runs `tab.new` with `argv` executing the provider's CLI after exporting that profile's environment variables.
- **Keyboard:** `0` opens `All` overview, `1`–`9` switch visible provider tabs, `r` refreshes active tab, `Shift+R` reloads profiles and refreshes all, and `Esc` closes picker, Profiles view, side panel, or overlay.

## Built from

- **Mod folder:** `mods/ai-usage-monitor/`
  - `mod.json` — `"place": "none"`, `"title": "AI Usage"`, `"focusable": true`, `"overlay": { "kind": "window", "key": "ai-usage-monitor", "keep": true, "width": 480, "height": 580 }`, and 8 `"palette"` actions (`layout.toggle`, `mod.open`, `pane.split` right/down, `tab.new`, `ai-usage-monitor.refresh`, `ai-usage-monitor.copy`, and Settings via `tab.new` with `props: { settings: true }`).
  - `main.js` — `AIUsageMonitor` controller (`View`, `div`, `svg` from `gpui-kit`; `v_flex`, `h_flex`, `InputState` from `gpui-base`).
  - `ui/` — `components.js`, `bar.js`, `sidebar.js`, `overview.js`, `providerView.js`, `settings.js`, `agents.js`.
  - `layoutSetup.js` — in-app setup of the bar and side panel: `planUsageLayout` (pure) copies the shown layout's file (or `layouts/main.json`) when it has `status` + `work-body` nodes, wraps `status` in a row with `workspace-status` + `ai-usage-bar` (`328px`), appends `ai-usage-panel` (`390px`, min 300, max 640, shown on first setup) to `work-body`, and leaves existing blocks as they are; `writeUsageLayout` writes `layouts/main-usage.json` atomically.
  - `format.js` — percentage/duration/clock formatting, burn-rate ETA, rolling window pace math, 24h sparkline bucketing, daily burn, and low-quota switch suggestions.
  - `providers/` — 16 zero-token provider fetchers (`index.js`), `accounts.js`, `machineHealth.js`, `localTokens.js`, `agentSpend.js`, `detect.js`, `localLlmSavings.js`, `statusPage.js`, `exportReport.js`, `webhook.js`, `runtime.js`.
  - `icons/gauge.svg`, `icons/refresh.svg` — 16×16 stroke SVGs tinted via `.text_color(...)`.
- **`herdr` APIs used:** `exec`, `home`, `appHome`, `readTextFile`, `writeTextFile`, `pickFolder`, `spaces`, `machines`, `panes`, `agents`, `focused`, `layout`, `layouts`, `notify`, `setBadge`, `setWindowTitle`, `playSound`, `theme`, `props`, `run`, `closeOverlay`, `shared`, `setShared`, `nextCommand`, `checking`, `window`, `watchFolder`, `knownAgents`, `hc`.
- **Keys (`keys.json`):** `global` `cmd-shift-u` → `mod.open:ai-usage-monitor` (floating window, works in any layout); `layout:main-usage` `cmd-shift-u` → `layout.toggle { "id": "ai-usage-panel" }`.
- **Setting up the bar & panel:** from inside the mod (Settings card **Bottom Bar & Side Panel**, or the first-run hint shown in the floating window / split pane when the shown layout has no `ai-usage-bar`/`ai-usage-panel`): write `layouts/main-usage.json`, then `run("layout.switch", { name: "main-usage" })` and `notify(...)`. The previous layout name is kept in `localStorage` for **Switch back to …**; **Delete main-usage** (`fs.unlink`) is offered only while another layout is shown.
- **Optional scripts:** `scripts/install.sh --with-keybind --with-bar` does the same from a clone (symlink, layout, keys); `scripts/uninstall.sh` reverses it.

## Watch out

- **Installs from herdr.dev only copy `mods/` and merge `keys.json`:** no script runs, and `mod.json` has `"place": "none"`, so nothing is docked until the person clicks **Set up**. The global key must therefore open the floating window, not toggle a panel that doesn't exist yet.
- **Switch layouts last:** a layout switch closes floating windows and restarts mod copies in the new layout, cancelling their tasks. Write `main-usage.json` first and call `layout.switch` as the final step; never `layout.clone` (it switches immediately). Likewise, only delete `main-usage.json` while another layout is shown.

- **Herdr `props()` vs `View.init`:** Layout/overlay props arrive via `props()` from `"herdr"`, not as `init(initialProps, cx)`. Always read `props()` so bar and panel modes activate properly.
- **Claude Keychain isolation on macOS:** Custom `CLAUDE_CONFIG_DIR` profiles hash the absolute config dir path (`sha256(abs_path)[:8]`) into Keychain service `Claude Code-credentials-<hash>` and never fall back to the default Keychain item.
- **Privacy:** keep **Permissions & Privacy** above true when changing code. Profile paths and labels live only in `~/.config/herdr-app/ai-usage-accounts.json` (outside the mod folder); tokens and API keys are read and used on the target host and never returned to the mod; log parsers must keep only numeric counters, model names, timestamps and folder basenames, never message text.
- **Static check coverage:** `if (checking())` populates synthetic fixtures (multi-account, low-quota switch suggestion, sample incident & 429 backoff, parallel-agent count, 24h sparkline history, local ROI + models + active repo, and host health) so `herdr-app check` exercises every render path without invoking `exec`.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/ai-usage-monitor` exits 0 with no warnings in full-pane, bottom-bar, side-panel, settings, and provider-picker modes.
- Bottom bar shows only enabled, installed providers on the active space's machine, hides completely when 0 exist, highlights the active pane's agent, respects density + window lane settings, and opens the read-only HoverCard on hover.
- On a fresh install (no scripts), `Cmd+Shift+U` opens the floating window with a **Set up** hint; clicking it creates `main-usage` with the bar and a visible side panel, switches to it, and shows a toast. Re-running changes nothing.
- In `main-usage`, `Cmd+Shift+U` toggles `ai-usage-panel` on the right and keeps it visible across every tab and space; **Switch back** returns to the previous layout, and **Delete main-usage** from another layout removes the file.
- Crossing the threshold shows one warning toast whose click starts the healthiest other account; a reset shows one success toast; a fast burn shows `· out ~X` in the bar and `Empty in ~X, resets in Y` in cards; the Dock badge follows the lowest bar percentage per its setting.
- `All` overview, individual provider tabs, local ROI & JSON/CSV export, incident alerts, calm 429 backoff, 24h sparklines, one-click **Launch**, low-quota switch suggestions, and the in-panel **Profiles** manager all work cleanly across local and remote Herdr machines.
