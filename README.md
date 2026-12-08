# AI Usage Monitor

See every AI coding quota you pay for (Claude Code, Codex, Grok, Antigravity, Copilot, Cursor, OpenCode and 9 more) in a quiet [Herdr](https://herdr.dev) bottom bar, compact sidebar, and a side panel that stays across tabs. It reads usage the way the tools themselves do, so checking **burns zero tokens**.

![AI Usage Monitor](preview.png)

## Why

- **One glance, every account.** `● CLD 42–97%  ● CDX 99%  ● GRK 98%` in the bottom bar; hover for 5-hour and weekly windows, reset times and plan details. Multiple accounts and Herdr machines included.
- **Warned before you hit the wall.** A notification when an account runs low (click it to open AI Usage and review your healthiest other account), a forecast when your pace will empty a quota before it resets, a Dock badge, and outage alerts from provider status pages.
- **Made for parallel agents.** Each agent tab's tokens, cost, context window fill % (with one-click `/compact` when a Claude session fills up), Claude prompt cache warmth countdown, and when an agent stops on a usage limit: an alert with its reset time, one-click switch to a healthy account, or resume once the limit resets.
- **Know what your plan is worth.** Token totals, cache hit rate and API-equivalent cost from local logs, per repo and per model; what your local models (Ollama, LM Studio) saved you versus cloud prices.
- **Private by design.** No monitor telemetry. Live API pricing uses models.dev and can be switched to built-in prices. See [Permissions & Privacy](#permissions--privacy).

## Quick start

1. Add **AI Usage Monitor** from [herdr.dev/mods](https://herdr.dev/mods) (or ask your Herdr agent to add `herdr.dev/mods/Dofeyna/ai-usage-monitor`).
2. Press **`Cmd+Shift+U`** (macOS) / **`Ctrl+Shift+U`** (Linux) to open the floating **AI Usage** window.
3. Click **Set up** in the hint at the top. The mod copies your current layout to a personal `main-usage` layout with the bottom bar and side panel, and switches to it; your own layout is untouched. From then on the same shortcut toggles the side panel.

`Ctrl+Shift+L` cycles layouts. **Settings → Switch back** returns to your previous layout, and **Delete main-usage** (shown from any other layout) removes it.

> **Platforms:** macOS and Linux (provider helpers use POSIX `/bin/sh`, `python3`, `ps`/`lsof`, `pbcopy`/`wl-copy`/`xclip`, and `osascript`/`notify-send`). The shipped `keys.json` binds both `cmd-shift-u` and `ctrl-shift-u` (Herdr's keys file has no per-platform sections), so the shortcut works on Linux without extra setup. On start the mod removes its own binding of the other platform's key from your `keys.json` (on macOS, `ctrl-shift-u`, so terminal programs keep it), and only where the same section also binds this platform's key to the mod.

## What's new in 1.2.2

- **One request per provider, however many copies are open.** The bottom bar, side panel and floating windows share each provider's check. A copy that closes or crashes mid-check frees it within 45 seconds.
- **Gentler rate limits.** A server's `Retry-After` is honored exactly, even when it is shorter than a minute. A manual Refresh during a backoff gets one early try, and otherwise a toast says when the next try is due.
- **Proxy opt-out.** Set `AI_USAGE_PROXY=off` in a profile's `env` or Herdr's environment to connect directly.
- **Cleaner shortcut on macOS.** The mod removes its own `Ctrl+Shift+U` binding there, so terminal programs keep that key.
- **Security and privacy hardening.** Webhook URLs never enter shared state, command lines or the UI. Helper errors use fixed text. Credential files must be regular files, and identities are removed inside helpers when hidden.

Full notes: [Releases](https://github.com/Dofeyna/ai-usage-monitor/releases).

## Providers

The first four are on by default; turn any provider on or off with **`+`** in the tab strip. Optional ones run no checks until enabled, and providers that aren't installed on a machine stay hidden.

| Provider | Shows | Reads usage via |
|---|---|---|
| **Antigravity** `AGY` | 5h / weekly quotas, AI credits | `agy -p "/usage"`, `"/credits"` |
| **Claude Code** `CLD` | 5h session, 7d weekly, per-model limits | Claude.ai OAuth usage endpoint (Keychain or `~/.claude/.credentials.json`) |
| **Grok** `GRK` | Usage windows, plan | `grok usage --json`, `grok whoami` |
| **Codex** `CDX` | 5h / weekly windows, plan, reset credits | `codex app-server` (`account/rateLimits/read`) |
| GitHub Copilot `COP` | Premium requests, chat, completions | Copilot token or `gh auth token` |
| Cursor `CUR` | Monthly fast requests | Cursor desktop login (`state.vscdb`) |
| OpenCode `OPC` | Go 5h/weekly/monthly windows, Zen balance | Local `opencode.db` / `auth.json` or `OPENCODE_API_KEY` |
| OpenRouter `OR` | Prepaid balance | `OPENROUTER_API_KEY` |
| DeepSeek `DSK` | Wallet balance | `DEEPSEEK_API_KEY` |
| Kimi / Moonshot `KMI` | Wallet balance (`.ai` / `.cn`) | `MOONSHOT_API_KEY` |
| Z.ai / GLM `ZAI` | GLM Coding Plan windows | `ZAI_API_KEY` / `ZHIPU_API_KEY` |
| MiniMax `MMX` | Coding Plan allowances | `MINIMAX_API_KEY` |
| Vercel AI Gateway `VCL` | Gateway credits | `AI_GATEWAY_API_KEY` |
| OpenAI API `OAI` | Month-to-date spend (optional budget) | `OPENAI_ADMIN_KEY` |
| Ollama `OLM` | Loaded models, VRAM, RAM headroom | `127.0.0.1:11434` |
| LM Studio `LMS` | Loaded models, quantization, context | `127.0.0.1:1234` |

Each API key can also live in a file (e.g. `~/.openrouter/api_key`); see Permissions & Privacy for every path.

## Permissions & Privacy

This mod runs programs, reads credentials and logs outside its own folder, and makes network requests. Here is exactly what it does. The mod has no telemetry. It contacts enabled providers, their public status services, and models.dev for optional live pricing. Remote machine operations use Herdr's connection.

**Where it runs.** Provider checks run on the machine of the space you're looking at: your own computer, or a remote Herdr machine through Herdr's connection. Provider credentials are read on the target machine. Usage data comes back to Herdr; account identity fields and Tailscale IP addresses are only collected and cached if you enable **Show names, emails & addresses**. Optional providers are off until you enable them with **`+`**, and a provider whose CLI or key isn't present is skipped. On first run the mod checks which AI tools and API keys exist on this computer and on each remote Herdr machine you're connected to, and offers to show just those; it never changes your providers unless you click **Show these**.

**Programs it runs**
- `python3` (falls back to `/usr/bin/python3`): short inline scripts that make the HTTP requests and parse logs. Standard library only.
- Auto-detect (first run, or **`+` → Detect installed**): one `python3` script, run on this computer and each connected remote machine, that only checks whether the provider programs, credential files and folders, and API-key environment variables listed below *exist*. It doesn't open files, read keys or make network requests. To find programs installed through version managers it starts your interactive login shell once (`$SHELL -lic`), which runs your shell startup files as opening a terminal would.
- CLI providers (Grok, Antigravity) run through `/bin/sh -lc` on each poll (and launching a provider tab with profile env also uses `/bin/sh -lc`), so your login shell startup files run on that machine first; that shell starts an isolated Python helper (`python3 -I`) to resolve credential references, invoke the CLI, and project only usage fields before stdout. Codex runs directly from `python3` via `codex app-server --stdio`.
- Read-only usage commands: `agy -p "/usage"` and `agy -p "/credits"` (`--output-format json`), `grok usage --json` (and `grok whoami --format json` only when identity display is on), and `codex app-server --stdio` (`account/rateLimits/read`). Codex handles its own login, and may refresh it, inside that process.
- These CLIs talk to their own services with their own logins, as they do when you use them.
- `security find-generic-password` (macOS Keychain: Claude's own login item, plus any `{"keychain": …}` reference you configure for a profile key or the webhook URL) and `gh auth token` (Copilot, if no Copilot token file is found).
- Host health: `sysctl` and `vm_stat` on macOS, `/proc/meminfo` on Linux, and `tailscale status` (including the macOS app binary fallback) (connected or not, output discarded). `tailscale ip -4` / `ifconfig` run only while **Show names, emails & addresses** is on.
- Agent tabs, through Herdr’s `hc`: with per-machine log stats enabled, the monitor looks up agent process IDs (`ps` / `lsof` on macOS or `/proc` on Linux) to match Claude Code, Codex, and Antigravity session logs on the machine they run on. **Settings → Privacy → Inspect agent screens for usage limits** is off by default. When enabled, the monitor reads stopped agent screens, including remote ones, and checks the last 15 nonempty lines for a limit notice. It caches the detected status and reset time. Screen text is discarded. Sending `continue` or `/compact` requires clicking the button on that tab. Clicking **Resume at reset** authorizes a later send: once the limit resets and the agent is idle, the monitor types `continue` into that tab by itself (at most twice), until you dismiss it or the agent starts working again.
- System notifications on this computer: `osascript` (macOS Notification Center) or `notify-send` (Linux), with the title and text passed as arguments. **Settings → Alerts → System notifications** turns them off.
- Only when you click: `pbcopy` / `wl-copy` / `xclip` (**Copy**), write a private file in Downloads (**JSON** / **CSV**), and the provider's CLI in a new Herdr tab (**Launch**).

**Credentials it reads (read-only, never written, never refreshed by the mod)**
- **Claude:** the OAuth access token and plan from the Keychain item `Claude Code-credentials` (or `…-<hash>` for a custom `CLAUDE_CONFIG_DIR`) or `~/.claude/.credentials.json`, plus email and org name from `.claude.json` only while **Show names, emails & addresses** is on. The refresh token is never used. All requests identify themselves as `User-Agent: ai-usage-monitor/1.0`.
- **Codex:** plan (and email, only with names shown) from the token claims in `~/.codex/auth.json` (`CODEX_HOME`); the usage request itself is made by `codex app-server`.
- **Copilot:** `COPILOT_TOKEN` / `GITHUB_TOKEN` / `GH_TOKEN` (unless `COPILOT_CONFIG_DIR` is set without an explicit profile token reference), `~/.config/github-copilot/apps.json` / `hosts.json`, or `gh auth token`.
- **Cursor:** `CURSOR_ACCESS_TOKEN` (unless `CURSOR_CONFIG_DIR` is set without an explicit profile token reference) or the access token (and cached email, only when identity display is on) in Cursor's local `state.vscdb`.
- **OpenCode:** `OPENCODE_API_KEY` (unless `OPENCODE_CONFIG_DIR` is set without an explicit profile token reference), Go/Zen credentials from `~/.local/share/opencode/opencode.db` (read-only), `auth.json` in the data folder (or `~/.config/opencode/auth.json` for the default profile), or `api_key` / `key` / `token` files in the data folder.
- **API keys** from environment variables or key files (`api_key`, `key`, or `token` in the provider's folder; `admin_key` or `api_key` for OpenAI): `OPENROUTER_API_KEY` (`~/.openrouter/`), `DEEPSEEK_API_KEY` (`~/.deepseek/`), `MOONSHOT_API_KEY` / `KIMI_API_KEY` (`~/.moonshot/`), `ZAI_API_KEY` / `ZHIPU_API_KEY` (`~/.zai/`), `MINIMAX_API_KEY` (`~/.minimax/`), `AI_GATEWAY_API_KEY` (`~/.vercel-ai/`), `OPENAI_ADMIN_KEY` (`~/.openai/`).

**Local logs it reads (for token and cost stats, off until you turn them on)**
- Claude Code `~/.claude/projects/*/*.jsonl`, Codex `~/.codex/sessions/**/*.jsonl`, Antigravity `~/.gemini/antigravity-cli/brain/*/.system_generated/logs/transcript.jsonl`, Gemini CLI `~/.gemini/tmp/*/chats/session-*.json`, Pi `~/.pi/agent/sessions/**/*.jsonl`, OpenCode `~/.local/share/opencode/storage/message/`, OMP `~/.omp/agent/sessions/**/*.jsonl`, Hermes `~/.hermes/{sessions,logs}/**/*.jsonl`, Aider `~/.aider.analytics.jsonl` / `~/.aider/analytics.jsonl`, Kiro `~/.kiro/sessions/**/*.{json,jsonl}`, Cline / Roo Code VS Code & Cursor globalStorage `tasks/*/ui_messages.json`, Amp `~/.local/share/amp/threads/**/*.json` & `~/.amp/sessions/**/*.jsonl`, Factory Droid `~/.factory/sessions/**/*.jsonl`, Goose `~/.local/share/goose/sessions/**/*.jsonl` and `~/.config/goose/sessions/**/*.jsonl`, Qwen Code `~/.qwen/tmp/*/chats/session-*.json`, LM Studio `conversations/` and `server-logs/` (under `~/.lmstudio`, `~/.cache/lm-studio`, or the folder named in `~/.lmstudio-home-pointer`), and Ollama `~/.ollama/logs/server*.log`.
- Symlinked log roots are skipped, and incomplete scan totals are flagged. These files contain your conversations. They are parsed on the machine they're on, and only token counts, model names, timestamps and project folder names are kept. Message text is never stored, shown, exported or sent anywhere.
- Per-tab spend reads only the session log of each open Claude Code, Codex, or Antigravity tab: Claude's `~/.claude/sessions/<pid>.json` names the session, Codex's is matched by folder and start time, and Antigravity's by session ID or start time, plus `ps -o rss=` (memory footprint), `ps -o lstart=` / `ps -o args=` or `/proc/<pid>/cmdline` (start time, and the session ID when it was passed on the command line; only that UUID is kept, never the rest of the command line). Same rules: numbers and model names only (tokens, context fill, prompt cache timestamp, RSS MB).
- Log scanning is off by default. Enable it for this computer or individually for named remote machines in **Settings → Privacy**. A previous **All machines** selection now enables this computer only. Disabling access drops cached statistics for that machine and discards pending results.

**Network requests**
- Usage endpoints, only for providers you have enabled: `api.anthropic.com/api/oauth/usage`, `api.github.com/copilot_internal/user`, `www.cursor.com/api/usage`, `opencode.ai/inference/go/v1/usage` (`zen/go/v1/usage` & `console/api/billing/status`), `openrouter.ai/api/v1/credits` and `/auth/key`, `api.deepseek.com/user/balance`, `api.moonshot.ai` or `api.moonshot.cn` `/v1/users/me/balance`, `api.z.ai` or `open.bigmodel.cn` `/api/monitor/usage/quota/limit`, `api.minimax.io` or `www.minimaxi.com` `/v1/api/openplatform/coding_plan/remains`, `ai-gateway.vercel.sh/v1/credits`, and `api.openai.com/v1/organization/costs`. Each credential goes only to its own provider, over HTTPS to that provider's listed hosts only; redirects are refused by the Python HTTP clients, which use your HTTPS proxy setting if there is one (a CONNECT tunnel: the proxy sees the provider's host name only; set `AI_USAGE_PROXY` to `off` in a profile's `env` or in Herdr's environment to connect directly), and Kimi / Z.ai / MiniMax use one region you choose (`*_REGION`, default global) with no fallback to the other. Profile keys use provider-specific slots and references (`{"file"}`, `{"fromEnv"}`, `{"keychain"}`) resolved on the machine that uses them, never passed in a command line. If an explicit credential reference cannot be resolved, the refresh or launch stops.
- Public status pages (no credentials sent): `status.anthropic.com`, `status.openai.com`, `www.githubstatus.com`, `status.cursor.com`.
- Current API prices (no credentials sent; at most once a day, from this computer; off with **API prices → Built-in**): `models.dev/api.json`.
- Optional webhook alerts (off by default): only when you enable **Settings → Alerts → Webhook alerts** and configure a `"webhook"` entry in `~/.config/herdr-app/ai-usage-accounts.json`. A small `python3` helper on this computer reads the URL from that file (or resolves its `file` / `fromEnv` / `keychain` reference) at send time, so the URL never enters Herdr's shared state, the Settings screen or a command line; Settings shows only the service and where the URL comes from. Prefer a reference: a plain URL in the accounts file works but sits there in clear text. HTTPS only, redirects and `*_proxy` settings are ignored, Slack / Discord / ntfy must use port 443, and any other host must resolve to a public address (checked when connecting) unless you add `"allowPrivateNetwork": true` (link-local and cloud-metadata addresses such as `169.254.169.254` stay blocked even then). Alerts use plain text, with generic wording for some events while identities are hidden (Discord mentions off and markdown escaped, Slack markup escaped) with emails, IP addresses and home paths scrubbed.
- Local model servers: Ollama `127.0.0.1:11434` (plus `sysctl -n hw.memsize` / `/proc/meminfo` for RAM headroom, and `$OLLAMA_LOGS/server*.log` when log stats are on) and LM Studio `127.0.0.1:1234`, or `OLLAMA_HOST` / `LMSTUDIO_HOST`. Configure an HTTP(S) origin only. URLs with credentials, paths, queries, or fragments are rejected, and requests ignore proxies and redirects.

**Files it writes**
- `~/.config/herdr-app/ai-usage-accounts.json`: your profiles, when you save them in **Settings**. A save that races another window's save is retried on the fresh file; a file that isn't valid JSON is never overwritten.
- `~/.config/herdr-app/keys.json`: installing from herdr.dev merges this mod's `Cmd+Shift+U` / `Ctrl+Shift+U` bindings, and `scripts/install.sh --with-keybind` does the same from a clone. Neither replaces a binding that isn't this mod's.
- `~/.config/herdr-app/layouts/main-usage.json`: when you click **Set up bar & side panel**. **Delete main-usage** removes it.
- `~/Downloads/ai-usage-report-YYYY-MM-DD.{json,csv}`: when you click **JSON** or **CSV**, readable only by you (`0600`). Reports hold plans, quota percentages and token totals; machine, profile, project and model names are replaced with `machine-1`, `profile-1`, `project-1` unless both identity display and **Settings → Privacy → Reports and copied summaries include real names** are enabled. They omit account identity fields and redact common identifying patterns in provider text when report names are hidden, and CSV cells that a spreadsheet would run as formulas are defused.
- **Copy Summary** masks profile labels by default using the same privacy setting as reports. The text is staged in a private (`0600`) temporary file under your home folder for the clipboard command to read, and removed after copying.
- `${XDG_CACHE_HOME:-~/.cache}/ai-usage-monitor/{local-tokens-v1,agent-spend-v1,local-llm-v1}.json` (only with log stats on, on the machine whose logs are read): how far each log file has been read, so the next scan reads only new lines. Owner-only (`0600` in a `0700` folder); it holds hashes of log file paths and deduplication IDs plus the same stats metadata the UI uses (token counts, model names, timestamps, project folder names), never message text. Each cache is split into a small cursor file plus 16 shard files (`….json.s0` … `….json.sf`, at most 4 MiB each), so a scan rewrites only the shards whose logs changed. Every file has a `.rev` file next to it: a random token replaced on every save, so the mod copies and the CLI merge each other's progress instead of overwriting it. Logs are assumed append-only: a file that grew is read from where the last scan stopped, and a file rewritten in place (same size, new modification time, or a changed start/end) is read again from the start.
- Herdr's own shared state and `localStorage`: cached usage readings, 24-hour history (older points are dropped at startup), and your preferences. Profile configuration and webhook settings are loaded into each copy’s memory. **Settings → Privacy → Clear cached data** clears current monitoring data and removes log progress files on this computer and configured remote log hosts. Preferences and profiles are retained, and collection continues on the next refresh. A small .generation file in the cache directory prevents an older scan from restoring deleted progress. Previously exported files remain in Downloads.

Who you are stays off screen unless you turn on **Settings → Privacy → Show names, emails & addresses**. Until then accounts show a numbered profile alias or plan (never an email, account name or login), other machines show as `Remote 1`, `Remote 2`…, the Tailscale address is neither returned nor cached, and IP addresses, private host names (`*.ts.net`, `*.local`, `*.lan`, `*.internal`), emails and home folder names are masked in paths and error messages. Persisted quota keys, and the keys of the shared health and log-statistics caches, use opaque profile and machine identifiers. Herdr machine selectors, profile settings and consent preferences retain the machine identifiers needed for routing. With identities hidden, project folder names in the overview become `Project 1`, `Project 2`… and the active repo shows as *This repo*; Herdr space and pane names in the agents list stay visible (they are your own labels) with host names, addresses, emails and home paths in them masked. Masking is pattern-based: provider status text is scrubbed of the patterns above, but an identifier in an unusual form (for example a bare host name without a private-network suffix) can still appear. Profile labels you type yourself are hidden while identities are hidden.

## Features

**Bottom bar & hover card**
- Auto-sizing pills beside Herdr's status bar; hides itself on spaces with no detected providers.
- Optional **focused-tab context & cache pill** (`Ctx 78% · 3m`) right in the bottom bar when your active terminal is an agent session.
- Density `Minimal` / `Compact` / `Detailed` and window lane `Lowest` / `5h` / `7d`.
- Hover card: every account with 5h/7d windows, plan, credits, running agents, incident and backoff badges, burn pace, reset countdowns, and host health (`CPU · RAM · Disk · Swap · Tailscale`; the IP only with names shown).

**Alerts** (every one can be turned off in **Settings → Alerts & notifications**)
- **What:** running low (`10%` / `20%` / `30%`, or `Off`), quota reset, provider outages, daily and single-tab API-equivalent spend caps (runaway loop guard), an agent hitting a usage limit, and switch suggestions, each with its own switch.
- **How:** Herdr toasts, system notifications (macOS Notification Center / Linux `notify-send`), sound, Dock badge, optional Herdr **window title quota** indicator, and opt-in **HTTPS webhooks** (ntfy, Slack, Discord, generic JSON), each with its own switch.
- Clicking a low or reset alert opens the monitor so you can review or launch a healthy account with its current profile settings.
- **Switch suggestions** can be dismissed until that quota resets; a low account's card keeps a **Switch to …** button either way.
- **Forecast:** `· out ~40m` in the bar and `Empty in ~40m, resets in 2h` on cards when every account of a provider will run dry before its reset.
- **Dock badge** (macOS): lowest percentage when low (or always), `!` during a major outage.
- **Outages:** status pages for Anthropic, OpenAI, GitHub and Cursor; one notification per major incident.
- **Usage limits in agent tabs:** when a Claude Code, Codex or other agent tab stops on a usage-limit message, you get one alert with its reset time (read from the message, else from the provider's usage). The tab's row offers **Resume at reset** (types `continue` once the limit resets and the agent is waiting), **Resume now** and **Dismiss**. Screen inspection must be enabled in Privacy settings.
- **Calm rate limits:** honours `Retry-After` and backs off `5m → 10m → 20m → 30m`, keeping the last reading visible until the backoff expires. A manual Refresh tries once more a minute into one of these step backoffs (a failed try doesn't lengthen it), honours a server's `Retry-After` as given, and otherwise says when the next try is due.

**Side panel & window**
- **All** overview: every live account with progress, reset timers, burn ETAs, `N running` agent badges, and switch suggestions with one-click **Launch**.
- **Agent tabs:** every agent tab with its status, and (with token stats on) its tokens, API-equivalent cost, model, turns, RAM footprint (highlighting heavy idle sessions), context window fill % (plus `/compact` when Claude is ≥ 75% full), and Claude prompt cache warmth timer. Click a row to go to that tab, or switch a rate-limited tab straight to a healthy account. Provider tabs show just their own agents.
- **Compact sidebar mode (`props: { mode: "sidebar" }`):** embed a compact vertical quota summary directly in a Herdr left sidebar under **Agents**, with mini progress bars, reset/depletion labels, and high-context warnings.
- Provider tabs with per-window bars, pace markers, weekly daily-allowance targets (`~18%/day left`), and a 24-hour quota timeline with today's burn.
- **Local tokens & ROI** (opt-in; 15 coding agents including Claude Code, Codex, Antigravity, Gemini CLI, Pi, OpenCode, OMP, Hermes, Aider, Kiro, Cline/Roo Code, Amp, Factory Droid, Goose, and Qwen Code): today / 7d / month-to-date tokens, cache hit % plus **prompt cache dollar savings**, API-equivalent value, a **28-day activity heatmap & daily spend bars**, this repo's cost, top models and repos, ROI against a `$20` / `$100` / `$200` plan, and a one-click privacy-safe **Weekly Wrapped** summary. Costs use current list prices from [models.dev](https://models.dev), updated daily, with a built-in table for models it doesn't list (or for everything, with **Settings → API prices → Built-in**) plus optional custom `"prices"` overrides in `ai-usage-accounts.json`.
- **Standalone CLI (`bin/ai-usage.mjs`):** zero-dependency Node CLI reusing the exact provider fetchers (and each configured profile's own folder, credential references and region) for `--json`, `--line` (Starship / tmux / Waybar / SketchyBar), and `--wrapped` output. `--local-tokens` reads this computer's agent logs and updates the same progress cache as the mod: the flag is the opt-in, separate from the Settings switch. Provider failures go to stderr, or to an `"errors"` array with `--json`. `--show-identities` adds emails and names to table and JSON output, and real project names to `--wrapped`. Exit status: `0` when at least one provider reported, `1` when every provider failed or the requested local log scan failed, `2` for invalid arguments, `78` when the accounts file is unreadable or invalid or a credential reference is unavailable.
- **Local LLM savings** (Ollama, LM Studio, OpenCode, local models in Claude Code / Codex): tokens per local model and what they'd have cost on Opus, Sonnet, GPT or Gemini at current API prices. With **Local LLM comparison → OpenRouter** (needs **API prices → Live**), each local model is priced against the closest OpenRouter route from the same models.dev list — quantization and runtime suffixes are ignored, and models OpenRouter doesn't carry fall back to the nearest cloud tier — so you see both what a frontier model would have cost and what those weights would actually have cost through OpenRouter.
- **JSON / CSV export** to `~/Downloads` and a plain-text **Copy** summary.

**Accounts, machines & settings**
- **Auto-detect:** on first run it finds the AI tools and API keys on this computer and your remote Herdr machines and offers to show just those. Run it again any time with **`+` → Detect installed**.
- Multiple profiles per provider (work / personal) and every connected Herdr machine, managed in **Settings** with a folder picker.
- Refresh every `1m` / `5m` / `15m` / `Off`; alerts, bar style and ROI target in **Settings**.

## Usage in Herdr

- **Bottom Bar Glimpse**: Always visible on the bottom-right of `main-usage` when at least one provider is available on the active space's machine. Hover for the compact read-only breakdown and host health.
- **`Cmd+Shift+U`** (macOS) / **`Ctrl+Shift+U`** (Linux): In `main-usage`, toggles the persistent **AI Usage** side panel (stays visible across all tabs). In any other layout, toggles the floating window.
- **Command Palette (`Cmd+Shift+P`)**: Search **"AI Usage"** for Toggle Side Panel (All Tabs), Toggle Floating Window, Split Right, Split Down, New Tab, Refresh All Providers, Copy Summary, or Settings & Profiles. (Refresh and Copy need the bar, panel or window to be showing.)
- **Several copies at once**: The bar, side panel and any floating windows share one live state. Each provider/profile has one check in flight across all of them, and **Refresh All Providers** runs once, not once per copy; every copy shows the new readings. A copy that dies mid-check releases its claim within 45 seconds.
- **Using Herdr from another computer**: The mod runs inside the Herdr window, so it runs on the computer that shows the window. Provider checks for a remote space run on that space's machine through Herdr's connection.
- **Inside the panel**:
  - `0`: **All** overview dashboard
  - `1`–`9`: Switch between visible provider tabs
  - `r`: Refresh active tab
  - `Shift+R`: Reload `ai-usage-accounts.json` and refresh all providers
  - `Esc`: Close provider picker, Profiles view, side panel, or floating window

## Multi-Account Configuration

1. **In-Panel UI (easiest)**: Click **Profiles** in the panel header, pick a provider, target machine, label, and click **Browse…** to select the profile directory, then click **Save Profile**.
2. **Manual JSON (optional)**: Profiles are saved outside the repo in `~/.config/herdr-app/ai-usage-accounts.json` (see [ai-usage-accounts.example.json](ai-usage-accounts.example.json)):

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
- `configDir` maps automatically to `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_CONFIG_DIR`, `CURSOR_CONFIG_DIR`, `OPENCODE_CONFIG_DIR`, `OPENROUTER_CONFIG_DIR`, `DEEPSEEK_CONFIG_DIR`, `MOONSHOT_CONFIG_DIR`, `ZAI_CONFIG_DIR`, `MINIMAX_CONFIG_DIR`, `VERCEL_AI_CONFIG_DIR`, `OPENAI_CONFIG_DIR`, `OLLAMA_HOST` / `LMSTUDIO_HOST` (for `http://` or `https://` origins), or isolated `HOME` (Antigravity / Grok). When `configDir` is set without an explicit profile token reference, ambient API-key environment variables are ignored so the profile stays isolated.
- `env` sets extra variables for that profile. Supported provider settings (such as `CLAUDE_CONFIG_DIR` and `MOONSHOT_REGION`) can be plain text. Supported credential variables require a reference and a profile for one machine. The value is resolved on that machine:

```json
"env": {
  "OPENROUTER_API_KEY": { "file": "~/.openrouter/work_key" },
  "DEEPSEEK_API_KEY": { "fromEnv": "DEEPSEEK_WORK_KEY" },
  "ZAI_API_KEY": { "keychain": "zai-work" }
}
```

  Before saving profiles, move legacy plaintext credentials to a secure store and update their references. Saving profiles removes plaintext credentials and unsupported overrides from the configuration. Rotate any key that may have been exposed.
- **Regions:** Kimi, Z.ai and MiniMax use their global endpoint unless you set `MOONSHOT_REGION`, `ZAI_REGION` or `MINIMAX_REGION` to `cn`. A key is only ever sent to the one region you chose.
- **Custom prices & webhooks (optional):** Top-level `"prices"` overrides USD per 1M tokens (`[input, cacheRead, cacheWrite, output]` or `{ input, cacheRead, cacheWrite, output }`) on top of `models.dev` / built-in pricing. Top-level `"webhook"` configures opt-in HTTPS alerts (`"format": "auto" | "ntfy" | "slack" | "discord" | "json"`, `"url"` as an `https://` string or `{ "file" | "fromEnv" | "keychain": "..." }` reference). Saving profiles in Settings preserves both blocks.

## Install from a clone (optional)

The herdr.dev route above needs no scripts. To track this repo with `git pull` instead:

```sh
git clone https://github.com/Dofeyna/ai-usage-monitor.git ~/Development/ai-usage-monitor
~/Development/ai-usage-monitor/scripts/install.sh --with-keybind --with-bar
```
Flags for `scripts/install.sh`:
- `--with-keybind`: Binds `Cmd+Shift+U` (macOS) / `Ctrl+Shift+U` (Linux) in `~/.config/herdr-app/keys.json`: globally to the floating window (`mod.open`), and in a `layout:main-usage` section to toggle the persistent cross-tab `ai-usage-panel`. Never replaces a binding that isn't this mod's.
- `--with-bar`: Clones Herdr's default `main` layout to a personal `main-usage` layout (leaving Herdr's shipped `main` untouched), adds the auto-sizing bottom bar (`ai-usage-bar`) and persistent right side panel (`ai-usage-panel`), and switches to `main-usage`. (Press `Ctrl+Shift+L` anytime to switch layouts.)

Already cloned? Pull updates and apply layout changes:
```sh
cd ~/Development/ai-usage-monitor && git pull && ./scripts/install.sh --with-keybind --with-bar
```

### Uninstall

```sh
~/Development/ai-usage-monitor/scripts/uninstall.sh --all
```

Flags for `scripts/uninstall.sh`:
- *(no flags)*: Unlinks `~/.config/herdr-app/mods/ai-usage-monitor` (preserves your keybinds, layouts, and `ai-usage-accounts.json`).
- `--remove-keybind`: Also removes this mod's bindings (`global` and `layout:*` sections) from `~/.config/herdr-app/keys.json`.
- `--remove-layout`: Also removes `~/.config/herdr-app/layouts/main-usage.json` and switches Herdr back to `main` when the app is running.
- `--force-remove-dir`: Only needed if `~/.config/herdr-app/mods/ai-usage-monitor` is a real folder rather than this clone's symlink: without it, uninstall leaves the folder in place and exits 1.
- `--all`: Runs all of the above (keeps `~/.config/herdr-app/ai-usage-accounts.json` intact in case you reinstall later).

## Repository Layout (`herdr.dev/mods` compatible)

```text
ai-usage-monitor/
├── preview.png                      # Anonymous preview screenshot (synthetic fixture data)
├── RECIPE.md                        # Herdr mod recipe for herdr.dev/mods
├── keys.json                        # Cmd/Ctrl+Shift+U: floating window (global), side panel (layout:main-usage)
├── ai-usage-accounts.example.json   # Optional multi-account config template
├── mods/
│   └── ai-usage-monitor/
│       ├── mod.json                 # Mod metadata, focusable, kept overlay, palette actions
│       ├── main.js                  # AIUsageMonitor controller, shared state, polling, 429 backoff
│       ├── layoutSetup.js           # In-app bar + side panel setup (main-usage layout)
│       ├── format.js                # Formatting, burn-rate ETA, pacing, sparkline & switch suggestions
│       ├── icons/                   # Tinted SVG icons
│       ├── ui/                      # Modular GPUI views: components, bar, sidebar, overview, providerView, settings, agents
│       └── providers/               # 16 provider fetchers + accounts, detect, machineHealth, localTokens,
│                                    # localLlmSavings, statusPage, exportReport, webhook, runtime
├── tests/unit/                      # Unit tests (run by scripts/check.sh)
├── tests/node/                      # Node tests for multi-copy leases, backoff and profile saves (check.sh runs them when Node is installed)
├── bin/
│   └── ai-usage.mjs                 # Optional standalone Node CLI (--json / --line / --wrapped)
└── scripts/
    ├── install.sh                   # Symlinks mod, configures keybind, bottom bar & cross-tab panel
    ├── uninstall.sh                 # Cleanly unlinks mod and optionally removes keybind & layout
    └── check.sh                     # herdr-app check in every display mode + unit tests
```
