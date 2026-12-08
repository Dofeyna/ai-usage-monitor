// Unit tests for the mod's pure modules. Run with scripts/check.sh, which copies
// format.js, layoutSetup.js and providers/ next to this file and fills in RESULT_PATH.
// `herdr-app check` runs init() synchronously only, so every test here is sync.
import { View, div } from "gpui-kit";
import { writeTextFile } from "herdr";
import * as L from "./layoutSetup.js";
import { planDetection, providersFromAgents, DETECT_SIGNALS } from "./providers/detect.js";
import { PROVIDERS } from "./providers/index.js";
import { spendKind, AGENT_SPEND_SCRIPT } from "./providers/agentSpend.js";
import { LOCAL_TOKENS_SCRIPT, SCAN_PY } from "./providers/localTokens.js";
import { LOCAL_LLM_SCRIPT } from "./providers/localLlmSavings.js";
import { priceSourceSummary, PRICE_LIST_URL } from "./providers/priceList.js";
import { autoMatchCloudBenchmark, matchOpenRouterModel, summarizeLocalLlmSavings } from "./providers/localLlmSavings.js";
import { formatEntryTitle, describeProviderError, cleanProfileEnv, parseAccountsConfig, resolveProviderEntries, profileCredentialError, serializeAccountsConfig, parseCustomPrices, parseWebhookConfig, buildLaunchArgv, applyAccountsMutation, hasUrlUserinfo, machineStorageKey } from "./providers/accounts.js";
import { buildCsvReport, buildJsonReport, buildWeeklyWrapped, csvCell, makeNamer } from "./providers/exportReport.js";
import { describeWebhookTarget } from "./providers/webhook.js";
import { normalizeZai } from "./providers/zai.js";
import { helperExitError, claudeErrorText } from "./providers/claude.js";
import { runPython, runCli, CREDENTIAL_FILE_MAX_BYTES, SAFE_HTTP_PY } from "./providers/runtime.js";
import { machineName, setKnownMachines, redactText, stripIdentity, stripHealthIdentity, accountIdentity } from "./format.js";
import { manualRetryAllowed, nextBackoff, MANUAL_RETRY_AFTER_MS } from "./format.js";
import { estimateBurnEta, groupDepletionForecast, quotaAlertTag, badgeText, isMajorIncident, reorderIds, setShowEmails, formatAccountTag, formatAccountSummary, pruneHistoryMap, parseLimitNotice, findSwitchSuggestion, switchAlternatives, switchDismissToken, formatWeeklyAllowance, formatContextFill, formatCacheWarmth, formatMemoryMb, isHeavyIdleAgent, buildActivityHeatmap, evaluateSpendAlerts, windowTitleText } from "./format.js";

const RESULT_PATH = "__RESULT_PATH__";
const CANARY = "__CANARY__" === "1";
const MAIN = JSON.stringify({"id": "root", "type": "row", "titlebar": "none", "traffic_lights": [12, 16], "background": "canvas", "terminal_padding": [14, 12], "divider": {"width": 1, "color": "border"}, "children": [{"id": "sidebar", "type": "column", "size": {"px": 268}, "min": 44, "max": 480, "background": "chrome", "resizable": false, "children": [{"id": "brand", "type": "block", "size": {"px": 46}, "window_drag": true, "content": {"mod": "workspace-chrome"}}, {"id": "sidebar-lists", "type": "column", "children": [{"id": "spaces", "type": "block", "size": {"weight": 1}, "min": 90, "content": {"mod": "spaces"}}, {"id": "agents", "type": "block", "size": {"weight": 1}, "min": 90, "content": {"mod": "agents"}}]}, {"id": "sidebar-footer", "type": "block", "size": {"px": 69}, "content": {"mod": "workspace-chrome", "props": {"footer": true}}}]}, {"id": "work", "type": "column", "resizable": false, "children": [{"id": "tabs", "type": "block", "size": {"px": 42}, "window_drag": true, "content": {"mod": "tabs"}}, {"id": "work-body", "type": "row", "padding": 8, "gap": 8, "children": [{"id": "main", "type": "block", "content": {"tab": "active", "pane": {"gap": 8, "radius": 10, "background": "background", "lone": true, "border": {"width": 1, "color": "border"}, "focus": {"width": 1, "color": "accent"}, "header": {"content": {"mod": "pane"}, "height": 30, "position": "top", "reveal": "always"}}}}, {"id": "panel", "type": "column", "hidden": true, "size": {"px": 368}, "min": 280, "max": 900, "children": [{"id": "panel-body", "type": "stack", "active": "files", "children": [{"id": "files", "type": "block", "content": {"mod": "files"}}, {"id": "changes", "type": "block", "content": {"mod": "changes"}}]}]}]}, {"id": "status", "type": "block", "size": {"px": 28}, "content": {"mod": "workspace-status"}}]}]});

const SUITES = {
  profiles(assert) {
    // Bar row height: Herdr's sheet layout has an 8px work-bottom spacer.
    const sheet = JSON.stringify({ id: "root", type: "row", children: [{ id: "work", type: "column", children: [
      { id: "work-body", type: "row", children: [{ id: "sheet", type: "row", children: [{ id: "main", type: "block" }] }] },
      { id: "work-bottom", type: "row", size: { px: 8 }, children: [] },
    ] }] });
    const d = JSON.parse(L.planUsageLayout(null, sheet, "main").text);
    const findId = (n, id, out = []) => { if (n && typeof n === "object") { if (n.id === id) out.push(n); for (const c of n.children || []) findId(c, id, out); } return out; };
    const statusRows = findId(d, "status");
    assert(statusRows.length === 1 && statusRows[0].size.px >= 28, "bar row is at least 28px over an 8px work-bottom");
    // A layout with both work-bottom and a deeper status gets one status node.
    const both = JSON.stringify({ id: "root", type: "column", children: [
      { id: "work-bottom", type: "row", size: { px: 8 }, children: [] },
      { id: "work", type: "column", children: [{ id: "work-body", type: "row", children: [{ id: "main", type: "block" }] }, { id: "status", type: "block", size: { px: 28 }, content: { mod: "workspace-status" } }] },
    ] });
    const d2 = JSON.parse(L.planUsageLayout(null, both, "main").text);
    assert(findId(d2, "status").length === 1 && findId(d2, "ai-usage-bar").length === 1, "never two status nodes");

    // Profile saves: edit by identity, keep what this version doesn't understand.
    const text = JSON.stringify({ accounts: [
      { id: "a", provider: "claude", label: "A", note: "keep" },
      { provider: "future-ai", label: "F" },
      { id: "b", provider: "codex", label: "B", machine: "devbox" },
    ], prices: { m: [1, 1, 1, 1] }, futureKey: 1 });
    const same = (p) => p.provider === "codex" && p.machine === "devbox" && p.id === "b";
    const out = JSON.parse(applyAccountsMutation(text, (l) => l.map((p) => (same(p) ? { ...p, enabled: false } : p))).text);
    assert(out.accounts.some((a) => a.provider === "future-ai") && out.futureKey === 1 && out.prices, "unknown entries and keys survive a save");
    assert(out.accounts.find((a) => a.id === "a")?.note === "keep" && out.accounts.find((a) => a.id === "b")?.enabled === false, "unknown fields kept; toggle hits the matched profile");
    let threw = false;
    try { applyAccountsMutation("{ broken", (l) => l); } catch { threw = true; }
    assert(threw, "an invalid accounts file is never overwritten");
    const dupText = JSON.stringify({ accounts: [
      { provider: "claude", label: "Work", configDir: "/a", enabled: false },
      { provider: "claude", label: "Work", configDir: "/b", note: "n2" },
    ] });
    const dupAll = parseAccountsConfig(dupText, { includeDisabled: true });
    assert(dupAll.map((p) => p.id).join() === "work,work-2" && parseAccountsConfig(dupText).map((p) => p.id).join() === "work-2", "duplicate profiles get distinct, stable ids");
    const afterDelete = JSON.parse(applyAccountsMutation(dupText, (l) => l.filter((p) => p.id !== dupAll[0].id)).text).accounts;
    const hostEnv = cleanProfileEnv({ OLLAMA_HOST: "http://user:pw@10.0.0.5:11434", LMSTUDIO_HOST: "http://10.0.0.6:1234" });
    assert(hasUrlUserinfo("http://u:p@h") && !hasUrlUserinfo("http://h:1") && !hostEnv.env.OLLAMA_HOST && hostEnv.env.LMSTUDIO_HOST && hostEnv.refused.includes("OLLAMA_HOST"), "host settings with a password are refused");
    const hostDir = parseAccountsConfig(JSON.stringify({ accounts: [{ provider: "ollama", configDir: "http://u:pw@box:11434" }] }))[0];
    assert(hostDir.configDir === null && hostDir.invalidEndpoint, "a host URL profile folder drops user:password");
    setShowEmails(false);
    assert(redactText("ssh devbox.tail1.ts.net and printer.local in /root/x") === "ssh <host> and <host> in ~/x", "private host names and /root masked");
    assert(afterDelete.length === 1 && afterDelete[0].configDir === "/b" && afterDelete[0].note === "n2", "deleting one duplicate leaves the other and its fields");
  },
  anonymous(assert) {
    setShowEmails(false);
    setKnownMachines(["100.64.0.1", "devbox"]);
    assert(machineName(null) === "This computer" && machineName("100.64.0.1") === "Remote 1" && machineName("devbox") === "Remote 2", "hidden: machines become Remote N");
    const acct = { email: "a.person@example.com", name: "A Person", plan: "Plus", label: null };
    assert(formatAccountTag(acct) === "Plus" && formatAccountSummary(acct) === "Plus", "hidden: tag and summary show only the plan");
    assert(formatEntryTitle({ machine: "100.64.0.1" }, { account: acct }, true) === "Remote 1", "hidden: entry title has no name or IP");
    assert(formatAccountTag({ name: "somelogin", plan: "Individual" }) === "Individual", "hidden: a login is not shown");
    assert(formatAccountSummary({ label: "API Active", plan: "Pay as you go" }) === "API Active · Pay as you go", "status labels still show");
    const r = redactText("ssh 100.64.0.1: denied for a.person@example.com in /Users/someone/.codex at 13:10:05");
    assert(!/100\.64|example\.com|someone/.test(r) && r.includes("13:10:05"), "hidden: error text masks IPs, emails, home folders");
    const r6 = redactText("ssh fd7a:115c:a1e0::1: denied at 13:10:05 for local::claude::default");
    assert(!/fd7a|a1e0/.test(r6) && r6.includes("<ip>") && r6.includes("13:10:05") && r6.includes("local::claude::default"), "hidden: compressed IPv6 masked without mangling clock or keys");
    assert(redactText("timeout on devbox") === "timeout on Remote 2", "hidden: machine names in errors");
    assert(redactText("/Users/someone/.claude-work") === "~/.claude-work", "hidden: config dir home path masked");
    const st = stripIdentity(acct);
    assert(!st.email && !("name" in st) && !("orgName" in { ...stripIdentity({ ...acct, orgName: "x" }) }) && st.plan === "Plus", "stored accounts keep only label and plan");
    const sh = stripHealthIdentity({ cpu: { pct: 10 }, tailscale: { connected: true, ip: "100.64.0.1" } });
    assert(sh.tailscale.connected === true && sh.tailscale.ip === null, "stored health drops Tailscale IP while hidden");
    setShowEmails(true);
    assert(machineName("devbox") === "devbox" && accountIdentity(acct) === "a.person" && redactText("100.64.0.1") === "100.64.0.1", "shown: names, handles and addresses");
    setShowEmails(false);
  },
  cli(assert) {
    // runPython/runCli call exec before their first await, so a recording exec sees the command synchronously.
    const calls = [];
    const rec = (cmd, args) => { calls.push({ cmd, args }); return new Promise(() => {}); };
    const ref = { OPENROUTER_API_KEY: { file: "~/work.key" } };
    runPython(rec, null, "print(1)", [], 1000, ref);
    const py = calls[0].args[2];
    assert(calls[0].cmd === "python3" && /O_NOFOLLOW/.test(py) && /O_NONBLOCK/.test(py) && /S_ISREG/.test(py) && py.includes("fh.read(limit + 1)") && CREDENTIAL_FILE_MAX_BYTES === 65536, "python ref: no symlinks, no FIFO blocking, regular files only, bounded read");
    assert(calls[0].args.includes("@@ai-usage-ref:file:~/work.key") && !py.includes("work.key"), "python ref: target passed as an argument, not in the script");
    runCli(rec, null, "codex", ["--version"], 1000, ref);
    assert(calls[1].cmd === "/bin/sh" && calls[1].args[1].includes('exec "$py" -I') &&
      calls[1].args.some((arg) => arg.includes("os.O_NOFOLLOW") && arg.includes("fh.read(limit + 1)")), "CLI resolves references with the same descriptor-based helper");
    runPython(rec, "devbox", "print(1)", ["a"], 1000, null);
    assert(calls[2].cmd === "python3" && calls[2].args[0] === "-I" && calls[2].args[1] === "-c" && calls[2].args[3] === "a", "python without env runs the script directly (isolated)");
  },
  audit2(assert) {
    const calls = [];
    const rec = (cmd, args) => { calls.push({ cmd, args }); return new Promise(() => {}); };
    runPython(rec, null, "print(1)", []);
    runPython(rec, null, "print(1)", [], 1000, { OPENROUTER_API_KEY: { file: "~/k" } });
    assert(calls.every((c) => c.args[0] === "-I" && c.args[1] === "-c"), "audit2: every python helper runs isolated (-I)");
    assert(calls[1].args[2].includes("unicodedata.category(c)"), "audit2: python ref refuses control characters");
    runCli(rec, null, "codex", [], 1000, { OPENROUTER_API_KEY: { file: "~/k" }, CLAUDE_CONFIG_DIR: "~/cfg" });
    assert(calls[2].args.some((arg) => arg.includes("original_env = dict(os.environ)") &&
      arg.includes('value.startswith("~/")')), "CLI expands tilde and resolves references against the original environment");
    assert(SAFE_HTTP_PY.includes("def safe_error") && !SAFE_HTTP_PY.includes("str(e)"), "audit2: credentialed helpers report fixed error text");
    assert(LOCAL_LLM_SCRIPT.includes('(m.group(1) + "000000")[:6]') && LOCAL_TOKENS_SCRIPT.includes('(m.group(1) + "000000")[:6]'), "audit2: timestamps normalised to 6 fractional digits for Python 3.9");
    assert(LOCAL_LLM_SCRIPT.includes("MODEL_ID_RE") && !LOCAL_LLM_SCRIPT.includes('[^"]{2,120}'), "audit2: LM Studio model names must look like model ids");
  },
  providers(assert) {
    const leak = { code: 1, stdout: "", stderr: "Traceback ... secret@example.com 10.1.2.3" };
    const e1 = helperExitError(leak, "Claude usage");
    assert(e1.message === "Claude usage helper exited with code 1", "helper failure hides stderr text");
    const e2 = helperExitError({ code: 78, stderr: "Credential reference unavailable: CLAUDE_CODE_OAUTH_TOKEN\n" }, "Claude usage");
    assert(e2.message === "Credential reference unavailable: CLAUDE_CODE_OAUTH_TOKEN", "missing credential reference names only the variable");
    assert(!/secret/.test(helperExitError({ code: 78, stderr: "Credential reference unavailable: x@secret.com" }, "X").message), "exit 78 with odd text stays generic");
    assert(claudeErrorText({ ok: false, status: 500, reason: "http" }) === "Anthropic usage API error (HTTP 500)", "Claude HTTP errors use status only");
    assert(/network error/.test(claudeErrorText({ ok: false, status: 0, reason: "network" })), "Claude network errors are typed");
    assert(/No Claude Code OAuth/.test(claudeErrorText({ ok: false, error: "No Claude Code OAuth credentials found." })), "fixed helper messages still pass through");
  },
  prices(assert) {
    const now = Date.UTC(2026, 11, 3, 12);
    assert(PRICE_LIST_URL.startsWith("https://models.dev/"), "price list is fetched over HTTPS from models.dev");
    assert(/^Built-in table/.test(priceSourceSummary("builtin", { count: 90, prices: {} }, now)), "built-in source ignores a cached list");
    const live = priceSourceSummary("live", { count: 90, prices: { a: [1, 1, 1, 1] }, fetchedAt: now - 3 * 3600e3 }, now);
    assert(live.includes("90") && live.includes("3h ago"), "live source shows model count and age");
    const failed = priceSourceSummary("live", { count: 90, prices: { a: [1, 1, 1, 1] }, fetchedAt: now - 30 * 3600e3, checkedAt: now - 600e3, error: "timeout" }, now);
    assert(failed.includes("keeping this copy"), "a failed update keeps the last list");
    assert(/Couldn't reach/.test(priceSourceSummary("live", { error: "x", checkedAt: now }, now)), "no list yet: says built-in is used");
    assert(autoMatchCloudBenchmark("llama3.1:8b").id === "mini" && autoMatchCloudBenchmark("gemma3").id === "mini", "7-9B models compare against Mini");
    assert(autoMatchCloudBenchmark("qwen2.5-coder:32b").id === "sonnet", "coder models compare against Sonnet");
  },
  layout(assert) {
      const p1 = L.planUsageLayout(null, MAIN, "main");
      assert(p1.ok && p1.created && p1.changed, "first run creates main-usage");
      const doc = JSON.parse(p1.text);
      const b = L.usageBlocksIn(doc);
      assert(b.bar && b.panel, "bar and panel blocks present");
      assert(L.findLayoutNode(doc, "ai-usage-panel").hidden === false, "panel visible on first setup");
      const st = L.findLayoutNode(doc, "status");
      assert(st.type === "row" && st.children[0].content.mod === "workspace-status" && st.children[1].id === "ai-usage-bar", "status wrapped in row: workspace-status + bar");
      assert(L.findLayoutNode(doc, "work-body").children.at(-1).id === "ai-usage-panel", "panel appended to work-body");
      assert(L.layoutHasAnchors(JSON.parse(MAIN)) && !L.usageBlocksIn(JSON.parse(MAIN)).bar, "source doc not mutated");
      const p2 = L.planUsageLayout(p1.text, null, "main");
      assert(p2.ok && !p2.created && !p2.changed && p2.text === p1.text, "re-run is a no-op");
      const d2 = JSON.parse(p1.text);
      L.findLayoutNode(d2, "ai-usage-panel").hidden = true;
      L.findLayoutNode(d2, "ai-usage-panel").size = { px: 500 };
      const srow = L.findLayoutNode(d2, "status"); srow.children = srow.children.filter((c) => c.id !== "ai-usage-bar");
      const p3 = L.planUsageLayout(JSON.stringify(d2), null, "main");
      const d3 = JSON.parse(p3.text);
      const pn = L.findLayoutNode(d3, "ai-usage-panel");
      assert(p3.changed && L.usageBlocksIn(d3).bar && pn.hidden === true && pn.size.px === 500, "repair re-adds bar, keeps user's panel state");
      const p4 = L.planUsageLayout(null, JSON.stringify({ id: "root", type: "row", children: [] }), "terminals");
      assert(!p4.ok && /status/.test(p4.error), "layout without anchors refused");
      assert(!L.planUsageLayout(null, null, "nope").ok, "missing source refused");
      assert(!L.planUsageLayout(null, "{oops", "main").ok, "invalid JSON refused");
      const sheetMain = JSON.stringify({
        id: "root",
        type: "row",
        children: [
          {
            id: "work",
            type: "column",
            children: [
              {
                id: "work-body",
                type: "row",
                children: [{ id: "sheet", type: "row", children: [{ id: "main", type: "block" }] }],
              },
              { id: "work-bottom", type: "row", size: { px: 8 }, children: [] },
            ],
          },
        ],
      });
      const pSheet = L.planUsageLayout(null, sheetMain, "main");
      const dSheet = JSON.parse(pSheet.text);
      assert(
        pSheet.ok &&
          pSheet.created &&
          L.usageBlocksIn(dSheet).bar &&
          L.usageBlocksIn(dSheet).panel &&
          L.findLayoutNode(dSheet, "sheet").children.some((c) => c.id === L.PANEL_BLOCK_ID),
        "new Herdr sheet layout docks panel inside sheet and bar at bottom",
      );
      const countIds = (n, id) => (!n || typeof n !== "object" ? 0 : (n.id === id ? 1 : 0) + (Array.isArray(n.children) ? n.children.reduce((a, c) => a + countIds(c, id), 0) : 0));
      const migrated = JSON.stringify({
        id: "root", type: "row", children: [{ id: "work", type: "column", children: [
          { id: "work-body", type: "row", children: [
            { id: "sheet", type: "row", children: [{ id: "main", type: "block" }] },
            { id: L.PANEL_BLOCK_ID, type: "block", hidden: true, content: { mod: "ai-usage-monitor" } },
          ] },
          { id: "status", type: "row", children: [{ id: L.BAR_BLOCK_ID, type: "block" }] },
        ] }],
      });
      const pMig = L.planUsageLayout(migrated, null, "main");
      const dMig = JSON.parse(pMig.text);
      assert(pMig.ok && L.findLayoutNode(dMig, L.PANEL_BLOCK_ID).type === "column" && countIds(dMig, L.PANEL_BLOCK_ID) === 1 && countIds(dMig, L.BAR_BLOCK_ID) === 1, "migrated layout with panel under work-body and a sheet gains no second panel");
      const customBottom = JSON.stringify({
        id: "root", type: "row", children: [{ id: "work", type: "column", children: [
          { id: "work-body", type: "row", children: [{ id: "main", type: "block" }] },
          { id: "work-bottom", type: "block", size: { px: 30 }, content: { mod: "my-ticker", props: { x: 1 } } },
        ] }],
      });
      const dCb = JSON.parse(L.planUsageLayout(null, customBottom, "main").text);
      const keptBottom = L.findLayoutNode(dCb, "work-bottom");
      assert(keptBottom && keptBottom.content.mod === "my-ticker" && keptBottom.content.props.x === 1 && L.findLayoutNode(dCb, "status").size.px === 30 && countIds(dCb, L.BAR_BLOCK_ID) === 1, "custom work-bottom content is kept next to the bar");
      assert(L.isSafeLayoutName("main") && L.isSafeLayoutName("main-usage") && L.isSafeLayoutName("my_layout.v2"), "plain layout names accepted");
      assert(!L.isSafeLayoutName("../main") && !L.isSafeLayoutName("a/b") && !L.isSafeLayoutName("..") && !L.isSafeLayoutName(".hidden") && !L.isSafeLayoutName("a\nb") && !L.isSafeLayoutName('a"b') && !L.isSafeLayoutName(""), "layout names with separators, dots or quotes refused");
        },

  forecast(assert) {
      const now = 10 * 3600e3, M = 60e3;
      // 60% -> 40% over 60 min: 20%/h, 40% left => ~2h; reset in 5h => runs out first
      const hist = [{ at: now - 60 * M, rem: 0.6 }, { at: now - 30 * M, rem: 0.5 }];
      const p = estimateBurnEta(hist, 0.4, now + 300 * M, now);
      assert(p && p.willDepleteBeforeReset && Math.abs(p.etaMs - 120 * M) < M, "ETA ~2h, before 5h reset");
      assert(/^Empty in ~/.test(p.label) && /resets in/.test(p.label), "label: " + p.label);
      const q = estimateBurnEta(hist, 0.4, now + 60 * M, now);
      assert(q && !q.willDepleteBeforeReset && /at this pace/.test(q.label), "reset first -> old label: " + q.label);
      const e1 = { key: "a" }, e2 = { key: "b" };
      const live = [{ entry: e1, snap: { lowestRemaining: 0.4, nextResetMs: now + 300 * M } }, { entry: e2, snap: { lowestRemaining: 0.9, nextResetMs: now + 300 * M } }];
      assert(groupDepletionForecast(live, { a: hist }, now) === null, "healthy second account -> no group forecast");
      const hist2 = [{ at: now - 60 * M, rem: 0.95 }, { at: now - 30 * M, rem: 0.92 }];
      const live2 = [live[0], { entry: e2, snap: { lowestRemaining: 0.9, nextResetMs: now + 9000 * M } }];
      const g = groupDepletionForecast(live2, { a: hist, b: hist2 }, now);
      assert(g && Math.abs(g.etaMs - 1080 * M) < M, "both at risk (2h, 18h) -> longest ETA 18h");
      const live4 = [live[0], { entry: e2, snap: { lowestRemaining: 0.9, nextResetMs: now + 300 * M } }];
      assert(groupDepletionForecast(live4, { a: hist, b: hist2 }, now) === null, "second account resets before its 18h ETA -> null");
      const hist3 = [{ at: now - 60 * M, rem: 0.8 }, { at: now - 30 * M, rem: 0.7 }];
      const live3 = [live[0], { entry: e2, snap: { lowestRemaining: 0.6, nextResetMs: now + 600 * M } }];
      const g3 = groupDepletionForecast(live3, { a: hist, b: hist3 }, now);
      assert(g3 && Math.abs(g3.etaMs - 180 * M) < M, "both at risk -> longest ETA (3h)");
      assert(groupDepletionForecast([], {}, now) === null && groupDepletionForecast(live, {}, now) === null, "no history -> null");
        },

  alerts(assert) {
    assert(quotaAlertTag(0.5, 0.2, 0.2) === "low", "crossing down to the threshold -> low");
    assert(quotaAlertTag(0.2, 0.1, 0.2) === null, "already low -> no repeat");
    assert(quotaAlertTag(0.1, 0.95, 0.2) === "reset", "low -> 95% -> reset");
    assert(quotaAlertTag(0.1, 0.5, 0.2) === null, "partial recovery -> nothing");
    assert(quotaAlertTag(0.5, 0.1, 0) === null, "threshold 0 disables alerts");
    assert(isMajorIncident({ indicator: "critical" }) && isMajorIncident({ indicator: "major" }), "major/critical are major");
    assert(!isMajorIncident({ indicator: "minor" }) && !isMajorIncident(null), "minor/none are not");
  },

  badge(assert) {
    const b = (o) => badgeText({ mode: "low", threshold: 0.2, fractions: [0.9, 0.15], majorIncident: false, ...o });
    assert(b() === "15%", "low mode under threshold -> lowest %");
    assert(b({ fractions: [0.9, 0.5] }) === null, "low mode, all healthy -> no badge");
    assert(b({ fractions: [0.9, 0.5], majorIncident: true }) === "!", "healthy + major incident -> !");
    assert(b({ mode: "always", fractions: [0.9, 0.5] }) === "50%", "always -> lowest %");
    assert(b({ mode: "off", majorIncident: true }) === null, "off -> nothing");
    assert(b({ fractions: [] }) === null && b({ fractions: [NaN, undefined] }) === null, "no data -> no badge");
    assert(b({ mode: "always", fractions: [1.4, -0.2] }) === "0%", "fractions clamped to 0..1");
  },
  logs(assert) {
    // The Python itself is exercised outside Herdr; these guard the templates.
    const scripts = [LOCAL_TOKENS_SCRIPT, AGENT_SPEND_SCRIPT, LOCAL_LLM_SCRIPT];
    assert(scripts.every((s) => s.includes(SCAN_PY)), "every log reader includes the shared scan helpers");
    assert(SCAN_PY.includes("_sos.path.realpath(root) != root") && SCAN_PY.includes("O_NOFOLLOW") && SCAN_PY.includes("S_ISREG"), "logs: regular files under the intended roots only");
    assert(scripts.every((s) => !/glob\.glob|json\.load\(open|int\([^)]*\bor 0\)/.test(s)), "logs: no unbounded glob, open or int() cast of a record field");
    assert(SCAN_PY.includes("MAX_LINE_BYTES") && SCAN_PY.includes("SCAN_SECONDS") && SCAN_PY.includes("_head_hash"), "logs: bounded work and rotation detection");
    assert(LOCAL_LLM_SCRIPT.includes(String.raw`r'"prompt_tokens"\s*:\s*(\d+)'`) && LOCAL_LLM_SCRIPT.includes(String.raw`\b(qwen|llama`), "logs: regex escapes survive the JS template");
    assert(scripts.every((s) => !/^\s*(match|case) [^=]*:\s*$/m.test(s)), "logs: no Python 3.10 match statements");
  },
};

SUITES.detect = (assert) => {
  const order = ["antigravity", "claude", "grok", "codex", "cursor", "ollama"];
  const enabled = ["antigravity", "claude", "grok", "codex"];
  const p = planDetection({ enabled, found: ["claude", "codex", "cursor"], order });
  assert(p.changed && p.add.join() === "cursor", "adds found optional provider");
  assert(p.hide.join() === "antigravity,grok", "hides defaults that weren't found");
  assert(p.next.join() === "claude,codex,cursor", "result keeps display order");
  const k = planDetection({ enabled, found: ["claude"], order, keep: ["grok"] });
  assert(k.hide.join() === "antigravity,codex", "providers with a saved profile are never hidden");
  const e = planDetection({ enabled, found: [], order });
  assert(!e.changed && e.next.join() === enabled.join(), "nothing found -> nothing hidden");
  assert(!planDetection({ enabled, found: enabled, order }).changed, "all found and shown -> no change");
  const part = planDetection({ enabled, found: ["claude", "cursor"], order, complete: false });
  assert(part.add.join() === "cursor" && part.hide.length === 0, "a machine didn't answer -> add only, hide nothing");
  const agents = [
    { run: ["/home/me/.nvm/versions/node/v22/bin/codex", "--no-daemon"], installed: true },
    { run: ["agy"], installed: true },
    { run: ["grok"], installed: false },
    { run: ["agent"], installed: true },
  ];
  assert(providersFromAgents(agents, ["antigravity", "claude", "grok", "codex", "cursor"]).join() === "antigravity,codex",
    "knownAgents: installed agents map to providers by program name");
  const ids = PROVIDERS.map((x) => x.id);
  assert(ids.every((id) => DETECT_SIGNALS[id]) && Object.keys(DETECT_SIGNALS).every((id) => ids.includes(id)),
    "every provider has detection signals, and no stray ids");
};

SUITES.reorder = (assert) => {
  const ids = ["antigravity", "claude", "grok", "codex"];
  assert(reorderIds(ids, "codex", "claude").join() === "antigravity,codex,claude,grok", "drag left lands before the target");
  assert(reorderIds(ids, "antigravity", "grok").join() === "claude,grok,antigravity,codex", "drag right lands after the target");
  assert(reorderIds(ids, "claude", "claude").join() === ids.join(), "drop on itself -> unchanged");
  assert(reorderIds(ids, "nope", "claude").join() === ids.join(), "unknown id -> unchanged");
  assert(ids.join() === "antigravity,claude,grok,codex", "input not mutated");
};

SUITES.privacy = (assert) => {
  const acct = { email: "jane.doe@example.com", plan: "Max 5x" };
  const entry = { id: "default", label: null, machine: null, isDefault: true };
  setShowEmails(false);
  assert(formatAccountTag(acct) === "Max 5x", "emails hidden: tag is the plan only");
  assert(formatAccountSummary(acct) === "Max 5x", "emails hidden: summary is the plan only");
  assert(formatEntryTitle(entry, { account: acct }, false) === "Default", "emails hidden: title falls back to Default");
  assert(formatEntryTitle({ ...entry, isDefault: false, label: "Work" }, { account: acct }, false) === "Profile", "profile label hidden by default");
  setShowEmails(true);
  assert(formatAccountTag(acct) === "Max 5x · jane.doe", "emails on: tag shows the handle");
  assert(formatEntryTitle(entry, { account: acct }, false) === "jane.doe", "emails on: title shows the handle");
  setShowEmails(false);

  const now = 100 * 3600e3;
  const pruned = pruneHistoryMap({ a: [{ at: now - 30 * 3600e3, rem: 1 }, { at: now - 3600e3, rem: 0.5 }], b: [{ at: now - 40 * 3600e3, rem: 1 }] }, now);
  assert(pruned.a.length === 1 && !("b" in pruned), "history: old points and emptied accounts dropped");

  assert(csvCell("=HYPERLINK(1)") === "'=HYPERLINK(1)" && csvCell("@cmd") === "'@cmd" && csvCell("+1+1") === "'+1+1", "csv: formulas defused");
  assert(csvCell("  =1+1") === "'  =1+1", "csv: whitespace-prefixed formulas defused");
  assert(csvCell("-12.5") === "-12.5" && csvCell("42%") === "42%", "csv: plain numbers untouched");
  assert(csvCell('a,"b"') === '"a,""b"""', "csv: quoting kept");

  const n = makeNamer(true);
  assert(n("machine", "devbox") === "machine-1" && n("machine", "laptop") === "machine-2" && n("machine", "devbox") === "machine-1", "namer: stable numbering");
  assert(n("machine", "local") === "local" && makeNamer(false)("machine", "devbox") === "devbox", "namer: local kept, off keeps names");

  const provider = { id: "claude", name: "Claude Code" };
  const items = [{ provider, entry: { id: "work", label: "Jane work", machine: "janes-mac", isDefault: false }, snap: { lowestRemaining: 0.5, account: acct, groups: [] } }];
  const tokens = { today: {}, week: {}, month: {}, topModels: [], topProjects: [{ name: "secret-repo", costUsd: 1, tokens: 5 }] };
  const csv = buildCsvReport({ liveItems: items, localTokens: tokens, now });
  assert(!/janes-mac|Jane work|secret-repo|jane\.doe|example\.com/.test(csv), "csv export: no names or emails by default");
  const json = buildJsonReport({ liveItems: items, localTokens: tokens, now });
  assert(!/janes-mac|Jane work|secret-repo|jane\.doe|example\.com/.test(json), "json export: no names or emails by default");
  assert(/janes-mac/.test(buildCsvReport({ liveItems: items, now, redact: false })), "export with real names when turned on");
};

SUITES.credentials = (assert) => {
  assert(describeProviderError("HTTP 403: private response text") === "Provider denied access to usage data.", "provider response bodies are discarded");
  assert(describeProviderError("Credential reference unavailable: OPENROUTER_API_KEY") === "Credential reference unavailable: OPENROUTER_API_KEY", "known credential names remain actionable");
  assert(describeProviderError("Credential reference unavailable: POTENTIAL_SECRET") === "Could not refresh provider usage.", "arbitrary diagnostic content is discarded");
  const c = cleanProfileEnv({
    OPENROUTER_API_KEY: "sk-plain-secret",
    DEEPSEEK_API_KEY: { file: "~/.deepseek/work_key" },
    MOONSHOT_API_KEY: { fromEnv: "MOONSHOT_WORK_KEY" },
    ZAI_API_KEY: { keychain: "zai-work" },
    CLAUDE_CONFIG_DIR: "~/.claude-work",
    BAD_REF: { file: "a", fromEnv: "b" },
  });
  assert(c.refused.join() === "OPENROUTER_API_KEY,BAD_REF", "plain-text secret and ambiguous reference refused");
  assert(c.env.DEEPSEEK_API_KEY.file === "~/.deepseek/work_key" && c.env.MOONSHOT_API_KEY.fromEnv === "MOONSHOT_WORK_KEY" && c.env.ZAI_API_KEY.keychain === "zai-work", "references kept");
  assert(c.env.CLAUDE_CONFIG_DIR === "~/.claude-work" && !("OPENROUTER_API_KEY" in c.env), "settings kept, secret value gone");

  const file = JSON.stringify({ accounts: [{ id: "work", provider: "openrouter", machine: "local", env: { OPENROUTER_API_KEY: "sk-plain-secret", OPENAI_MONTHLY_BUDGET: "10" } }] });
  const parsed = parseAccountsConfig(file, { includeDisabled: true });
  assert(!JSON.stringify(parsed).includes("sk-plain-secret") && parsed[0].envRefused.join() === "OPENROUTER_API_KEY", "loaded profiles never hold the plain secret");
  const saved = serializeAccountsConfig(parsed);
  assert(!saved.includes("sk-plain-secret"), "saving profiles removes legacy plaintext credentials");
  assert(!cleanProfileEnv({ PATH: "/custom/bin" }).env, "unsupported profile overrides are refused");
  assert(!cleanProfileEnv({ DEEPSEEK_API_KEY: { file: "~/.deepseek/work_key" } }, { allowCredentials: false }).env, "wildcard profiles refuse credential references");

  const provider = { id: "openrouter", launchCmd: ["openrouter-cli"] };
  const argv = buildLaunchArgv(provider, { env: { OPENROUTER_API_KEY: { file: "~/.openrouter/work_key" } } });
  assert(argv?.[2].includes('exec "$py" -I') && argv.some((arg) => arg.includes("os.O_NOFOLLOW")) &&
    argv.includes("@@ai-usage-ref:file:~/.openrouter/work_key"), "launch resolves references on the target machine");
  const argv2 = buildLaunchArgv(provider, { env: { OPENROUTER_API_KEY: "sk-plain-secret" } });
  assert(!JSON.stringify(argv2).includes("sk-plain-secret"), "launch never exports a plain-text secret");
  const opc = cleanProfileEnv({ OPENCODE_API_KEY: { fromEnv: "OPC_WORK_KEY" }, OPENCODE_CONFIG_DIR: "~/.opencode-work" });
  assert(opc.refused.length === 0 && opc.env.OPENCODE_API_KEY.fromEnv === "OPC_WORK_KEY" && opc.env.OPENCODE_CONFIG_DIR === "~/.opencode-work", "opencode profile settings and credential ref accepted");
};

SUITES.limits = (assert) => {
  // Wed 2 Dec 2026, 13:00 local time.
  const now = new Date(2026, 11, 2, 13, 0, 0).getTime();
  const at = (y, mo, d, h, mi = 0) => new Date(y, mo, d, h, mi, 0).getTime();
  const screen = (msg) => ["> fix the tests", "", "  ⎿  " + msg, "", "╭────╮", "│ >  │", "╰────╯", "  ? for shortcuts"].join("\n");

  let n = parseLimitNotice(screen("5-hour limit reached ∙ resets 3pm"), now);
  assert(n && n.resetAt === at(2026, 11, 2, 15), "Claude: resets 3pm, today");
  n = parseLimitNotice(screen("You've hit your limit · resets 11am (UTC)"), now);
  assert(n && n.resetAt === at(2026, 11, 3, 11), "a time already past means tomorrow");
  n = parseLimitNotice(screen("Weekly limit reached ∙ resets Mon 9am"), now);
  assert(n && n.resetAt === at(2026, 11, 7, 9), "weekday: the next Monday");
  n = parseLimitNotice(screen("Claude usage limit reached. Your limit will reset at 3:30pm."), now);
  assert(n && n.resetAt === at(2026, 11, 2, 15, 30), "minutes and 'reset at'");
  n = parseLimitNotice(screen("Claude AI usage limit reached|1796241366"), now);
  assert(n && n.resetAt === 1796241366000, "epoch form");
  n = parseLimitNotice(screen("■ You've hit your usage limit. Upgrade to Pro, or try again at Dec 5th, 2026 3:05 PM."), now);
  assert(n && n.resetAt === at(2026, 11, 5, 15, 5), "Codex: try again at a date and time");
  n = parseLimitNotice(screen("■ You've hit your usage limit. Try again in 4 days 2 hours 5 minutes."), now);
  assert(n && n.resetAt === now + ((4 * 24 + 2) * 60 + 5) * 60e3, "Codex: try again in a duration");
  n = parseLimitNotice(screen("Quota exceeded for model gemini-3-pro. Please try again later."), now);
  assert(n && n.resetAt === null && !("line" in n), "limit with no time: resetAt null, terminal text omitted");
  n = parseLimitNotice(screen("Weekly limit reached ∙ resets 15:00"), now);
  assert(n && n.resetAt === at(2026, 11, 2, 15), "24-hour clock");

  const quoted = ["The banner says 5-hour limit reached ∙ resets 3pm", ...Array.from({ length: 20 }, (_, i) => `line ${i}`)].join("\n");
  assert(parseLimitNotice(quoted, now) === null, "a limit message far up the screen doesn't count");
  assert(parseLimitNotice(screen("Running tests... rate limiting is handled by the client"), now) === null, "ordinary text about limits doesn't count");
  assert(parseLimitNotice("", now) === null, "empty screen");

  assert(spendKind({ app: "claude-code" }) === "claude" && spendKind({ app: "codex" }) === "codex" && spendKind({ app: "agy" }) === "antigravity", "spend reader by app");
  assert(spendKind({ app: null, program: { key: "claude", name: "Claude Code" } }) === "claude", "spend reader by program");
  assert(spendKind({ app: "grok" }) === null, "no reader for agents without a session log");

  const ctxOk = formatContextFill(100000, 200000);
  assert(ctxOk && ctxOk.pct === 50 && ctxOk.level === "good" && ctxOk.label === "Ctx 50%", "context fill: 50% good");
  const ctxWarn = formatContextFill(160000, 200000);
  assert(ctxWarn && ctxWarn.pct === 80 && ctxWarn.level === "warning", "context fill: 80% warning");
  const ctxCrit = formatContextFill(185000, 200000);
  assert(ctxCrit && ctxCrit.pct === 93 && ctxCrit.level === "critical", "context fill: 93% critical");
  assert(formatContextFill(0, 200000) === null && formatContextFill(100, 0) === null, "context fill: invalid inputs -> null");

  const cw = formatCacheWarmth(now - 95 * 1000, 300000, now);
  assert(cw && cw.label === "cache 3m 25s" && cw.shortLabel === "3m", "cache warmth: countdown + short label");
  assert(formatCacheWarmth(now - 301 * 1000, 300000, now) === null, "cache warmth: expired -> null");

  assert(formatMemoryMb(485) === "485 MB" && formatMemoryMb(1536) === "1.5 GB" && formatMemoryMb(0) === null, "memory formatting");
  assert(isHeavyIdleAgent({ status: "done" }, { rssMb: 420, lastAt: now - 20 * 60e3 }, now) === true, "heavy idle agent flagged");
  assert(isHeavyIdleAgent({ status: "working" }, { rssMb: 600, lastAt: now - 20 * 60e3 }, now) === false, "working agent not flagged idle");
  assert(isHeavyIdleAgent({ status: "done" }, { rssMb: 250, lastAt: now - 20 * 60e3 }, now) === false, "light idle agent not flagged");

  assert(formatWeeklyAllowance("weekly", 0.72, now + 4 * 86400e3, now) === "~18%/day left", "weekly allowance: daily target");
  assert(formatWeeklyAllowance("weekly", 0.5, now + 6 * 3600e3, now) === null, "weekly allowance: hidden under 12h");
  assert(formatWeeklyAllowance("5h", 0.5, now + 4 * 86400e3, now) === null, "weekly allowance: weekly windows only");
};

SUITES.analyticsAndAlerts = (assert) => {
  const days = [
    { date: "2026-11-29", costUsd: 0, tokens: 0 },
    { date: "2026-11-30", costUsd: 5.0, tokens: 1000000 },
    { date: "2026-12-01", costUsd: 20.0, tokens: 4000000 },
    { date: "2026-12-02", costUsd: 10.0, tokens: 2000000 },
  ];
  const hm = buildActivityHeatmap(days, 28);
  assert(hm && hm.activeDays === 3 && hm.streakDays === 3 && hm.peakDay?.date === "2026-12-01" && hm.cells[2].level === 4 && hm.cells[0].level === 0, "activity heatmap stats and levels");
  assert(buildActivityHeatmap([{ date: "2026-12-01", costUsd: 0, tokens: 0 }], 28) === null, "empty heatmap -> null");

  const spendAlerts = evaluateSpendAlerts({
    todayUsd: 28.5,
    dailyCapUsd: 25,
    dateKey: "2026-12-02",
    sessions: [
      { address: "t1", name: "Claude", costUsd: 12.4 },
      { address: "t2", name: "Codex", costUsd: 2.1 },
    ],
    sessionCapUsd: 10,
  });
  assert(spendAlerts.length === 2 && spendAlerts[0].kind === "daily" && spendAlerts[1].kind === "session" && spendAlerts[1].id.includes("t1"), "spend alerts fire for daily and session caps");

  const groups = [
    { provider: { shortName: "Claude", code: "CLD" }, summary: { maxFrac: 0.14 } },
    { provider: { shortName: "Codex", code: "CDX" }, summary: { maxFrac: 0.9 } },
  ];
  assert(windowTitleText({ mode: "off", threshold: 0.2, groups, majorIncident: false }) === null, "window title off -> null");
  assert(windowTitleText({ mode: "low", threshold: 0.2, groups, majorIncident: false }) === "Herdr · Claude 14%", "window title low shows lowest provider");
  assert(windowTitleText({ mode: "low", threshold: 0.1, groups, majorIncident: false }) === null, "window title low returns null when healthy");
  assert(windowTitleText({ mode: "always", threshold: 0.1, groups, majorIncident: false }) === "Herdr · Claude 14%", "window title always shows tightest quota");

  const cp = parseCustomPrices({
    "Custom-Model": [2, 0.2, 2.5, 10],
    "obj-model": { input: 3, output: 15 },
    bad: [-1, 0, 0, 0],
  });
  assert(cp["custom-model"]?.[3] === 10 && cp["obj-model"]?.[0] === 3 && cp["obj-model"]?.[1] === 0.3 && !cp.bad, "custom price overrides validated");

  const whDirect = parseWebhookConfig({ url: "https://ntfy.sh/test-topic", format: "ntfy" });
  const whRef = parseWebhookConfig({ url: { file: "~/.config/herdr-app/hook" }, format: "slack" });
  const whHttp = parseWebhookConfig({ url: "http://ntfy.sh/insecure" });
  assert(whDirect && whDirect.format === "ntfy" && whDirect.service === "ntfy" && whRef?.source === "file" && whHttp === null, "webhook config enforces https or secret ref");
  const SENTINEL = "SECRET-TOKEN-5c1a";
  const whSlack = parseWebhookConfig({ url: `https://hooks.slack.com/services/T0/B0/${SENTINEL}` });
  const whKey = parseWebhookConfig({ url: { keychain: `svc-${SENTINEL}` } });
  const whLook = parseWebhookConfig({ url: `https://hooks.slack.com.evil.example/${SENTINEL}` });
  assert(!JSON.stringify([whDirect, whRef, whSlack, whKey, whLook]).includes(SENTINEL) && !JSON.stringify(whRef).includes("herdr-app/hook"), "webhook summary keeps no URL, path or reference target");
  assert(whSlack.service === "slack" && whLook.service === "custom", "webhook services match whole DNS labels");
  assert(describeWebhookTarget(whDirect) === "ntfy, URL in settings file (ntfy)" && describeWebhookTarget(whRef) === "file ref (slack)" && !describeWebhookTarget(whLook).includes("evil"), "webhook target label shows no host or path");
  const serialized = serializeAccountsConfig([], { prices: cp, webhook: whDirect });
  assert(serialized.includes('"prices"') && serialized.includes('"webhook"'), "serializeAccountsConfig preserves prices and webhook");

  const wrappedRedacted = buildWeeklyWrapped({
    localTokens: {
      week: { tokens: 12000000, turns: 120, cacheHitPct: 94, costUsd: 42.5, cacheSavedUsd: 88.2 },
      month: { costUsd: 160.0 },
      topModels: [{ model: "claude-sonnet-4-6", costUsd: 35.0 }],
      topProjects: [{ name: "secret-repo", costUsd: 30.0 }],
      daily: days,
    },
    localLlmSavings: { week: { tokens: 2000000, savedUsd: 6.4 } },
    monthlyBudgetUsd: 100,
    now: Date.UTC(2026, 11, 2, 12, 0, 0),
    redact: true,
  });
  assert(wrappedRedacted.includes("1.6x value") && wrappedRedacted.includes("$6.40 saved") && wrappedRedacted.includes("$88.20 via cache") && !wrappedRedacted.includes("secret-repo"), "Weekly Wrapped includes ROI, cache savings, and local savings while hiding repos when redacted");
};

SUITES.switching = (assert) => {
  const item = (id, rem, reset) => ({ provider: { id, shortName: id }, entry: { key: `local::${id}::default` }, snap: { lowestRemaining: rem, nextResetMs: reset } });
  const items = [item("copilot", 0, 5000), item("grok", 0.15, 9000), item("codex", 0.99, 1), item("claude", 0.98, 2)];
  let s = findSwitchSuggestion(items, 0.2);
  assert(s && s.low.provider.id === "copilot" && s.alternatives.map((a) => a.provider.id).join() === "codex,claude", "lowest account first, healthiest alternatives");
  s = findSwitchSuggestion(items, 0.2, { "local::copilot::default": switchDismissToken(items[0]) });
  assert(s && s.low.provider.id === "grok", "a dismissed suggestion moves on to the next low account");
  s = findSwitchSuggestion(items, 0.2, { "local::copilot::default": "5000", "local::grok::default": "9000" });
  assert(s === null, "all dismissed: no banner");
  const reset = [item("copilot", 0, 99999), ...items.slice(1)];
  s = findSwitchSuggestion(reset, 0.2, { "local::copilot::default": "5000" });
  assert(s && s.low.provider.id === "copilot", "a dismissal lapses once that quota's reset changes");
  assert(switchAlternatives(items, items[0]).length === 2, "card switch still finds alternatives after dismissal");
};

SUITES.audit3 = (assert) => {
  // Host URL userinfo hardening: leading whitespace, spaces in password, and scheme-less user@host.
  for (const bad of [
    " http://u:p@10.0.0.5:11434",
    "\thttp://u:p@10.0.0.5:11434",
    "http://u:my pw@10.0.0.5:11434",
    "u:p@10.0.0.5:11434",
  ]) {
    const r = cleanProfileEnv({ OLLAMA_HOST: bad, LMSTUDIO_HOST: bad });
    assert(!r.env && r.refused.includes("OLLAMA_HOST") && r.refused.includes("LMSTUDIO_HOST"), `audit3: refused host userinfo ${JSON.stringify(bad)}`);
  }
  const okPath = cleanProfileEnv({ CLAUDE_CONFIG_DIR: "~/alice@corp/.claude", OLLAMA_HOST: "10.0.0.5:11434" });
  assert(okPath.env?.CLAUDE_CONFIG_DIR === "~/alice@corp/.claude" && okPath.env?.OLLAMA_HOST === "10.0.0.5:11434", "audit3: normal paths with @ and plain host:port allowed");
  const stripped = parseAccountsConfig(JSON.stringify({ accounts: [{ provider: "ollama", configDir: "http://u:my pw@box:11434" }] }))[0];
  assert(stripped.configDir === null && stripped.invalidEndpoint, "credential-bearing server profile is blocked");
  for (const endpoint of ["https://box/path", "https://box?key=synthetic", "box:65536", "https://box/#fragment"]) {
    const row = parseAccountsConfig(JSON.stringify([{ provider: "ollama", configDir: endpoint }]))[0];
    assert(row.configDir === null && profileCredentialError(row), "only a local server origin is persisted");
  }
  const invalid = parseAccountsConfig(JSON.stringify([{ provider: "deepseek", env: { OPENROUTER_API_KEY: { fromEnv: "MOCK_KEY" } } }]))[0];
  assert(!invalid.env && profileCredentialError(invalid) === "Credential reference unavailable: OPENROUTER_API_KEY",
    "a foreign credential slot blocks the profile");
  const savedInvalid = parseAccountsConfig(serializeAccountsConfig([invalid]))[0];
  assert(profileCredentialError(savedInvalid), "an unrelated save does not unblock an invalid credential");

  // Every HTTP provider helper projects its response before stdout and guards inputs.
  const scripts = {};
  for (const p of PROVIDERS) {
    const rec = (cmd, args) => {
      if (cmd === "python3") scripts[p.id] = args[args.indexOf("-c") + 1];
      return new Promise(() => {});
    };
    p.fetch({ exec: rec, machine: null, profile: { id: "default" } });
  }
  for (const id of ["opencode", "deepseek", "kimi", "zai", "minimax", "vercel-gateway"]) {
    assert(typeof scripts[id] === "string" && /def project/.test(scripts[id]), `audit3: ${id} projects upstream JSON before stdout`);
  }
  for (const id of ["ollama", "lmstudio"]) {
    assert(typeof scripts[id] === "string" && scripts[id].includes("must not contain credentials"), `audit3: ${id} refuses credentials in host URL`);
  }
  assert(typeof scripts["openai-api"] === "string" && /except ValueError:\s*\n\s*budget = 0\.0/.test(scripts["openai-api"]), "audit3: openai-api guards non-numeric OPENAI_MONTHLY_BUDGET");
  assert(SAFE_HTTP_PY.includes("def read_small_file") && SAFE_HTTP_PY.includes("S_ISREG"), "audit3: SAFE_HTTP_PY provides bounded regular-file key reads");
  for (const id of ["openrouter", "deepseek", "kimi", "zai", "minimax", "vercel-gateway", "openai-api", "opencode"]) {
    assert(scripts[id].includes("read_small_file(") && !scripts[id].includes('with open(p, "r"'), `audit3: ${id} uses bounded read_small_file for config-dir key files`);
  }
  assert(SCAN_PY.includes("while not scan_over():") && SCAN_PY.includes("if skipping or (len(line) == MAX_LINE_BYTES"), "audit3: SCAN_PY oversized-line drain respects scan_over()");
};

SUITES.repeatAudit = (assert) => {
  const accounts = parseAccountsConfig(JSON.stringify([
    { provider: "deepseek", id: "default", machine: "*" },
    { provider: "deepseek", id: "default", env: { DEEPSEEK_API_KEY: { fromEnv: "LOCAL_FIXTURE" } } },
    { provider: "deepseek", id: "custom", label: "Secret Label", machine: "fixture.internal" },
  ]), { includeDisabled: true });
  const [exact] = resolveProviderEntries("deepseek", [null], accounts);
  assert(exact.env.DEEPSEEK_API_KEY.fromEnv === "LOCAL_FIXTURE", "exact profile takes precedence over earlier wildcard");
  accounts[1].enabled = false;
  assert(resolveProviderEntries("deepseek", [null], accounts).length === 0, "disabled exact default suppresses wildcard and ambient fallback");
  const [defaultRemote, custom] = resolveProviderEntries("deepseek", ["fixture.internal"], accounts);
  assert(defaultRemote.isDefault && custom.id === "custom" && !custom.key.includes("fixture") &&
    !custom.key.endsWith("::custom"), "remote and profile cache identifiers are opaque");
  const invalid = parseAccountsConfig(JSON.stringify([{ id: "default", provider: "deepseek", env: "fixture-invalid" }]))[0];
  const persisted = parseAccountsConfig(serializeAccountsConfig([invalid]))[0];
  assert(profileCredentialError(persisted) === "Profile environment is invalid.", "malformed environment remains blocked after a save");

  const sensitive = "fixture-person@example.invalid";
  const report = buildJsonReport({ liveItems: [{
    provider: { id: "grok", name: "Grok" }, entry: { isDefault: true },
    snap: { account: { plan: sensitive }, groups: [{ name: sensitive, buckets: [{ name: sensitive }] }] },
  }], redact: true });
  assert(!report.includes(sensitive) && report.includes("<email>"), "masked reports redact provider plan and quota labels");
  const llm = summarizeLocalLlmSavings([{ models: [], partial: true, partialReasons: ["oversized JSON log"] }]);
  assert(llm?.partial && llm.week.tokens === 0 && llm.partialReasons[0] === "oversized JSON log",
    "partial local LLM scans remain visible when there are no valid models");
};

// OpenRouter pricing for local models: matched routes price each model, unmatched
// ones keep a cloud benchmark, and nothing claims an OpenRouter figure when no
// price list was supplied.
SUITES.localLlmOpenRouter = (assert) => {
  const prices = {
    "qwen/qwen3-coder": [0.3, 0.3, 1.0],
    "qwen/qwen3-coder-30b-a3b-instruct": [0.07, 0.07, 0.28],
    "qwen/qwen-2.5-coder-32b-instruct": [0.07, 0.07, 0.16],
    "deepseek/deepseek-r1": [0.55, 0.14, 2.19],
    "deepseek/deepseek-r1-distill-qwen-32b": [0.12, 0.12, 0.18],
    "meta-llama/llama-3.1-8b-instruct": [0.02, 0.02, 0.05],
    "meta-llama/llama-3.1-70b-instruct": [0.4, 0.4, 0.4],
    "microsoft/phi-4": [0.07, 0.07, 0.14],
  };

  assert(
    matchOpenRouterModel("qwen3-coder:30b-a3b-q4_K_M", prices)?.id === "qwen/qwen3-coder-30b-a3b-instruct",
    "matcher strips quantization suffixes and matches MoE coder route",
  );
  assert(
    matchOpenRouterModel("deepseek-r1:32b", prices)?.id === "deepseek/deepseek-r1-distill-qwen-32b" &&
      matchOpenRouterModel("deepseek-r1-32b-mlx", prices)?.id === "deepseek/deepseek-r1-distill-qwen-32b",
    "matcher prefers 32B distill over 671B flagship for 32B local models",
  );
  assert(
    matchOpenRouterModel(
      "/Users/dev/.lmstudio/models/lmstudio-community/DeepSeek-R1-Distill-Qwen-32B-GGUF/DeepSeek-R1-Distill-Qwen-32B-Q4_K_M.gguf",
      prices,
    )?.id === "deepseek/deepseek-r1-distill-qwen-32b",
    "matcher extracts filename from full LM Studio GGUF paths",
  );
  assert(
    matchOpenRouterModel("phi4:14b", prices)?.id === "microsoft/phi-4" &&
      matchOpenRouterModel("llama3.1:405b", prices) === null &&
      matchOpenRouterModel("my-custom-finetune-v1", prices) === null,
    "matcher handles unsized single-size models and rejects mismatched sizes or unknown models",
  );

  const scan = (models) => [{ models, partial: false, partialReasons: [] }];
  const model = (name, rt, inp, out, openRouter = null, rawModel = null) => ({
    model: name,
    ...(rawModel ? { rawModel } : {}),
    runtime: rt,
    openRouter,
    today: { input: 0, output: 0, tokens: 0, turns: 0 },
    week: { input: inp, output: out, tokens: inp + out, turns: 1 },
    month: { input: inp, output: out, tokens: inp + out, turns: 1 },
  });
  const qwen = model("qwen3-coder:30b-a3b-q4_K_M", "ollama", 1_000_000, 200_000);
  const plain = model("my-local-model", "lmstudio", 500_000, 100_000);

  const orSum = summarizeLocalLlmSavings(scan([qwen, plain]), {
    baseline: "openrouter",
    openRouterPrices: prices,
  });
  assert(orSum.baseline === "openrouter", "the OpenRouter baseline stays the selected baseline");
  const orRow = orSum.cloudComparisonWeek.find((c) => c.id === "openrouter");
  assert(
    orRow && Math.abs(orRow.savedUsd - (1 * 0.07 + 0.2 * 0.28)) < 1e-9 && orRow.models === 1,
    "the OpenRouter row only counts tokens from models with a matched route",
  );
  assert(
    orSum.openRouter.available && orSum.openRouter.catalogAvailable &&
      orSum.openRouter.pricedModels === 1 && orSum.openRouter.localModels === 2 &&
      Math.abs(orSum.openRouter.weekUsd - orRow.savedUsd) < 1e-9,
    "the OpenRouter block reports matched models and the same week figure",
  );
  const byName = (n) => orSum.models.find((m) => m.model === n);
  assert(
    byName("qwen3-coder:30b-a3b-q4_K_M")?.benchmark.id === "openrouter" && byName("my-local-model")?.benchmark.id !== "openrouter",
    "unmatched models keep a cloud benchmark under the OpenRouter baseline",
  );

  const noOr = summarizeLocalLlmSavings(scan([plain]), { openRouterPrices: prices });
  assert(
    !noOr.openRouter.available && noOr.openRouter.catalogAvailable && noOr.openRouter.pricedModels === 0 &&
      !noOr.cloudComparisonWeek.some((c) => c.id === "openrouter") && noOr.week.savedUsd > 0,
    "no OpenRouter row is added when nothing matched a route, while catalogAvailable stays true",
  );

  const mergedMachines = summarizeLocalLlmSavings(
    [
      { models: [model("qwen3-coder", "ollama", 100_000, 50_000, null)], partial: false, partialReasons: [] },
      { models: [model("qwen3-coder", "ollama", 100_000, 50_000, { id: "qwen/qwen3-coder", inPerM: 0.3, outPerM: 1.0 })], partial: false, partialReasons: [] },
    ],
    { baseline: "openrouter" },
  );
  assert(
    mergedMachines.openRouter.available && mergedMachines.models[0]?.openRouter?.id === "qwen/qwen3-coder",
    "multi-machine merge preserves a valid OpenRouter match from a later scan",
  );

  const bad = summarizeLocalLlmSavings(
    scan([model("qwen3-coder", "ollama", 1_000_000, 0, { id: "qwen/qwen3-coder", inPerM: 0, outPerM: "x" })]),
    { baseline: "openrouter" },
  );
  assert(!bad.openRouter.available && Number.isFinite(bad.week.savedUsd),
    "an OpenRouter match with unusable rates falls back to a cloud benchmark");

  const csvRedacted = buildCsvReport({ liveItems: [], localLlmSavings: orSum, redact: true });
  assert(
    csvRedacted.includes("local_llm_vs_openrouter_7d") && !csvRedacted.includes("qwen/qwen3-coder"),
    "the redacted CSV export carries the OpenRouter row without leaking the route id",
  );
  const jsonRedacted = JSON.parse(buildJsonReport({ liveItems: [], localLlmSavings: orSum, redact: true }));
  assert(
    jsonRedacted.localLlmSavings.models.every((m) => m.openRouterRoute !== "qwen/qwen3-coder-30b-a3b-instruct") &&
      jsonRedacted.localLlmSavings.models.some((m) => m.openRouterRoute === "route-1" && m.comparedAgainst === "OpenRouter"),
    "the redacted JSON export anonymizes OpenRouter route ids and comparedAgainst labels",
  );
  const jsonFull = JSON.parse(buildJsonReport({ liveItems: [], localLlmSavings: orSum, redact: false }));
  assert(
    Math.abs(jsonFull.localLlmSavings.openRouter.weekUsd - orSum.openRouter.weekUsd) < 1e-9 &&
      jsonFull.localLlmSavings.models.some((m) => m.openRouterRoute === "qwen/qwen3-coder-30b-a3b-instruct"),
    "the unredacted JSON export carries the OpenRouter block and the per-model route",
  );

  assert(
    LOCAL_LLM_SCRIPT.includes('"rawModel"'),
    "LOCAL_LLM_SCRIPT preserves rawModel so JS matching sees the full local model name",
  );
};

SUITES.audit4 = (assert) => {
  // Timeout code 124 maps to a timeout message recognized by describeProviderError.
  const tErr = helperExitError({ code: 124, stderr: "timed out" }, "Claude");
  assert(/timed out/i.test(tErr.message) && describeProviderError(tErr.message) === "Provider did not respond in time.",
    "audit4: helperExitError(124) surfaces timeout diagnostic");

  // Case-insensitive machine redaction.
  setShowEmails(false);
  setKnownMachines(["DevBox"]);
  assert(redactText("ssh devbox failed on DEVBOX") === "ssh Remote 1 failed on Remote 1",
    "audit4: machine redaction is case-insensitive");

  // Export redacts local Ollama/LM Studio model bucket names and tolerates null numeric fields.
  const rep = JSON.parse(buildJsonReport({
    liveItems: [{
      provider: { id: "ollama", name: "Ollama" },
      entry: { isDefault: true, machine: null },
      snap: {
        lowestRemaining: 0.8,
        summary: "1 run",
        groups: [{ name: "Local Ollama Models", buckets: [{ id: "loaded-0", name: "private-org/secret-model:7b", window: "4 GB", remainingFraction: 0.8 }] }],
      },
    }],
    localLlmSavings: { baseline: "auto", today: {}, week: { tokens: 10 }, month: {}, models: [{ model: "m", runtime: "ollama", today: {}, week: {}, month: {} }] },
    redact: true,
  }));
  assert(!JSON.stringify(rep).includes("secret-model") && rep.providers[0].buckets[0].name === "model-1",
    "audit4: redacted JSON report anonymizes local server model names and tolerates missing numeric fields");

  // Log parser hardening: scan_lines short-circuits on scan_over(), scan_incomplete separates eviction,
  // localLlmSavings folds state.old on incomplete scans, and model paths are cleaned.
  assert(SCAN_PY.includes("scan_incomplete = [False]") && SCAN_PY.includes("if scan_over():\n        if ent is not None"),
    "audit4: SCAN_PY separates incomplete scans from skipped lines and short-circuits scan_lines on scan_over()");
  assert(LOCAL_LLM_SCRIPT.includes("if scan_incomplete[0]:") && LOCAL_LLM_SCRIPT.includes("state.old.items()"),
    "audit4: LOCAL_LLM_SCRIPT merges state.old entries on incomplete/paged scans");
  assert(LOCAL_TOKENS_SCRIPT.includes("def clean_model_name(") && AGENT_SPEND_SCRIPT.includes("clean_model_name("),
    "audit4: localTokens and agentSpend strip paths from model names");
  assert(SAFE_HTTP_PY.includes("O_NOFOLLOW"), "audit4: read_small_file refuses final symlinks");

  // Provider configDir isolation: ambient env keys skipped when *_CONFIG_DIR is set without explicit ref.
  const isolatedProviders = [
    ["opencode", "OPENCODE_CONFIG_DIR", "OPENCODE_API_KEY"],
    ["cursor", "CURSOR_CONFIG_DIR", "CURSOR_ACCESS_TOKEN"],
    ["copilot", "COPILOT_CONFIG_DIR", "GITHUB_TOKEN"],
    ["deepseek", "DEEPSEEK_CONFIG_DIR", "DEEPSEEK_API_KEY"],
    ["kimi", "KIMI_CONFIG_DIR", "KIMI_API_KEY"],
    ["minimax", "MINIMAX_CONFIG_DIR", "MINIMAX_API_KEY"],
    ["openai-api", "OPENAI_API_CONFIG_DIR", "OPENAI_ADMIN_KEY"],
    ["openrouter", "OPENROUTER_CONFIG_DIR", "OPENROUTER_API_KEY"],
    ["vercel-gateway", "VERCEL_GATEWAY_CONFIG_DIR", "AI_GATEWAY_API_KEY"],
    ["zai", "ZAI_CONFIG_DIR", "ZAI_API_KEY"],
  ];
  for (const [id, dirKey, tokKey] of isolatedProviders) {
    const p = PROVIDERS.find((x) => x.id === id);
    let capturedDirOnly = null;
    let capturedWithRef = null;
    p.fetch({
      exec: (cmd, args) => {
        if (cmd === "python3") capturedDirOnly = args;
        return new Promise(() => {});
      },
      machine: null,
      profile: { id: "work", configDir: "~/.custom-dir" },
    });
    p.fetch({
      exec: (cmd, args) => {
        if (cmd === "python3") capturedWithRef = args;
        return new Promise(() => {});
      },
      machine: null,
      profile: { id: "work", configDir: "~/.custom-dir", env: { [tokKey]: { fromEnv: "WORK_KEY" } } },
    });
    const script = capturedDirOnly?.find((a) => typeof a === "string" && a.includes("ALLOWED_HOSTS")) || "";
    assert(
      script.includes("explicit_token") &&
      capturedDirOnly?.[capturedDirOnly.length - 1] === "0" &&
      capturedWithRef?.[capturedWithRef.length - 1] === "1",
      `audit4: ${id} isolates ${dirKey} from ambient env vars unless explicit token ref is set`,
    );
    if (id === "opencode") {
      assert(script.includes("if not custom_dir:\n    auth_candidates.append("),
        "audit4: opencode does not read ~/.config/opencode/auth.json when OPENCODE_CONFIG_DIR is set");
    }
  }
};

SUITES.audit5 = (assert) => {
  // M2: a Z.ai window without a usable counter is skipped, never read as 100%.
  let threw = false;
  try { normalizeZai({ limits: [{ type: "TOKENS_LIMIT" }] }, null); } catch { threw = true; }
  assert(threw, "audit5: a Z.ai window with no counter is not reported as available");
  const z = normalizeZai({ limits: [{ type: "TOKENS_LIMIT" }, { type: "TIME_LIMIT", percentage: 40 }] }, null);
  assert(z.groups[0].buckets.length === 1 && Math.abs(z.lowestRemaining - 0.6) < 1e-9, "audit5: only windows with counters count");
  const z2 = normalizeZai({ limits: [{ type: "TOKENS_LIMIT", usage: 100, currentValue: 25 }] }, null);
  assert(Math.abs(z2.lowestRemaining - 0.75) < 1e-9, "audit5: used/limit counters give the remaining fraction");
  threw = false;
  try { normalizeZai({ limits: [{ type: "TOKENS_LIMIT", percentage: NaN, usage: 0, remaining: 5 }] }, null); } catch { threw = true; }
  assert(threw, "audit5: NaN percentage and zero limit are rejected");

  // L2: rerunning setup raises an undersized row that already holds the bar.
  const findId = (n, id) => { if (!n || typeof n !== "object") return null; if (n.id === id) return n; for (const c of n.children || []) { const h = findId(c, id); if (h) return h; } return null; };
  const small = JSON.stringify({ id: "root", type: "column", children: [
    { id: "work-body", type: "row", children: [{ id: "sheet", type: "row", children: [{ id: "main", type: "block" }, { id: "ai-usage-panel", type: "block" }] }] },
    { id: "status", type: "row", size: { px: 8 }, children: [{ id: "status-main", type: "block" }, { id: "ai-usage-bar", type: "block", size: { px: 328 } }] },
  ] });
  const fixed = L.planUsageLayout(small, null, "main");
  assert(fixed.ok && fixed.changed && findId(JSON.parse(fixed.text), "status").size.px === 28, "audit5: an 8px bar row is raised to 28px on rerun");
  assert(L.planUsageLayout(fixed.text, null, "main").changed === false, "audit5: the repair is idempotent");
  const tall = small.replace('"px":8', '"px":40');
  assert(L.planUsageLayout(tall, null, "main").changed === false, "audit5: a taller custom bar row is kept");

  // M4: per-machine telemetry keys never hold the literal host.
  const k = machineStorageKey("devbox.tail1.ts.net");
  assert(machineStorageKey(null) === "local" && /^host-[0-9a-f]{16}$/.test(k) && !k.includes("devbox") && k === machineStorageKey("devbox.tail1.ts.net"),
    "audit5: machine storage keys are opaque and stable");
  // Panel corners: an old block-style panel becomes a column, and pane-gap
  // looks for Herdr's `panel` are mirrored onto ours (look fields only).
  const gaps = { kind: "choice", label: "Pane gaps", default: "off", choices: [{ value: "off", label: "Off" }, { value: "4", label: "4" }],
    set: { "4": { sheet: { gap: 4 }, panel: { background: "background", corners: { radii: [11, 11, 11, 11], outside: "chrome" }, padding: 0, hidden: false } } } };
  const oldPanel = JSON.stringify({ id: "root", type: "column", options: { pane_gaps: gaps }, children: [
    { id: "work-body", type: "row", children: [{ id: "sheet", type: "row", children: [{ id: "main", type: "block" },
      { id: "panel", type: "column", hidden: true, children: [] },
      { id: "ai-usage-panel", type: "block", hidden: true, size: { px: 444 }, min: 300, max: 640, content: { mod: "ai-usage-monitor", props: { mode: "panel" } } }] }] },
    { id: "status", type: "row", size: { px: 28 }, children: [{ id: "status-main", type: "block" }, { id: "ai-usage-bar", type: "block" }] },
  ] });
  const mig = L.planUsageLayout(oldPanel, null, "main");
  const md = JSON.parse(mig.text);
  const mp = findId(md, "ai-usage-panel");
  assert(mig.changed && mp.type === "column" && !mp.content && mp.hidden === true && mp.size.px === 444 && mp.children[0].id === L.PANEL_BODY_ID && mp.children[0].content.props.mode === "panel",
    "audit5: a block panel migrates to a column and keeps its state");
  const look = md.options.pane_gaps.set["4"]["ai-usage-panel"];
  assert(look && look.corners.radii[0] === 11 && look.padding === 0 && !("hidden" in look) && !md.options.pane_gaps.set.off,
    "audit5: pane-gap looks are mirrored onto the usage panel, without visibility");
  assert(L.planUsageLayout(mig.text, null, "main").changed === false, "audit5: panel migration and styling are idempotent");
  const fresh = JSON.parse(L.planUsageLayout(null, MAIN, "main").text);
  assert(findId(fresh, "ai-usage-panel").type === "column" && findId(fresh, L.PANEL_BODY_ID).content.mod === "ai-usage-monitor", "audit5: new panels are columns");

  setShowEmails(false);
  assert(redactText("C:\\Users\\someone\\proj failed") === "~\\proj failed", "audit5: Windows home paths are masked");

  // keys.json: only the other platform's duplicate of this mod's shortcut goes.
  const shipped = () => ({
    global: { "cmd-shift-u": "mod.open:ai-usage-monitor", "ctrl-shift-u": "mod.open:ai-usage-monitor", "cmd-t": "tab.new" },
    "layout:main-usage": {
      "cmd-shift-u": { command: "layout.toggle", args: { id: "ai-usage-panel" } },
      "ctrl-shift-u": { command: "layout.toggle", args: { id: "ai-usage-panel" } },
    },
  });
  const mac = shipped();
  assert(L.pruneForeignShortcuts(mac, "macos") === 2 && !("ctrl-shift-u" in mac.global) && !("ctrl-shift-u" in mac["layout:main-usage"])
    && mac.global["cmd-shift-u"] && mac.global["cmd-t"] === "tab.new", "keys: macOS drops this mod's ctrl-shift-u and keeps cmd-shift-u");
  const lin = shipped();
  assert(L.pruneForeignShortcuts(lin, "linux") === 2 && !("cmd-shift-u" in lin.global) && lin.global["ctrl-shift-u"], "keys: Linux drops this mod's cmd-shift-u");
  const mine = shipped();
  mine.global["ctrl-shift-u"] = "terminal";
  delete mine["layout:main-usage"]["cmd-shift-u"];
  assert(L.pruneForeignShortcuts(mine, "macos") === 0 && mine.global["ctrl-shift-u"] === "terminal" && mine["layout:main-usage"]["ctrl-shift-u"],
    "keys: a key bound to something else, or the mod's only binding, stays");
  // Proxy opt-out: only "off" or "system", never a URL.
  assert(cleanProfileEnv({ AI_USAGE_PROXY: "off" }).env?.AI_USAGE_PROXY === "off" && cleanProfileEnv({ AI_USAGE_PROXY: "System" }).env?.AI_USAGE_PROXY === "System"
    && cleanProfileEnv({ AI_USAGE_PROXY: "http://proxy:8080" }).refused[0] === "AI_USAGE_PROXY", "proxy: AI_USAGE_PROXY takes off/system only");
  assert(SAFE_HTTP_PY.includes('== "off"') && SAFE_HTTP_PY.includes('("http", "https")'), "proxy: credentialed requests honor the opt-out and refuse non-http(s) proxies");
  // 429: one manual try per step backoff, a minute in; Retry-After holds.
  const steps = [5, 10, 20, 30];
  const t0 = 1_000_000;
  const b1 = nextBackoff(null, { now: t0, steps });
  assert(b1.untilMs === t0 + 5 * 60_000 && b1.attempts === 1 && !manualRetryAllowed(b1, t0 + 1000), "backoff: no manual try in the first minute");
  assert(manualRetryAllowed(b1, t0 + MANUAL_RETRY_AFTER_MS), "backoff: one manual try a minute into a step backoff");
  const b2 = nextBackoff({ ...b1, probed: true }, { probe: true, now: t0 + 90_000, steps });
  assert(b2.untilMs === b1.untilMs && b2.attempts === 1 && !manualRetryAllowed(b2, t0 + 120_000), "backoff: a failed manual try keeps the wait and spends the try");
  const b3 = nextBackoff(b1, { now: b1.untilMs + 1, steps });
  assert(b3.attempts === 2 && b3.untilMs === b1.untilMs + 1 + 10 * 60_000, "backoff: an automatic retry still steps up");
  const s1 = nextBackoff(b1, { retryAfterSec: 900, probe: true, now: t0, steps });
  assert(s1.serverRetry && s1.untilMs === t0 + 900_000 && !manualRetryAllowed(s1, t0 + 600_000), "backoff: a server Retry-After is honored");
  const s2 = nextBackoff(null, { retryAfterSec: 5, now: t0, steps });
  assert(s2.serverRetry && s2.untilMs === t0 + 5_000, "backoff: a short Retry-After is honored as given");
  assert(manualRetryAllowed(null, t0) && manualRetryAllowed({ untilMs: t0 - 1 }, t0) && !manualRetryAllowed({ untilMs: t0 + 5 }, t0), "backoff: expired or legacy entries");
  assert(L.pruneForeignShortcuts(null, "macos") === 0 && L.pruneForeignShortcuts({ global: [] }, "macos") === 0, "keys: odd files are left alone");
};

export default class UnitTests extends View {
  init() {
    const out = [];
    let failed = false;
    for (const [name, run] of Object.entries(SUITES)) {
      const assert = (c, m) => {
        if (!c) throw new Error(`FAIL [${name}] ${m}`);
        out.push(`ok   [${name}] ${m}`);
      };
      try {
        if (CANARY && name === "layout") assert(false, "CANARY (expected failure)");
        run(assert);
      } catch (e) {
        failed = true;
        out.push(String(e?.message || e));
      }
    }
    out.push(failed ? "FAILED" : "ALL PASSED");
    writeTextFile(RESULT_PATH, out.join("\n") + "\n", null);
  }
  render() {
    return div().child("unit tests");
  }
}
