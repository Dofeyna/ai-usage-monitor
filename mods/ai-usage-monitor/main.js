import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, HoverCard, Input, InputState } from "gpui-base";
import {
  exec,
  home,
  appHome,
  readTextFile,
  writeTextFile,
  pickFolder,
  spaces,
  machines,
  panes,
  focused,
  layout,
  playSound,
  theme,
  props,
  run,
  openOverlay,
  closeOverlay,
  shared,
  setShared,
  nextCommand,
  checking,
  window,
} from "herdr";
import { PROVIDERS, getProvider } from "./providers/index.js";
import { fetchMachineHealth } from "./providers/machineHealth.js";
import { fetchLocalTokens } from "./providers/localTokens.js";
import {
  ACCOUNTS_FILENAME,
  accountCacheKey,
  loadAccountsConfig,
  saveAccountsConfig,
  resolveProviderEntries,
  formatEntryTitle,
  buildLaunchArgv,
} from "./providers/accounts.js";
import {
  clampFraction,
  formatPercent,
  formatDuration,
  formatResetClock,
  formatRelativeAge,
  formatAccountSummary,
  formatAccountTag,
  formatCreditsTag,
  formatTokensCompact,
  estimateBurnEta,
  buildSparkline,
  computeDailyBurn,
  computeWindowPace,
  findSwitchSuggestion,
  healthColor,
  windowLabel,
} from "./format.js";

const SHARED_SNAPSHOTS_KEY = "ai-usage-monitor.snapshots.v4";
const SHARED_PREFS_KEY = "ai-usage-monitor.prefs.v4";
const SHARED_ERRORS_KEY = "ai-usage-monitor.errors.v4";
const SHARED_HISTORY_KEY = "ai-usage-monitor.history.v2";
const LOCAL_HISTORY_KEY = "ai-usage-monitor.history.24h.v1";
const SHARED_HEALTH_KEY = "ai-usage-monitor.health.v1";
const SHARED_TOKENS_KEY = "ai-usage-monitor.tokens.v1";
const SHARED_ALERTS_KEY = "ai-usage-monitor.alerts.v2";
const SHARED_ACCOUNTS_KEY = "ai-usage-monitor.accounts.v1";
const CLOCK_TICK_MS = 60 * 1000;
const ALERT_THRESHOLDS = [0, 0.1, 0.2, 0.3];
const REFRESH_INTERVALS_MIN = [1, 5, 15, 0];
const BAR_DENSITIES = ["minimal", "compact", "detailed"];
const DEFAULT_ENABLED_PROVIDERS = PROVIDERS.filter((p) => !p.optional).map((p) => p.id);

function findLayoutNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

function matchProviderFromText(text) {
  if (!text) return null;
  const s = String(text).toLowerCase();
  if (/\b(claude|claude-code)\b/.test(s)) return "claude";
  if (/\bcodex\b/.test(s)) return "codex";
  if (/\bgrok\b/.test(s)) return "grok";
  if (/\b(agy|antigravity)\b/.test(s)) return "antigravity";
  if (/\bcopilot\b/.test(s)) return "copilot";
  if (/\bcursor\b/.test(s)) return "cursor";
  if (/\bollama\b/.test(s)) return "ollama";
  if (/\b(lms|lmstudio|lm-studio)\b/.test(s)) return "lmstudio";
  return null;
}

function readSharedObject(key, fallback = {}) {
  try {
    const val = shared(key);
    return val && typeof val === "object" && !Array.isArray(val) ? val : fallback;
  } catch {
    return fallback;
  }
}

function readLocalHistory() {
  try {
    const raw = localStorage.getItem(LOCAL_HISTORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalHistory(map) {
  try {
    localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(map));
  } catch {
    // Storage unavailable (e.g. during check mode).
  }
}

function summarizeMulti(snaps) {
  let minFrac = 1;
  let maxFrac = 0;
  let soonestReset = null;
  for (const s of snaps) {
    const f = clampFraction(s.lowestRemaining);
    if (f < minFrac) minFrac = f;
    if (f > maxFrac) maxFrac = f;
    if (s.nextResetMs && (soonestReset === null || s.nextResetMs < soonestReset)) {
      soonestReset = s.nextResetMs;
    }
  }
  const minPct = Math.round(minFrac * 100);
  const maxPct = Math.round(maxFrac * 100);
  let text;
  if (snaps.length <= 1) {
    text = snaps[0] ? snaps[0].summary : "—";
  } else if (maxPct - minPct >= 10) {
    text = `${minPct}–${maxPct}%`;
  } else {
    text = `${maxPct}%×${snaps.length}`;
  }
  return { minFrac, maxFrac, soonestReset, text };
}

function buildCheckFixtures(now) {
  const hr = 3600 * 1000;
  const claudeWorkKey = accountCacheKey(null, "claude", "work");
  const claudeDefKey = accountCacheKey(null, "claude", "default");
  return {
    accounts: [
      {
        id: "work",
        provider: "claude",
        machine: null,
        label: "Work",
        configDir: "~/.claude-work",
        env: null,
        enabled: true,
      },
    ],
    history: {
      [claudeDefKey]: [
        { at: now - 12 * hr, rem: 1.0, resetMs: now + 2 * hr },
        { at: now - 6 * hr, rem: 0.99, resetMs: now + 2 * hr },
        { at: now - 2 * hr, rem: 0.98, resetMs: now + 2 * hr },
        { at: now, rem: 0.97, resetMs: now + 2 * hr },
      ],
      [claudeWorkKey]: [
        { at: now - 8 * hr, rem: 0.95, resetMs: now + 45 * 60 * 1000 },
        { at: now - 5 * hr, rem: 0.72, resetMs: now + 45 * 60 * 1000 },
        { at: now - 3 * hr, rem: 0.48, resetMs: now + 45 * 60 * 1000 },
        { at: now - 1 * hr, rem: 0.26, resetMs: now + 45 * 60 * 1000 },
        { at: now, rem: 0.14, resetMs: now + 45 * 60 * 1000 },
      ],
    },
    snapshots: {
      [accountCacheKey(null, "antigravity", "default")]: {
        providerId: "antigravity",
        profileId: "default",
        machine: null,
        account: null,
        fetchedAt: now,
        lowestRemaining: 0.95,
        nextResetMs: now + 4 * hr,
        summary: "95%",
        note: "Sample quota description for static render check.",
        credits: { label: "AI CREDITS", display: "0", sub: "Overage pool", remaining: 0 },
        groups: [
          {
            id: "gemini-models",
            name: "Gemini Models",
            description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon",
            lowestRemaining: 0.95,
            buckets: [
              { id: "gemini-5h", name: "5-Hour Window", window: "5h", remainingFraction: 0.95, resetMs: now + 4 * hr },
              { id: "gemini-weekly", name: "Weekly Window", window: "weekly", remainingFraction: 0.98, resetMs: now + 6 * 24 * hr },
            ],
          },
        ],
      },
      [claudeDefKey]: {
        providerId: "claude",
        profileId: "default",
        machine: null,
        account: { email: "personal@example.com", plan: "Max 5x" },
        fetchedAt: now,
        lowestRemaining: 0.97,
        nextResetMs: now + 2 * hr,
        summary: "97%",
        credits: { label: "PLAN & EXTRA", display: "Max 5x", sub: "Extra usage off" },
        groups: [
          {
            id: "claude-subscription",
            name: "Claude Subscription",
            lowestRemaining: 0.97,
            buckets: [
              { id: "five-hour", name: "5-Hour Session Window", window: "5h", remainingFraction: 0.97, resetMs: now + 2 * hr },
              { id: "seven-day", name: "7-Day Weekly Window", window: "weekly", remainingFraction: 1.0, resetMs: now + 6 * 24 * hr },
            ],
          },
        ],
      },
      [claudeWorkKey]: {
        providerId: "claude",
        profileId: "work",
        profileLabel: "Work",
        machine: null,
        account: { email: "work@example.com", plan: "Pro" },
        fetchedAt: now,
        lowestRemaining: 0.14,
        nextResetMs: now + 45 * 60 * 1000,
        summary: "14%",
        credits: { label: "PLAN & EXTRA", display: "Pro", sub: "Extra usage off" },
        groups: [
          {
            id: "claude-subscription",
            name: "Claude Subscription",
            lowestRemaining: 0.14,
            buckets: [
              { id: "five-hour", name: "5-Hour Session Window", window: "5h", remainingFraction: 0.14, resetMs: now + 45 * 60 * 1000 },
              { id: "seven-day", name: "7-Day Weekly Window", window: "weekly", remainingFraction: 0.78, resetMs: now + 5 * 24 * hr },
            ],
          },
        ],
      },
      [accountCacheKey(null, "grok", "default")]: {
        providerId: "grok",
        profileId: "default",
        machine: null,
        account: { email: "user@example.com", plan: "Free" },
        fetchedAt: now,
        lowestRemaining: 0.975,
        nextResetMs: now + 10 * 24 * hr,
        summary: "98%",
        credits: { label: "PLAN & PAYG", display: "Free", sub: "Pay-as-you-go off" },
        groups: [
          {
            id: "grok-plan",
            name: "Free Plan",
            lowestRemaining: 0.975,
            buckets: [
              { id: "grok-primary", name: "Plan Usage Limit", window: "plan", remainingFraction: 0.975, resetMs: now + 10 * 24 * hr },
            ],
          },
        ],
      },
      [accountCacheKey(null, "codex", "default")]: {
        providerId: "codex",
        profileId: "default",
        machine: null,
        account: { email: "user@example.com", plan: "Plus" },
        fetchedAt: now,
        lowestRemaining: 0.99,
        nextResetMs: now + 4 * hr,
        summary: "99%",
        credits: { label: "RESET CREDITS", display: "2", sub: "Plus · Free full resets" },
        groups: [
          {
            id: "codex",
            name: "Codex",
            lowestRemaining: 0.99,
            buckets: [
              { id: "codex-primary", name: "5-Hour Window", window: "5h", remainingFraction: 0.99, resetMs: now + 4 * hr },
              { id: "codex-secondary", name: "Weekly Window", window: "weekly", remainingFraction: 0.99, resetMs: now + 6 * 24 * hr },
            ],
          },
        ],
      },
    },
    health: {
      local: {
        machine: null,
        fetchedAt: now,
        cpu: { load1: 1.1, cpus: 12, pct: 9 },
        mem: { usedGb: 12.4, totalGb: 32, pct: 39 },
        tailscale: { connected: true, ip: "100.64.0.1" },
      },
    },
    tokens: {
      local: {
        machine: null,
        fetchedAt: now,
        today: { tokens: 12400000, cacheHitPct: 96, costUsd: 18.4, turns: 142 },
        week: { tokens: 48200000, cacheHitPct: 95, costUsd: 74.2, turns: 510 },
        byProvider: {
          claude: {
            today: { tokens: 9800000, cacheHitPct: 97, costUsd: 16.5, turns: 102 },
            week: { tokens: 38000000, cacheHitPct: 96, costUsd: 66.1, turns: 390 },
          },
          codex: {
            today: { tokens: 2600000, cacheHitPct: 92, costUsd: 1.9, turns: 40 },
            week: { tokens: 10200000, cacheHitPct: 91, costUsd: 8.1, turns: 120 },
          },
        },
        topProjects: [
          { name: "app", costUsd: 42.3, tokens: 25000000 },
          { name: "dotfiles", costUsd: 19.8, tokens: 14000000 },
        ],
      },
    },
  };
}

export default class AIUsageMonitor extends View {
  isBarMode() {
    return this.isBar || props()?.mode === "bar";
  }

  isPanelMode() {
    return props()?.mode === "panel";
  }

  init(initialProps, cx) {
    this.handle = cx.focus_handle();
    const p = props() || initialProps || {};
    this.isBar = p?.mode === "bar";
    const prefs = this.readPrefs();
    this.selectedId = p?.provider || prefs.selectedId || "all";
    this.localMachineOverride = p?.machine ?? null;
    this.showInfo = false;
    this.showSettings = false;
    this.showProviderPicker = false;
    this.draftProvider = "claude";
    this.draftMachine = "local";
    this.profileStatusMsg = null;
    this.profileErrorMsg = null;
    this.savingProfile = false;
    this.profileLabelInput = InputState.new({ placeholder: "Label (e.g. Work, Personal)" });
    this.profileDirInput = InputState.new({ placeholder: "Config dir (e.g. ~/.claude-work)" });
    this.loading = {};
    this.loadingHealth = {};
    this.loadingTokens = {};
    this.lastPollAt = {};
    this.lastHealthPollAt = {};
    this.lastTokensPollAt = {};
    this.copiedUntil = 0;
    this.lastScopeKey = this.scopeKey();
    this.lastBarHidden = null;
    this.lastBarWidth = null;
    this.now = Date.now();
    this.checkFixtures = null;

    if (checking()) {
      this.checkFixtures = buildCheckFixtures(this.now);
      return;
    }

    // Hydrate shared history from persisted 24h localStorage on first startup.
    const existingSharedHist = readSharedObject(SHARED_HISTORY_KEY, {});
    if (Object.keys(existingSharedHist).length === 0) {
      const persisted = readLocalHistory();
      if (Object.keys(persisted).length > 0) {
        setShared(SHARED_HISTORY_KEY, persisted);
      }
    }

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus" && !this.isBarMode()) {
          this.handle.focus();
        } else if (cmd === "refresh") {
          this.refreshAccountsConfig(cx, true);
          this.refreshAll(cx, true);
        }
        cx.notify();
      }
    });

    cx.timer.every(CLOCK_TICK_MS, (cx) => {
      if (window()?.visible === false) return;
      this.now = Date.now();
      this.lastScopeKey = this.scopeKey();
      this.refreshAccountsConfig(cx, false);
      const currentPrefs = this.readPrefs();
      if (currentPrefs.refreshIntervalMin > 0) {
        this.refreshAll(cx, false);
        return;
      }
      this.syncBarLayout();
      cx.notify();
    });

    cx.timer.every(1000, (cx) => {
      if (window()?.visible === false) return;
      const currentKey = this.scopeKey();
      if (currentKey !== this.lastScopeKey) {
        this.lastScopeKey = currentKey;
        this.refreshAll(cx, false);
        this.syncBarLayout();
        cx.notify();
      } else if (this.isBarMode()) {
        this.syncBarLayout();
      }
    });

    this.refreshAccountsConfig(cx, true);
    this.refreshAll(cx, false);
    this.syncBarLayout();
  }

  // ---------------------------------------------------------------------------
  // Shared State, Alert Preferences & Multi-Account Config
  // ---------------------------------------------------------------------------

  readPrefs() {
    const raw = readSharedObject(SHARED_PREFS_KEY, {});
    const threshold =
      typeof raw.alertThreshold === "number" && ALERT_THRESHOLDS.includes(raw.alertThreshold)
        ? raw.alertThreshold
        : 0.2;
    const refreshIntervalMin =
      typeof raw.refreshIntervalMin === "number" &&
      REFRESH_INTERVALS_MIN.includes(raw.refreshIntervalMin)
        ? raw.refreshIntervalMin
        : raw.autoRefresh === false
          ? 0
          : 5;
    const barDensity = BAR_DENSITIES.includes(raw.barDensity) ? raw.barDensity : "compact";
    const validIds = new Set(PROVIDERS.map((p) => p.id));
    const enabledProviders = Array.isArray(raw.enabledProviders)
      ? raw.enabledProviders.filter((id) => validIds.has(id))
      : DEFAULT_ENABLED_PROVIDERS;
    return {
      selectedId: raw.selectedId || "all",
      machineMode: raw.machineMode || "auto",
      autoRefresh: refreshIntervalMin > 0,
      refreshIntervalMin,
      barDensity,
      alertThreshold: threshold,
      alertSound: raw.alertSound !== false,
      enabledProviders,
    };
  }

  pollIntervalMs() {
    const mins = this.readPrefs().refreshIntervalMin;
    return (mins > 0 ? mins : 5) * 60 * 1000;
  }

  visibleProviders() {
    const enabled = new Set(this.readPrefs().enabledProviders);
    // Any provider with an explicit enabled custom profile is always visible.
    for (const acc of this.readCustomAccounts()) {
      if (acc.enabled !== false) enabled.add(acc.provider);
    }
    return PROVIDERS.filter((p) => enabled.has(p.id));
  }

  toggleProviderVisibility(id, cx) {
    const prefs = this.readPrefs();
    const set = new Set(prefs.enabledProviders);
    const turningOn = !set.has(id);
    if (turningOn) {
      set.add(id);
    } else {
      set.delete(id);
    }
    const nextList = PROVIDERS.map((p) => p.id).filter((pid) => set.has(pid));
    const patch = { enabledProviders: nextList };
    if (!turningOn && this.selectedId === id) {
      this.selectedId = "all";
      patch.selectedId = "all";
    }
    this.updatePrefs(patch);
    if (turningOn) {
      this.refreshProvider(id, cx, false);
    }
    this.syncBarLayout();
    cx.notify();
  }

  updatePrefs(patch) {
    const next = { ...this.readPrefs(), ...patch };
    setShared(SHARED_PREFS_KEY, next);
  }

  readCustomAccountsState() {
    if (this.checkFixtures) {
      return {
        accounts: this.checkFixtures.accounts,
        allAccounts: this.checkFixtures.accounts,
        error: null,
      };
    }
    const raw = readSharedObject(SHARED_ACCOUNTS_KEY, {});
    const accounts = Array.isArray(raw.accounts) ? raw.accounts : [];
    const allAccounts = Array.isArray(raw.allAccounts) ? raw.allAccounts : accounts;
    return { accounts, allAccounts, error: raw.error || null };
  }

  readCustomAccounts() {
    return this.readCustomAccountsState().accounts;
  }

  refreshAccountsConfig(cx, triggerSync = false) {
    cx.spawn(async (cx) => {
      let dir = null;
      try {
        dir = appHome();
      } catch {
        dir = null;
      }
      const next = await loadAccountsConfig(readTextFile, dir);
      const prev = this.readCustomAccountsState();
      const changed =
        JSON.stringify(prev.allAccounts) !== JSON.stringify(next.allAccounts) ||
        prev.error !== next.error;
      if (changed) {
        setShared(SHARED_ACCOUNTS_KEY, {
          accounts: next.accounts,
          allAccounts: next.allAccounts,
          error: next.error,
          loadedAt: Date.now(),
        });
        if (triggerSync || next.accounts.length > 0) {
          this.refreshAll(cx, false);
        }
        this.syncBarLayout();
        cx.notify();
      }
    });
  }

  persistAccountsMutation(cx, mutator, successMessage) {
    if (this.savingProfile) return;
    this.savingProfile = true;
    this.profileErrorMsg = null;
    this.profileStatusMsg = null;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const dir = appHome();
        const current = await loadAccountsConfig(readTextFile, dir);
        const updatedList = mutator([...(current.allAccounts || [])]);
        const saved = await saveAccountsConfig(readTextFile, writeTextFile, dir, updatedList);
        setShared(SHARED_ACCOUNTS_KEY, {
          accounts: saved.accounts,
          allAccounts: saved.allAccounts,
          error: null,
          loadedAt: Date.now(),
        });
        this.profileStatusMsg = successMessage;
        this.refreshAll(cx, false);
        this.syncBarLayout();
      } catch (err) {
        this.profileErrorMsg = err?.message || String(err);
      } finally {
        this.savingProfile = false;
        cx.notify();
      }
    });
  }

  addDraftProfile(cx) {
    const label = (this.profileLabelInput.value() || "").trim();
    const configDir = (this.profileDirInput.value() || "").trim();
    if (!label && !configDir) {
      this.profileErrorMsg = "Enter a label or pick a profile folder first.";
      cx.notify();
      return;
    }
    const provider = this.draftProvider;
    const machine = this.draftMachine === "local" ? null : this.draftMachine;
    const slug = (label || configDir.split("/").pop() || "profile")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const id = slug || `profile-${Date.now().toString(36).slice(-4)}`;

    this.profileLabelInput.set_value("");
    this.profileDirInput.set_value("");

    // Ensure the provider is enabled in the visible tab list when adding a profile for it.
    const enabled = new Set(this.readPrefs().enabledProviders);
    if (!enabled.has(provider)) {
      enabled.add(provider);
      this.updatePrefs({
        enabledProviders: PROVIDERS.map((p) => p.id).filter((pid) => enabled.has(pid)),
      });
    }

    this.persistAccountsMutation(
      cx,
      (list) => {
        const filtered = list.filter(
          (a) => !(a.provider === provider && a.machine === machine && a.id === id),
        );
        filtered.push({
          id,
          provider,
          machine,
          label: label || id,
          configDir: configDir || null,
          env: null,
          enabled: true,
        });
        return filtered;
      },
      `Saved ${provider} profile "${label || id}"`,
    );
  }

  pickProfileFolder(cx) {
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFolder({ prompt: "Select Profile Folder" });
        if (picked) {
          const h = home();
          const compact = h && picked.startsWith(`${h}/`) ? `~${picked.slice(h.length)}` : picked;
          this.profileDirInput.set_value(compact);
          if (!(this.profileLabelInput.value() || "").trim()) {
            const base = compact.replace(/\/+$/, "").split("/").pop() || "";
            const cleaned = base.replace(/^\.?(claude|codex|grok|antigravity|gemini)[-_]?/i, "");
            if (cleaned) {
              this.profileLabelInput.set_value(
                cleaned.charAt(0).toUpperCase() + cleaned.slice(1),
              );
            }
          }
          cx.notify();
        }
      } catch (err) {
        this.profileErrorMsg = err?.message || String(err);
        cx.notify();
      }
    });
  }

  toggleProfileEnabled(cx, index) {
    this.persistAccountsMutation(
      cx,
      (list) => {
        if (list[index]) {
          list[index] = { ...list[index], enabled: list[index].enabled === false };
        }
        return list;
      },
      "Updated profile",
    );
  }

  deleteProfileAt(cx, index) {
    this.persistAccountsMutation(
      cx,
      (list) => list.filter((_, i) => i !== index),
      "Removed profile",
    );
  }

  readSnapshots() {
    if (this.checkFixtures) return this.checkFixtures.snapshots;
    return readSharedObject(SHARED_SNAPSHOTS_KEY, {});
  }

  writeSnapshot(key, snapshot) {
    const prev = readSharedObject(SHARED_SNAPSHOTS_KEY, {});
    setShared(SHARED_SNAPSHOTS_KEY, { ...prev, [key]: snapshot });
  }

  deleteSnapshot(key) {
    const prev = readSharedObject(SHARED_SNAPSHOTS_KEY, {});
    if (!(key in prev)) return;
    const next = { ...prev };
    delete next[key];
    setShared(SHARED_SNAPSHOTS_KEY, next);
  }

  readHistory() {
    if (this.checkFixtures) return this.checkFixtures.history;
    return readSharedObject(SHARED_HISTORY_KEY, {});
  }

  recordHistory(key, snapshot) {
    if (!snapshot || typeof snapshot.lowestRemaining !== "number") return;
    const all = readSharedObject(SHARED_HISTORY_KEY, {});
    const list = Array.isArray(all[key]) ? [...all[key]] : [];
    const now = snapshot.fetchedAt || Date.now();
    const rem = clampFraction(snapshot.lowestRemaining);
    const last = list[list.length - 1];
    // Record on first reading, >=0.5% change, or >=15 min elapsed (keeps 24h timeline smooth).
    if (!last || Math.abs(last.rem - rem) >= 0.005 || now - last.at >= 15 * 60 * 1000) {
      list.push({ at: now, rem, resetMs: snapshot.nextResetMs || null });
      const trimmed = list.filter((pt) => now - pt.at <= 26 * 3600 * 1000).slice(-96);
      const nextMap = { ...all, [key]: trimmed };
      setShared(SHARED_HISTORY_KEY, nextMap);
      writeLocalHistory(nextMap);
    }
  }

  readHealthMap() {
    if (this.checkFixtures) return this.checkFixtures.health;
    return readSharedObject(SHARED_HEALTH_KEY, {});
  }

  writeHealth(machine, health) {
    const mKey = machine || "local";
    const prev = readSharedObject(SHARED_HEALTH_KEY, {});
    setShared(SHARED_HEALTH_KEY, { ...prev, [mKey]: health });
  }

  readTokensMap() {
    if (this.checkFixtures) return this.checkFixtures.tokens;
    return readSharedObject(SHARED_TOKENS_KEY, {});
  }

  writeTokens(machine, data) {
    const mKey = machine || "local";
    const prev = readSharedObject(SHARED_TOKENS_KEY, {});
    setShared(SHARED_TOKENS_KEY, { ...prev, [mKey]: data });
  }

  readErrors() {
    return readSharedObject(SHARED_ERRORS_KEY, {});
  }

  writeError(key, message) {
    const prev = readSharedObject(SHARED_ERRORS_KEY, {});
    if (prev[key] === message) return;
    const next = { ...prev };
    if (message) next[key] = message;
    else delete next[key];
    setShared(SHARED_ERRORS_KEY, next);
  }

  maybeAlertLowQuota(key, prevSnap, nextSnap) {
    const prefs = this.readPrefs();
    const threshold = prefs.alertThreshold;
    if (!threshold || threshold <= 0 || !prefs.alertSound) return;
    if (!prevSnap || !nextSnap) return;
    const prevRem = clampFraction(prevSnap.lowestRemaining);
    const nextRem = clampFraction(nextSnap.lowestRemaining);

    let sound = null;
    let tag = null;
    if (prevRem > threshold && nextRem <= threshold) {
      sound = "blocked";
      tag = "low";
    } else if (prevRem <= threshold && nextRem >= 0.9) {
      sound = "done";
      tag = "reset";
    }
    if (!sound) return;

    const alertId = `${key}::${tag}::${threshold}::${nextSnap.nextResetMs || "none"}`;
    const alerted = readSharedObject(SHARED_ALERTS_KEY, {});
    if (alerted[alertId]) return;
    const now = Date.now();
    const pruned = {};
    for (const [k, ts] of Object.entries(alerted)) {
      if (typeof ts === "number" && now - ts < 7 * 86400 * 1000) pruned[k] = ts;
    }
    pruned[alertId] = now;
    setShared(SHARED_ALERTS_KEY, pruned);
    try {
      playSound(sound);
    } catch {
      // Ignore if sound playback is unavailable.
    }
  }

  // ---------------------------------------------------------------------------
  // Machine & Account Scope Resolution
  // ---------------------------------------------------------------------------

  availableMachines() {
    const names = [];
    for (const m of machines()) {
      if (m.name && !names.includes(m.name)) names.push(m.name);
    }
    for (const s of spaces()) {
      if (s.machine && !names.includes(s.machine)) names.push(s.machine);
    }
    for (const a of this.readCustomAccounts()) {
      if (a.machine && a.machine !== "*" && !names.includes(a.machine)) {
        names.push(a.machine);
      }
    }
    return names;
  }

  machineMode() {
    if (this.isBarMode()) return "auto";
    if (this.localMachineOverride) return this.localMachineOverride;
    return this.readPrefs().machineMode || "auto";
  }

  activeSpaceMachine() {
    const activeSpace = spaces().find((s) => s.active);
    if (activeSpace) return activeSpace.machine ?? null;
    return null;
  }

  targetMachines() {
    if (this.isBarMode()) {
      return [this.activeSpaceMachine()];
    }
    const mode = this.machineMode();
    if (mode === "all") {
      return [null, ...this.availableMachines()];
    }
    if (mode === "local") return [null];
    if (mode && mode !== "auto") return [mode];
    const active = this.activeSpaceMachine();
    if (active !== null) return [active];
    const activeSpace = spaces().find((s) => s.active);
    if (activeSpace) return [null];
    const remotes = this.availableMachines();
    return remotes.length === 1 ? [remotes[0]] : [null];
  }

  scopeKey() {
    return this.targetMachines()
      .map((m) => m || "local")
      .join(",");
  }

  machineLabel(machinesList) {
    const mode = this.machineMode();
    if (mode === "all") return `all (${machinesList.length})`;
    const host = machinesList[0] || "local";
    return mode === "auto" ? `auto · ${host}` : host;
  }

  cycleMachine(cx) {
    const remotes = this.availableMachines();
    const modes = remotes.length > 0 ? ["auto", "all", "local", ...remotes] : ["auto", "local"];
    const currentIdx = modes.indexOf(this.machineMode());
    const nextMode = modes[(currentIdx + 1) % modes.length];
    this.localMachineOverride = null;
    this.updatePrefs({ machineMode: nextMode });
    this.lastScopeKey = this.scopeKey();
    this.refreshAll(cx, false);
    cx.notify();
  }

  entriesForProvider(providerId, machinesList = this.targetMachines()) {
    return resolveProviderEntries(providerId, machinesList, this.readCustomAccounts());
  }

  allLiveItems(machinesList, snapshots) {
    const items = [];
    for (const provider of this.visibleProviders()) {
      const entries = this.entriesForProvider(provider.id, machinesList);
      for (const entry of entries) {
        const snap = snapshots[entry.key];
        if (snap) items.push({ provider, entry, snap });
      }
    }
    return items;
  }

  // ---------------------------------------------------------------------------
  // Active Agent, Launch & Dynamic Bottom Bar Sizing
  // ---------------------------------------------------------------------------

  activeAgentProviderId() {
    try {
      const focus = focused();
      const allPanes = panes() || [];
      const focusedPane =
        (focus?.pane && allPanes.find((p) => p.pane === focus.pane)) ||
        allPanes.find((p) => p.focused);
      const candidates = [];
      if (focusedPane) candidates.push(focusedPane);
      if (focus?.tab) {
        for (const p of allPanes) {
          if (p.tab === focus.tab && p !== focusedPane && p.program?.agent) {
            candidates.push(p);
          }
        }
      }
      for (const pane of candidates) {
        const match =
          matchProviderFromText(pane.app) ||
          matchProviderFromText(pane.program?.key) ||
          matchProviderFromText(pane.program?.name) ||
          matchProviderFromText(pane.title);
        if (match) return match;
      }
    } catch {
      // Safe fallback during check or missing state.
    }
    return null;
  }

  launchAccount(provider, entry) {
    const argv = buildLaunchArgv(provider, entry);
    if (!argv) return;
    const allSpaces = spaces() || [];
    const activeSpace = allSpaces.find((s) => s.active);
    let targetSpace = activeSpace;
    if (entry.machine !== (activeSpace?.machine ?? null)) {
      targetSpace =
        allSpaces.find((s) => (s.machine ?? null) === (entry.machine ?? null)) || activeSpace;
    }
    const label = entry.label ? `${provider.shortName} (${entry.label})` : provider.shortName;
    const args = { name: label, argv };
    if (targetSpace?.id) args.space = targetSpace.id;
    run("tab.new", args);
  }

  barProviderGroups(machine, snapshots) {
    const groups = [];
    for (const p of this.visibleProviders()) {
      const entries = this.entriesForProvider(p.id, [machine]);
      const live = [];
      for (const entry of entries) {
        const snap = snapshots[entry.key];
        if (snap) live.push({ entry, snap });
      }
      if (live.length > 0) {
        groups.push({ provider: p, live, summary: summarizeMulti(live.map((x) => x.snap)) });
      }
    }
    return groups;
  }

  selectMinimalBarGroup(groups, activeId) {
    if (!groups.length) return null;
    const active = activeId ? groups.find((g) => g.provider.id === activeId) : null;
    if (active) return active;
    return [...groups].sort((a, b) => a.summary.maxFrac - b.summary.maxFrac)[0];
  }

  desiredBarWidth(groups) {
    if (!groups.length) return 0;
    const prefs = this.readPrefs();
    const threshold = prefs.alertThreshold;
    const density = prefs.barDensity;
    const activeId = this.activeAgentProviderId();

    const shown =
      density === "minimal"
        ? [this.selectMinimalBarGroup(groups, activeId)].filter(Boolean)
        : groups;

    let total = 22;
    for (const g of shown) {
      const hasReset = Boolean(g.summary.soonestReset && g.summary.soonestReset > this.now);
      const showInlineReset =
        hasReset && (density === "detailed" || (threshold > 0 && g.summary.maxFrac <= threshold));
      const isMulti = g.live.length > 1;
      const isActive = g.provider.id === activeId;
      total += showInlineReset ? 136 : isMulti ? 94 : 76;
      if (isActive && density !== "minimal") total += 10;
    }
    total += (shown.length - 1) * 10;
    return Math.min(620, Math.max(96, total));
  }

  syncBarLayout() {
    if (checking() || !this.isBarMode()) return;
    const barNode = findLayoutNode(layout(), "ai-usage-bar");
    if (!barNode) return;

    const machine = this.activeSpaceMachine();
    const snapshots = this.readSnapshots();
    const groups = this.barProviderGroups(machine, snapshots);
    const width = this.desiredBarWidth(groups);

    if (width === 0) {
      if (!barNode.hidden && this.lastBarHidden !== true) {
        this.lastBarHidden = true;
        this.lastBarWidth = 0;
        run("layout.hide", { id: "ai-usage-bar" });
      }
      return;
    }

    if (barNode.hidden || this.lastBarHidden === true) {
      this.lastBarHidden = false;
      run("layout.show", { id: "ai-usage-bar" });
    }
    const currentPx = barNode.size?.px;
    if (currentPx !== width && this.lastBarWidth !== width) {
      this.lastBarWidth = width;
      run("layout.resize", { id: "ai-usage-bar", px: width });
    }
  }

  // ---------------------------------------------------------------------------
  // Refresh / Fetch Orchestration
  // ---------------------------------------------------------------------------

  selectTab(id, cx) {
    if (this.selectedId === id && !this.showSettings) return;
    this.selectedId = id;
    this.showSettings = false;
    this.updatePrefs({ selectedId: id });
    if (id === "all") {
      this.refreshAll(cx, false);
    } else {
      this.refreshProvider(id, cx, false);
    }
    cx.notify();
  }

  cycleRefreshInterval(cx) {
    const curr = this.readPrefs().refreshIntervalMin;
    const idx = REFRESH_INTERVALS_MIN.indexOf(curr);
    const next = REFRESH_INTERVALS_MIN[(idx + 1) % REFRESH_INTERVALS_MIN.length];
    this.updatePrefs({ refreshIntervalMin: next, autoRefresh: next > 0 });
    cx.notify();
  }

  refreshAll(cx, force = false) {
    const machinesList = this.targetMachines();
    for (const p of this.visibleProviders()) {
      if (!p.implemented) continue;
      this.refreshProvider(p.id, cx, force, machinesList);
    }
    for (const m of machinesList) {
      this.refreshHealth(cx, force, m);
      this.refreshLocalTokens(cx, force, m);
    }
  }

  refreshProvider(id, cx, force = true, machinesList = this.targetMachines()) {
    const provider = getProvider(id);
    if (!provider || !provider.implemented) return;
    const snaps = this.readSnapshots();
    const entries = this.entriesForProvider(id, machinesList);
    const now = Date.now();
    const pollMs = this.pollIntervalMs();

    for (const entry of entries) {
      if (this.loading[entry.key]) continue;
      const snap = snaps[entry.key];
      const last = Math.max(this.lastPollAt[entry.key] || 0, snap?.fetchedAt || 0);
      const polledRecently = last > 0 && now - last < pollMs;
      if (force || !polledRecently) {
        this.refreshEntry(entry, cx);
      }
    }
  }

  refreshEntry(entry, cx) {
    const provider = getProvider(entry.providerId);
    if (!provider || !provider.implemented || this.loading[entry.key]) return;

    this.loading[entry.key] = true;
    this.lastPollAt[entry.key] = Date.now();
    this.writeError(entry.key, null);
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const prevSnap = this.readSnapshots()[entry.key] || null;
        const snapshot = await provider.fetch({
          exec,
          home,
          readTextFile,
          machine: entry.machine,
          profile: entry,
        });
        this.now = Date.now();
        this.writeSnapshot(entry.key, snapshot);
        this.recordHistory(entry.key, snapshot);
        this.maybeAlertLowQuota(entry.key, prevSnap, snapshot);
        this.writeError(entry.key, null);
      } catch (err) {
        const msg = err?.message || String(err);
        if (
          /not found|enoent|no such file|credentials found|not signed in|not authenticated|not logged in|not enabled|not running|not configured/i.test(
            msg,
          )
        ) {
          this.deleteSnapshot(entry.key);
        }
        this.writeError(entry.key, msg);
      } finally {
        this.loading[entry.key] = false;
        this.syncBarLayout();
        cx.notify();
      }
    });
  }

  refreshHealth(cx, force = false, machine = this.activeSpaceMachine()) {
    const mKey = machine || "local";
    if (this.loadingHealth[mKey]) return;
    const cached = this.readHealthMap()[mKey];
    const now = Date.now();
    const last = Math.max(this.lastHealthPollAt[mKey] || 0, cached?.fetchedAt || 0);
    if (!force && last > 0 && now - last < this.pollIntervalMs()) return;

    this.loadingHealth[mKey] = true;
    this.lastHealthPollAt[mKey] = now;
    cx.spawn(async (cx) => {
      try {
        const health = await fetchMachineHealth({ exec, machine });
        this.writeHealth(machine, health);
      } catch {
        // Optional info; stay quiet on failure.
      } finally {
        this.loadingHealth[mKey] = false;
        cx.notify();
      }
    });
  }

  refreshLocalTokens(cx, force = false, machine = this.activeSpaceMachine()) {
    const mKey = machine || "local";
    if (this.loadingTokens[mKey]) return;
    const cached = this.readTokensMap()[mKey];
    const now = Date.now();
    const last = Math.max(this.lastTokensPollAt[mKey] || 0, cached?.fetchedAt || 0);
    if (!force && last > 0 && now - last < this.pollIntervalMs()) return;

    this.loadingTokens[mKey] = true;
    this.lastTokensPollAt[mKey] = now;
    cx.spawn(async (cx) => {
      try {
        const data = await fetchLocalTokens({ exec, machine });
        this.writeTokens(machine, data);
      } catch {
        // Optional local stats; stay quiet on failure.
      } finally {
        this.loadingTokens[mKey] = false;
        cx.notify();
      }
    });
  }

  copySummary(cx) {
    const machinesList = this.targetMachines();
    const snapshots = this.readSnapshots();
    const liveItems = this.allLiveItems(machinesList, snapshots);
    const lines = ["AI Usage Monitor"];
    for (const { provider, entry, snap } of liveItems) {
      const label = entry.label ? ` (${entry.label})` : "";
      const reset =
        snap.nextResetMs && snap.nextResetMs > this.now
          ? ` · resets in ${formatDuration(snap.nextResetMs - this.now)}`
          : "";
      const buckets = this.compactBucketLine(snap);
      lines.push(`- ${provider.shortName}${label}: ${snap.summary}${buckets ? ` [${buckets}]` : ""}${reset}`);
    }
    const tokSummary = this.aggregateLocalTokens(machinesList);
    if (tokSummary && tokSummary.week.tokens > 0) {
      lines.push(
        `Local ROI: $${tokSummary.today.costUsd.toFixed(2)} today (${formatTokensCompact(tokSummary.today.tokens)} tok, ${tokSummary.today.cacheHitPct}% cache) · $${tokSummary.week.costUsd.toFixed(2)} / 7d`,
      );
    }
    const text = lines.join("\n");
    cx.spawn(async (cx) => {
      try {
        const cmd =
          window()?.platform === "macos"
            ? "pbcopy"
            : "if command -v wl-copy >/dev/null 2>&1; then wl-copy; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard; fi";
        await exec("/bin/sh", ["-lc", `printf '%s' "$1" | ${cmd}`, "--", text], { timeout: 3000 });
        this.copiedUntil = Date.now() + 2000;
        cx.notify();
        await cx.sleep(2100);
        cx.notify();
      } catch {
        // Ignore clipboard errors.
      }
    });
  }

  aggregateLocalTokens(machinesList) {
    const map = this.readTokensMap();
    const today = { tokens: 0, costUsd: 0, cacheWeighted: 0, turns: 0 };
    const week = { tokens: 0, costUsd: 0, cacheWeighted: 0, turns: 0 };
    const projMap = new Map();
    let count = 0;

    for (const m of machinesList) {
      const d = map[m || "local"];
      if (!d || (!d.today?.tokens && !d.week?.tokens)) continue;
      count++;
      if (d.today) {
        today.tokens += d.today.tokens || 0;
        today.costUsd += d.today.costUsd || 0;
        today.cacheWeighted += (d.today.tokens || 0) * (d.today.cacheHitPct || 0);
        today.turns += d.today.turns || 0;
      }
      if (d.week) {
        week.tokens += d.week.tokens || 0;
        week.costUsd += d.week.costUsd || 0;
        week.cacheWeighted += (d.week.tokens || 0) * (d.week.cacheHitPct || 0);
        week.turns += d.week.turns || 0;
      }
      for (const p of d.topProjects || []) {
        const prev = projMap.get(p.name) || { name: p.name, costUsd: 0, tokens: 0 };
        prev.costUsd += p.costUsd || 0;
        prev.tokens += p.tokens || 0;
        projMap.set(p.name, prev);
      }
    }
    if (count === 0) return null;
    return {
      today: {
        ...today,
        cacheHitPct: today.tokens > 0 ? Math.round(today.cacheWeighted / today.tokens) : 0,
      },
      week: {
        ...week,
        cacheHitPct: week.tokens > 0 ? Math.round(week.cacheWeighted / week.tokens) : 0,
      },
      topProjects: [...projMap.values()].sort((a, b) => b.costUsd - a.costUsd).slice(0, 3),
    };
  }

  openSplitPane(providerId) {
    run("pane.split", {
      direction: "right",
      mod: "ai-usage-monitor",
      props: providerId && providerId !== "all" ? { provider: providerId } : undefined,
    });
  }

  onKeyDown(e, cx) {
    if (e.key === "escape") {
      if (this.showProviderPicker) {
        this.showProviderPicker = false;
        cx.notify();
        return;
      }
      if (this.showSettings) {
        this.showSettings = false;
        cx.notify();
        return;
      }
      if (props()?.overlay) {
        closeOverlay(props().overlay);
        return;
      }
      if (this.isPanelMode()) {
        run("layout.hide", { id: "ai-usage-panel" });
        return;
      }
    }
    // Don't hijack typing when Profile Manager inputs are open.
    if (this.showSettings) return;

    if (e.key === "r" && e.modifiers?.shift && !e.modifiers?.cmd && !e.modifiers?.ctrl) {
      this.refreshAccountsConfig(cx, true);
      this.refreshAll(cx, true);
      return;
    }
    if (e.key === "r" && !e.modifiers?.cmd && !e.modifiers?.ctrl) {
      if (this.selectedId === "all") this.refreshAll(cx, true);
      else this.refreshProvider(this.selectedId, cx, true);
      return;
    }
    if (e.key === "0") {
      this.selectTab("all", cx);
      return;
    }
    const visible = this.visibleProviders();
    const idx = Number(e.key) - 1;
    if (Number.isInteger(idx) && idx >= 0 && idx < visible.length) {
      this.selectTab(visible[idx].id, cx);
    }
  }

  // ---------------------------------------------------------------------------
  // Shared Formatting & Sparkline Component
  // ---------------------------------------------------------------------------

  compactBucketLine(snap) {
    if (!snap || !Array.isArray(snap.groups)) return "";
    const parts = [];
    for (const g of snap.groups) {
      for (const b of g.buckets || []) {
        const tag =
          b.window === "5h"
            ? "5h"
            : b.window === "weekly"
              ? "7d"
              : b.window === "daily"
                ? "24h"
                : b.window === "monthly"
                  ? "30d"
                  : b.window === "plan"
                    ? "Plan"
                    : b.window;
        parts.push(`${tag} ${formatPercent(b.remainingFraction)}`);
        if (parts.length >= 3) break;
      }
      if (parts.length >= 3) break;
    }
    return parts.join(" · ");
  }

  formatHealthLine(health) {
    if (!health) return "";
    const parts = [];
    if (health.cpu && typeof health.cpu.pct === "number") {
      parts.push(`CPU ${health.cpu.pct}%`);
    }
    if (health.mem && typeof health.mem.pct === "number") {
      const gb =
        health.mem.usedGb && health.mem.totalGb
          ? ` (${health.mem.usedGb}/${Math.round(health.mem.totalGb)}G)`
          : "";
      parts.push(`RAM ${health.mem.pct}%${gb}`);
    }
    if (health.tailscale?.ip) {
      parts.push(`TS ${health.tailscale.ip}`);
    }
    return parts.join(" · ");
  }

  renderSparkline(t, idPrefix, history, currentFrac) {
    const spark = buildSparkline(history, currentFrac, this.now, 24);
    const dailyBurn = computeDailyBurn(history, currentFrac, this.now);
    const barMaxPx = 22;
    const rightParts = [];
    if (dailyBurn > 0) rightParts.push(`Today -${dailyBurn}%`);
    if (spark.hasHistory) rightParts.push(`${spark.minPct}%–${spark.maxPct}%`);
    const rightText = rightParts.length > 0 ? rightParts.join(" · ") : "Collecting hourly samples";

    return v_flex()
      .id(`sparkline-${idPrefix}`)
      .p(8)
      .gap(5)
      .rounded(8)
      .bg(t.background)
      .border(1)
      .border_color(t.border)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .text_size(10)
          .child(div().font_medium().text_color(t.muted).child("24h Quota Timeline"))
          .child(div().text_color(t.dim).child(rightText)),
      )
      .child(
        h_flex()
          .w_full()
          .h(barMaxPx)
          .gap(2)
          .items_end()
          .children(
            spark.slots.map((slot, i) => {
              const hPx = slot.hasData
                ? Math.max(3, Math.round(clampFraction(slot.frac) * barMaxPx))
                : 2;
              const col = slot.hasData ? healthColor(t, slot.frac) : t.border;
              return div()
                .id(`sp-${idPrefix}-${i}`)
                .flex_1()
                .h(hPx)
                .rounded(2)
                .bg(col);
            }),
          ),
      )
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .text_size(9.5)
          .text_color(t.dim)
          .child("24h ago")
          .child("now"),
      );
  }

  // ---------------------------------------------------------------------------
  // Compact Bottom Bar Glimpse + Read-Only HoverCard (`props().mode === "bar"`)
  // ---------------------------------------------------------------------------

  renderHoverAccountRow(t, provider, entry, snap, historyMap, { isActive, showProviderName, indent }) {
    const frac = clampFraction(snap.lowestRemaining);
    const barColor = healthColor(t, frac);
    const accountTag = formatAccountTag(snap.account);
    const creditsTag = formatCreditsTag(provider.id, snap.credits);
    const detailLeft = [this.compactBucketLine(snap), creditsTag].filter(Boolean).join(" · ");
    const detailRight = snap.nextResetMs
      ? `resets ${formatDuration(snap.nextResetMs - this.now)}`
      : "fresh";
    const pace = estimateBurnEta(historyMap[entry.key], frac, snap.nextResetMs, this.now);
    const title = showProviderName ? provider.shortName : formatEntryTitle(entry, snap, false);

    return v_flex()
      .id(`hover-row-${entry.key}`)
      .pl(indent ? 8 : 0)
      .gap(2)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(6)
              .items_center()
              .child(div().size(indent ? 5 : 6).rounded_full().flex_none().bg(barColor))
              .child(
                div()
                  .flex_none()
                  .text_size(indent ? 11 : 11.5)
                  .font_medium()
                  .text_color(t.foreground)
                  .child(title),
              )
              .when(Boolean(isActive), (el) =>
                el.child(
                  div()
                    .flex_none()
                    .px(4)
                    .py(1)
                    .rounded(4)
                    .bg(t.selected)
                    .text_size(9.5)
                    .font_medium()
                    .text_color(t.accent)
                    .child("active"),
                ),
              )
              .when(Boolean(accountTag), (el) =>
                el.child(div().text_size(10).text_color(t.dim).truncate().child(accountTag)),
              ),
          )
          .child(
            div()
              .flex_none()
              .text_size(indent ? 11 : 11.5)
              .font_semibold()
              .text_color(barColor)
              .child(snap.summary),
          ),
      )
      .child(
        h_flex()
          .pl(12)
          .items_center()
          .justify_between()
          .gap(8)
          .text_size(10)
          .child(div().text_color(t.muted).truncate().child(detailLeft))
          .child(div().flex_none().text_color(t.dim).child(detailRight)),
      )
      .when(Boolean(pace), (el) =>
        el.child(
          div()
            .pl(12)
            .text_size(9.5)
            .text_color(pace.willDepleteBeforeReset ? t.working : t.dim)
            .child(pace.label),
        ),
      );
  }

  renderHoverCardContent(t, machine, groups, activeAgentId) {
    const historyMap = this.readHistory();
    const health = this.readHealthMap()[machine || "local"] || null;
    const healthLine = this.formatHealthLine(health);

    let newestAt = 0;
    for (const g of groups) {
      for (const { snap } of g.live) {
        if (snap?.fetchedAt && snap.fetchedAt > newestAt) newestAt = snap.fetchedAt;
      }
    }
    const meta = [machine || "local", newestAt ? formatRelativeAge(newestAt, this.now) : null]
      .filter(Boolean)
      .join(" · ");

    return v_flex()
      .w(316)
      .px(11)
      .py(9)
      .gap(8)
      .rounded(8)
      .bg(t.popover)
      .border(1)
      .border_color(t.border)
      .shadow_md()
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .pb(5)
          .border_b(1)
          .border_color(t.border)
          .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child("AI Usage"))
          .child(div().text_size(10).text_color(t.dim).truncate().child(meta)),
      )
      .child(
        v_flex()
          .gap(8)
          .children(
            groups.map((g) => {
              const isActive = g.provider.id === activeAgentId;
              if (g.live.length === 1) {
                const { entry, snap } = g.live[0];
                return this.renderHoverAccountRow(t, g.provider, entry, snap, historyMap, {
                  isActive,
                  showProviderName: true,
                  indent: false,
                });
              }

              return v_flex()
                .id(`hover-group-${g.provider.id}`)
                .gap(5)
                .child(
                  h_flex()
                    .items_center()
                    .justify_between()
                    .gap(6)
                    .child(
                      h_flex()
                        .gap(6)
                        .items_center()
                        .child(
                          div()
                            .text_size(11.5)
                            .font_semibold()
                            .text_color(t.foreground)
                            .child(g.provider.shortName),
                        )
                        .when(isActive, (el) =>
                          el.child(
                            div()
                              .px(4)
                              .py(1)
                              .rounded(4)
                              .bg(t.selected)
                              .text_size(9.5)
                              .font_medium()
                              .text_color(t.accent)
                              .child("active"),
                          ),
                        ),
                    )
                    .child(
                      div()
                        .text_size(10)
                        .text_color(t.dim)
                        .child(`${g.live.length} accounts`),
                    ),
                )
                .children(
                  g.live.map(({ entry, snap }) =>
                    this.renderHoverAccountRow(t, g.provider, entry, snap, historyMap, {
                      isActive: false,
                      showProviderName: false,
                      indent: true,
                    }),
                  ),
                );
            }),
          ),
      )
      .when(Boolean(healthLine), (el) =>
        el.child(
          h_flex()
            .pt(5)
            .border_t(1)
            .border_color(t.border)
            .items_center()
            .justify_between()
            .text_size(9.5)
            .text_color(t.dim)
            .child(div().truncate().child(healthLine)),
        ),
      );
  }

  renderBar(t, machine, snapshots) {
    const groups = this.barProviderGroups(machine, snapshots);

    if (groups.length === 0) {
      return h_flex()
        .id("ai-usage-bar-root")
        .size_full()
        .bg(t.chrome)
        .border_t(1)
        .border_color(t.border);
    }

    const prefs = this.readPrefs();
    const threshold = prefs.alertThreshold;
    const density = prefs.barDensity;
    const activeAgentId = this.activeAgentProviderId();
    const shownGroups =
      density === "minimal"
        ? [this.selectMinimalBarGroup(groups, activeAgentId)].filter(Boolean)
        : groups;

    const trigger = h_flex()
      .id("ai-usage-bar-trigger")
      .h(27)
      .px(10)
      .gap(10)
      .items_center()
      .justify_end()
      .children(
        shownGroups.map((g) => {
          const bestFrac = g.summary.maxFrac;
          const allLow = threshold > 0 && bestFrac <= threshold;
          const isActive = g.provider.id === activeAgentId && density !== "minimal";
          const dotColor = healthColor(t, bestFrac);
          const valColor =
            bestFrac <= 0.4 ? healthColor(t, bestFrac) : isActive ? t.foreground : t.muted;
          const hasReset = Boolean(g.summary.soonestReset && g.summary.soonestReset > this.now);
          const inlineReset =
            hasReset && (density === "detailed" || allLow)
              ? `· ${formatDuration(g.summary.soonestReset - this.now)}`
              : "";

          return h_flex()
            .id(`bar-item-${g.provider.id}`)
            .gap(4)
            .items_center()
            .when(isActive, (el) => el.px(5).h(20).rounded(4).bg(t.selected))
            .child(div().size(5).rounded_full().flex_none().bg(dotColor))
            .child(
              div()
                .text_size(11)
                .text_color(isActive ? t.foreground : t.dim)
                .when(isActive, (el) => el.font_medium())
                .child(g.provider.code),
            )
            .child(
              div()
                .text_size(11)
                .font_medium()
                .text_color(valColor)
                .child(g.summary.text),
            )
            .when(Boolean(inlineReset), (el) =>
              el.child(div().text_size(10).text_color(allLow ? dotColor : t.dim).child(inlineReset)),
            );
        }),
      );

    return h_flex()
      .id("ai-usage-bar-root")
      .size_full()
      .items_center()
      .justify_end()
      .bg(t.chrome)
      .border_t(1)
      .border_l(1)
      .border_color(t.border)
      .child(
        HoverCard.new("ai-usage-bar-hover")
          .anchor("bottom_right")
          .open_delay(120)
          .close_delay(180)
          .trigger(trigger)
          .content(this.renderHoverCardContent(t, machine, groups, activeAgentId)),
      );
  }

  // ---------------------------------------------------------------------------
  // Full Pane / Persistent Cross-Tab Side Panel / Floating Window View
  // ---------------------------------------------------------------------------

  renderHeader(t, machinesList, snapshots) {
    const stop = (_e, cx) => cx.stop_propagation();
    const isOverlay = Boolean(props()?.overlay);
    const hasRemotes = this.availableMachines().length > 0;
    const autoOn = this.readPrefs().autoRefresh !== false;
    const isAll = this.selectedId === "all";
    const activeProvider = isAll ? null : getProvider(this.selectedId);
    const activeEntries = isAll
      ? this.visibleProviders().flatMap((p) => this.entriesForProvider(p.id, machinesList))
      : this.entriesForProvider(activeProvider.id, machinesList);
    const isLoading = activeEntries.some((e) => this.loading[e.key]);

    let newestAt = 0;
    for (const e of activeEntries) {
      const snap = snapshots[e.key];
      if (snap?.fetchedAt && snap.fetchedAt > newestAt) newestAt = snap.fetchedAt;
    }
    const statusText = isLoading
      ? isAll
        ? "Syncing providers…"
        : `Syncing ${activeProvider.shortName}…`
      : formatRelativeAge(newestAt, this.now);

    return h_flex()
      .px(12)
      .py(9)
      .gap(6)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(8)
          .items_center()
          .child(
            svg("mods/ai-usage-monitor/icons/gauge.svg")
              .size(16)
              .flex_none()
              .text_color(t.accent),
          )
          .child(
            v_flex()
              .min_w(0)
              .gap(1)
              .child(
                div()
                  .text_size(13)
                  .font_semibold()
                  .text_color(t.foreground)
                  .truncate()
                  .child("AI Usage Monitor"),
              )
              .child(
                div()
                  .text_size(10.5)
                  .text_color(t.dim)
                  .truncate()
                  .child(statusText),
              ),
          ),
      )
      .when(hasRemotes, (el) =>
        el.child(
          div()
            .id("cycle-machine")
            .px(7)
            .h(24)
            .flex()
            .items_center()
            .rounded(6)
            .border(1)
            .border_color(this.machineMode() === "all" ? t.accent : t.border)
            .bg(this.machineMode() === "all" ? t.selected : t.surface)
            .text_size(10.5)
            .text_color(this.machineMode() === "all" ? t.foreground : t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => this.cycleMachine(cx))
            .child(this.machineLabel(machinesList)),
        ),
      )
      .child(
        div()
          .id("toggle-auto")
          .px(7)
          .h(24)
          .flex()
          .items_center()
          .rounded(6)
          .border(1)
          .border_color(autoOn ? t.accent : t.border)
          .bg(autoOn ? t.selected : t.surface)
          .text_size(10.5)
          .text_color(autoOn ? t.foreground : t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => this.cycleRefreshInterval(cx))
          .child(autoOn ? `${this.readPrefs().refreshIntervalMin}m` : "Off"),
      )
      .child(
        div()
          .id("copy-summary-btn")
          .px(7)
          .h(24)
          .flex()
          .items_center()
          .rounded(6)
          .border(1)
          .border_color(Date.now() < this.copiedUntil ? t.done : t.border)
          .bg(t.surface)
          .text_size(10.5)
          .text_color(Date.now() < this.copiedUntil ? t.done : t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => this.copySummary(cx))
          .child(Date.now() < this.copiedUntil ? "Copied" : "Copy"),
      )
      .child(
        div()
          .id("toggle-settings")
          .px(7)
          .h(24)
          .flex()
          .items_center()
          .rounded(6)
          .border(1)
          .border_color(this.showSettings ? t.accent : t.border)
          .bg(this.showSettings ? t.selected : t.surface)
          .text_size(10.5)
          .text_color(this.showSettings ? t.foreground : t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            this.showSettings = !this.showSettings;
            this.profileErrorMsg = null;
            this.profileStatusMsg = null;
            cx.notify();
          })
          .child("Profiles"),
      )
      .child(
        div()
          .id("refresh-btn")
          .size(24)
          .flex()
          .items_center()
          .justify_center()
          .rounded(6)
          .border(1)
          .border_color(t.border)
          .bg(t.raised)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            if (isAll || this.showSettings) {
              this.refreshAccountsConfig(cx, true);
              this.refreshAll(cx, true);
            } else {
              this.refreshProvider(activeProvider.id, cx, true);
            }
          })
          .child(
            isLoading
              ? svg("mods/ai-usage-monitor/icons/refresh.svg")
                  .size(12)
                  .text_color(t.accent)
                  .spin(900)
              : svg("mods/ai-usage-monitor/icons/refresh.svg")
                  .size(12)
                  .text_color(t.muted),
          ),
      )
      .when(isOverlay, (el) =>
        el
          .child(
            div()
              .id("pin-pane")
              .px(7)
              .h(24)
              .flex()
              .items_center()
              .rounded(6)
              .border(1)
              .border_color(t.border)
              .bg(t.surface)
              .text_size(10.5)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click(() => {
                const overlayId = props()?.overlay;
                if (overlayId) closeOverlay(overlayId);
                if (findLayoutNode(layout(), "ai-usage-panel")) {
                  run("layout.show", { id: "ai-usage-panel" });
                } else {
                  this.openSplitPane(this.selectedId);
                }
              })
              .child("Dock"),
          )
          .child(
            div()
              .id("close-overlay")
              .size(24)
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .text_size(12)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click(() => closeOverlay(props().overlay))
              .child("×"),
          ),
      )
      .when(!isOverlay && this.isPanelMode(), (el) =>
        el.child(
          div()
            .id("close-panel")
            .size(24)
            .flex()
            .items_center()
            .justify_center()
            .rounded(6)
            .text_size(12)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click(() => run("layout.hide", { id: "ai-usage-panel" }))
            .child("×"),
        ),
      );
  }

  renderProviderTabs(t, machinesList, snapshots) {
    const stop = (_e, cx) => cx.stop_propagation();
    const visible = this.visibleProviders();
    const allLive = this.allLiveItems(machinesList, snapshots);
    const allActive = !this.showSettings && this.selectedId === "all";

    return h_flex()
      .px(12)
      .py(7)
      .gap(5)
      .flex_wrap()
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .id("provider-tab-all")
          .h(26)
          .px(9)
          .gap(5)
          .items_center()
          .rounded(7)
          .border(1)
          .border_color(allActive ? t.accent : t.border)
          .bg(allActive ? t.selected : t.background)
          .cursor_pointer()
          .hover((s) => s.bg(allActive ? t.selected : t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => this.selectTab("all", cx))
          .child(
            div()
              .text_size(11.5)
              .font_medium()
              .text_color(allActive ? t.foreground : t.muted)
              .child("All"),
          )
          .when(allLive.length > 0, (el) =>
            el.child(div().text_size(10).text_color(t.dim).child(String(allLive.length))),
          ),
      )
      .children(
        visible.map((p) => {
          const active = !this.showSettings && p.id === this.selectedId;
          const entries = this.entriesForProvider(p.id, machinesList);
          const liveSnaps = entries.map((e) => snapshots[e.key]).filter(Boolean);
          const isLoad = entries.some((e) => this.loading[e.key]);
          const sum = liveSnaps.length > 0 ? summarizeMulti(liveSnaps) : null;
          const dotColor = sum
            ? healthColor(t, sum.maxFrac)
            : isLoad
              ? t.accent
              : t.dim;
          const badgeText = sum ? sum.text : isLoad ? "…" : null;

          return h_flex()
            .id(`provider-tab-${p.id}`)
            .h(26)
            .px(8)
            .gap(5)
            .items_center()
            .rounded(7)
            .border(1)
            .border_color(active ? t.accent : t.border)
            .bg(active ? t.selected : t.background)
            .cursor_pointer()
            .hover((s) => s.bg(active ? t.selected : t.hover))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => this.selectTab(p.id, cx))
            .child(div().size(5).rounded_full().bg(dotColor))
            .child(
              div()
                .text_size(11.5)
                .font_medium()
                .text_color(active ? t.foreground : t.muted)
                .child(p.shortName),
            )
            .when(Boolean(badgeText), (el) =>
              el.child(div().text_size(10).text_color(t.muted).child(badgeText)),
            );
        }),
      )
      .child(
        div()
          .id("provider-picker-toggle")
          .size(26)
          .flex()
          .items_center()
          .justify_center()
          .rounded(7)
          .border(1)
          .border_color(this.showProviderPicker ? t.accent : t.border)
          .bg(this.showProviderPicker ? t.selected : t.background)
          .text_size(13)
          .font_medium()
          .text_color(this.showProviderPicker ? t.foreground : t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            this.showProviderPicker = !this.showProviderPicker;
            cx.notify();
          })
          .child("+"),
      );
  }

  renderProviderPicker(t) {
    const stop = (_e, cx) => cx.stop_propagation();
    const visibleIds = new Set(this.visibleProviders().map((p) => p.id));
    const lockedByProfile = new Set(
      this.readCustomAccounts()
        .filter((a) => a.enabled !== false)
        .map((a) => a.provider),
    );

    return v_flex()
      .id("provider-picker-bar")
      .px(12)
      .py(8)
      .gap(6)
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            div()
              .text_size(10.5)
              .font_medium()
              .text_color(t.muted)
              .child("Show / hide providers"),
          )
          .child(
            div()
              .id("provider-picker-done")
              .px(7)
              .py(2)
              .rounded(5)
              .bg(t.raised)
              .border(1)
              .border_color(t.border)
              .text_size(10)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                this.showProviderPicker = false;
                cx.notify();
              })
              .child("Done"),
          ),
      )
      .child(
        h_flex()
          .gap(5)
          .flex_wrap()
          .children(
            PROVIDERS.map((p) => {
              const on = visibleIds.has(p.id);
              const hasProfile = lockedByProfile.has(p.id);
              return h_flex()
                .id(`pick-prov-${p.id}`)
                .h(24)
                .px(8)
                .gap(4)
                .items_center()
                .rounded(6)
                .border(1)
                .border_color(on ? t.accent : t.border)
                .bg(on ? t.selected : t.surface)
                .text_size(11)
                .text_color(on ? t.foreground : t.dim)
                .cursor_pointer()
                .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => this.toggleProviderVisibility(p.id, cx))
                .child(on ? "✓" : "+")
                .child(p.shortName)
                .when(hasProfile && on, (el) =>
                  el.child(div().text_size(9.5).text_color(t.dim).child("(profile)")),
                );
            }),
          ),
      );
  }

  renderStatCard(t, id, label, value, sub, valueColor) {
    return v_flex()
      .id(id)
      .flex_1()
      .min_w(0)
      .p(10)
      .gap(3)
      .rounded(8)
      .bg(t.surface)
      .border(1)
      .border_color(t.border)
      .child(div().text_size(10).font_medium().text_color(t.dim).truncate().child(label))
      .child(
        div()
          .text_size(17)
          .font_semibold()
          .text_color(valueColor || t.foreground)
          .truncate()
          .child(value),
      )
      .when(Boolean(sub), (el) =>
        el.child(div().text_size(10).text_color(t.muted).truncate().child(sub)),
      );
  }

  renderLaunchButton(t, id, provider, entry, label = "Launch") {
    const stop = (_e, cx) => cx.stop_propagation();
    if (!provider?.launchCmd) return null;
    return div()
      .id(id)
      .px(7)
      .h(22)
      .flex()
      .items_center()
      .rounded(5)
      .border(1)
      .border_color(t.border)
      .bg(t.raised)
      .text_size(10.5)
      .text_color(t.foreground)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).border_color(t.accent))
      .on_mouse_down("left", stop)
      .on_click(() => this.launchAccount(provider, entry))
      .child(label);
  }

  renderSwitchBanner(t, suggestion, multiMachine) {
    if (!suggestion) return null;
    const { low, alternatives } = suggestion;
    const lowTitle = `${low.provider.shortName}${
      low.entry.label ? ` ${low.entry.label}` : multiMachine ? ` (${low.entry.machine || "local"})` : ""
    }`;
    const resetPart =
      low.snap.nextResetMs && low.snap.nextResetMs > this.now
        ? ` · resets in ${formatDuration(low.snap.nextResetMs - this.now)}`
        : "";
    const altDesc = alternatives
      .map((a) => {
        const name = `${a.provider.shortName}${
          a.entry.label ? ` ${a.entry.label}` : multiMachine ? ` (${a.entry.machine || "local"})` : ""
        }`;
        return `${name} ${a.snap.summary}`;
      })
      .join(" · ");

    return v_flex()
      .id("switch-suggestion")
      .p(10)
      .gap(7)
      .rounded(9)
      .bg(t.surface)
      .border(1)
      .border_color(t.working)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            div()
              .text_size(11.5)
              .font_semibold()
              .text_color(t.working)
              .truncate()
              .child(`${lowTitle} at ${low.snap.summary}${resetPart}`),
          )
          .child(div().text_size(10).text_color(t.dim).child("Switch suggestion")),
      )
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(div().text_size(11).text_color(t.muted).truncate().child(`Ready: ${altDesc}`))
          .child(
            h_flex()
              .gap(5)
              .flex_none()
              .children(
                alternatives
                  .map((a) =>
                    this.renderLaunchButton(
                      t,
                      `switch-launch-${a.entry.key}`,
                      a.provider,
                      a.entry,
                      `Open ${a.entry.label || a.provider.shortName}`,
                    ),
                  )
                  .filter(Boolean),
              ),
          ),
      );
  }

  // ---------------------------------------------------------------------------
  // "All" Overview Dashboard Tab
  // ---------------------------------------------------------------------------

  renderOverviewBody(t, machinesList, snapshots) {
    const stop = (_e, cx) => cx.stop_propagation();
    const prefs = this.readPrefs();
    const multiMachine = machinesList.length > 1;
    const liveItems = this.allLiveItems(machinesList, snapshots);
    const historyMap = this.readHistory();
    const healthMap = this.readHealthMap();
    const suggestion = findSwitchSuggestion(liveItems, prefs.alertThreshold);
    const sum = liveItems.length > 0 ? summarizeMulti(liveItems.map((x) => x.snap)) : null;

    const lowestVal = sum ? formatPercent(sum.minFrac) : "—";
    const lowestCol = sum ? healthColor(t, sum.minFrac) : t.dim;
    const resetVal = sum?.soonestReset
      ? formatDuration(sum.soonestReset - this.now)
      : liveItems.length > 0
        ? "None"
        : "—";
    const resetSub = sum?.soonestReset
      ? `At ${formatResetClock(sum.soonestReset, this.now)}`
      : liveItems.length > 0
        ? "All fresh"
        : "";

    const healthRows = machinesList
      .map((m) => ({ host: m || "local", line: this.formatHealthLine(healthMap[m || "local"]) }))
      .filter((x) => Boolean(x.line));
    const localTokens = this.aggregateLocalTokens(machinesList);

    return v_flex()
      .gap(11)
      .when(Boolean(suggestion), (el) =>
        el.child(this.renderSwitchBanner(t, suggestion, multiMachine)),
      )
      .child(
        h_flex()
          .gap(8)
          .child(
            this.renderStatCard(
              t,
              "ov-active",
              "LIVE ACCOUNTS",
              String(liveItems.length),
              multiMachine ? `Across ${machinesList.length} hosts` : machinesList[0] || "This computer",
              t.foreground,
            ),
          )
          .child(
            this.renderStatCard(
              t,
              "ov-lowest",
              "LOWEST QUOTA",
              lowestVal,
              sum ? `Best ${formatPercent(sum.maxFrac)}` : "Waiting for sync",
              lowestCol,
            ),
          )
          .child(
            this.renderStatCard(
              t,
              "ov-reset",
              "NEXT RESET",
              resetVal,
              resetSub,
              t.foreground,
            ),
          ),
      )
      .when(liveItems.length === 0, (el) =>
        el.child(
          v_flex()
            .p(16)
            .gap(6)
            .items_center()
            .rounded(10)
            .bg(t.surface)
            .border(1)
            .border_color(t.border)
            .child(
              div()
                .text_size(12.5)
                .font_medium()
                .text_color(t.foreground)
                .child("No active providers detected on this host yet"),
            )
            .child(
              div()
                .text_size(11)
                .text_color(t.dim)
                .child("Switch the header machine selector or click a provider tab to inspect errors."),
            ),
        ),
      )
      .child(
        v_flex()
          .gap(8)
          .children(
            liveItems.map(({ provider, entry, snap }) => {
              const frac = clampFraction(snap.lowestRemaining);
              const pctNum = Math.round(frac * 100);
              const barColor = healthColor(t, frac);
              const entryTitle = formatEntryTitle(entry, snap, multiMachine);
              const showSubTitle = entryTitle !== "Default";
              const acctTag = formatAccountTag(snap.account);
              const credTag = formatCreditsTag(provider.id, snap.credits);
              const leftMeta = [this.compactBucketLine(snap), credTag].filter(Boolean).join(" · ");
              const rightMeta = snap.nextResetMs
                ? `resets ${formatDuration(snap.nextResetMs - this.now)}`
                : "fresh";
              const pace = estimateBurnEta(historyMap[entry.key], frac, snap.nextResetMs, this.now);
              const launchBtn = this.renderLaunchButton(
                t,
                `ov-launch-${entry.key}`,
                provider,
                entry,
                "Launch",
              );

              return v_flex()
                .id(`ov-card-${entry.key}`)
                .p(10)
                .gap(6)
                .rounded(9)
                .bg(t.surface)
                .border(1)
                .border_color(t.border)
                .hover((s) => s.border_color(t.accent))
                .cursor_pointer()
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => this.selectTab(provider.id, cx))
                .child(
                  h_flex()
                    .items_center()
                    .justify_between()
                    .gap(8)
                    .child(
                      h_flex()
                        .flex_1()
                        .min_w(0)
                        .gap(6)
                        .items_center()
                        .child(div().size(7).rounded_full().flex_none().bg(barColor))
                        .child(
                          div()
                            .flex_none()
                            .text_size(12.5)
                            .font_semibold()
                            .text_color(t.foreground)
                            .child(provider.shortName),
                        )
                        .when(showSubTitle, (el) =>
                          el.child(
                            div()
                              .px(5)
                              .py(1)
                              .rounded(4)
                              .bg(t.raised)
                              .text_size(10)
                              .text_color(t.muted)
                              .truncate()
                              .child(entryTitle),
                          ),
                        )
                        .when(Boolean(acctTag), (el) =>
                          el.child(div().text_size(10.5).text_color(t.dim).truncate().child(acctTag)),
                        ),
                    )
                    .child(
                      h_flex()
                        .gap(6)
                        .flex_none()
                        .items_center()
                        .child(
                          div()
                            .text_size(13)
                            .font_semibold()
                            .text_color(barColor)
                            .child(snap.summary),
                        )
                        .when(Boolean(launchBtn), (el) => el.child(launchBtn)),
                    ),
                )
                .child(
                  h_flex()
                    .w_full()
                    .h(5)
                    .rounded_full()
                    .bg(t.border)
                    .overflow_hidden()
                    .when(pctNum > 0, (el) =>
                      el.child(div().h_full().w(`${pctNum}%`).rounded_full().bg(barColor)),
                    ),
                )
                .child(
                  h_flex()
                    .items_center()
                    .justify_between()
                    .gap(8)
                    .text_size(10.5)
                    .child(div().text_color(t.muted).truncate().child(leftMeta))
                    .child(div().flex_none().text_color(t.dim).child(rightMeta)),
                )
                .when(Boolean(pace), (el) =>
                  el.child(
                    div()
                      .text_size(10)
                      .text_color(pace.willDepleteBeforeReset ? t.working : t.dim)
                      .child(pace.label),
                  ),
                );
            }),
          ),
      )
      .when(Boolean(localTokens && localTokens.week.tokens > 0), (el) =>
        el.child(
          v_flex()
            .id("ov-local-roi")
            .p(10)
            .gap(6)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(t.border)
            .child(
              h_flex()
                .items_center()
                .justify_between()
                .gap(8)
                .child(
                  div()
                    .text_size(10)
                    .font_medium()
                    .text_color(t.dim)
                    .child("LOCAL TOKENS & API-EQUIVALENT ROI"),
                )
                .child(
                  div()
                    .text_size(10)
                    .text_color(t.done)
                    .child(`${localTokens.week.cacheHitPct}% cache hit`),
                ),
            )
            .child(
              h_flex()
                .items_center()
                .justify_between()
                .gap(8)
                .child(
                  v_flex()
                    .gap(1)
                    .child(
                      div()
                        .text_size(13)
                        .font_semibold()
                        .text_color(t.foreground)
                        .child(`$${localTokens.today.costUsd.toFixed(2)} today`),
                    )
                    .child(
                      div()
                        .text_size(10)
                        .text_color(t.muted)
                        .child(
                          `${formatTokensCompact(localTokens.today.tokens)} tok · ${localTokens.today.turns} turns`,
                        ),
                    ),
                )
                .child(
                  v_flex()
                    .items_end()
                    .gap(1)
                    .child(
                      div()
                        .text_size(13)
                        .font_semibold()
                        .text_color(t.muted)
                        .child(`$${localTokens.week.costUsd.toFixed(2)} / 7d`),
                    )
                    .child(
                      div()
                        .text_size(10)
                        .text_color(t.dim)
                        .child(`${formatTokensCompact(localTokens.week.tokens)} tok`),
                    ),
                ),
            )
            .when(localTokens.topProjects.length > 0, (el2) =>
              el2.child(
                h_flex()
                  .pt(5)
                  .border_t(1)
                  .border_color(t.border)
                  .gap(6)
                  .flex_wrap()
                  .items_center()
                  .child(div().text_size(10).text_color(t.dim).child("Top 7d:"))
                  .children(
                    localTokens.topProjects.map((proj, i) =>
                      div()
                        .id(`roi-proj-${i}`)
                        .px(6)
                        .py(1)
                        .rounded(4)
                        .bg(t.background)
                        .border(1)
                        .border_color(t.border)
                        .text_size(10)
                        .text_color(t.muted)
                        .child(`${proj.name} $${proj.costUsd.toFixed(2)}`),
                    ),
                  ),
              ),
            ),
        ),
      )
      .when(healthRows.length > 0, (el) =>
        el.child(
          v_flex()
            .p(10)
            .gap(5)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(t.border)
            .child(div().text_size(10).font_medium().text_color(t.dim).child("HOST HEALTH"))
            .children(
              healthRows.map((hr) =>
                h_flex()
                  .id(`ov-health-${hr.host}`)
                  .items_center()
                  .justify_between()
                  .gap(8)
                  .text_size(10.5)
                  .child(div().font_medium().text_color(t.muted).child(hr.host))
                  .child(div().text_color(t.dim).truncate().child(hr.line)),
              ),
            ),
        ),
      );
  }

  // ---------------------------------------------------------------------------
  // In-Panel Profile Manager & Alert Settings
  // ---------------------------------------------------------------------------

  renderSettingsBody(t) {
    const stop = (_e, cx) => cx.stop_propagation();
    const prefs = this.readPrefs();
    const visibleIds = new Set(this.visibleProviders().map((p) => p.id));
    const { allAccounts, error: configError } = this.readCustomAccountsState();
    const machineOptions = ["local", ...this.availableMachines(), "*"];

    return v_flex()
      .gap(12)
      .child(
        v_flex()
          .p(12)
          .gap(8)
          .rounded(10)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(
                div()
                  .text_size(12.5)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child("Visible Providers"),
              )
              .child(
                div()
                  .text_size(10)
                  .text_color(t.dim)
                  .child("Also available via + in tab bar"),
              ),
          )
          .child(
            h_flex()
              .gap(5)
              .flex_wrap()
              .children(
                PROVIDERS.map((p) => {
                  const on = visibleIds.has(p.id);
                  return h_flex()
                    .id(`settings-prov-${p.id}`)
                    .h(24)
                    .px(8)
                    .gap(4)
                    .items_center()
                    .rounded(6)
                    .border(1)
                    .border_color(on ? t.accent : t.border)
                    .bg(on ? t.selected : t.background)
                    .text_size(11)
                    .text_color(on ? t.foreground : t.dim)
                    .cursor_pointer()
                    .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
                    .on_mouse_down("left", stop)
                    .on_click((_e, cx) => this.toggleProviderVisibility(p.id, cx))
                    .child(on ? "✓" : "+")
                    .child(p.shortName);
                }),
              ),
          ),
      )
      .child(
        v_flex()
          .p(12)
          .gap(10)
          .rounded(10)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .child(
            div()
              .text_size(12.5)
              .font_semibold()
              .text_color(t.foreground)
              .child("Low-Quota Alerts"),
          )
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .gap(8)
              .child(div().text_size(11.5).text_color(t.muted).child("Alert threshold"))
              .child(
                h_flex()
                  .gap(5)
                  .children(
                    ALERT_THRESHOLDS.map((val) => {
                      const active = prefs.alertThreshold === val;
                      return div()
                        .id(`thresh-${val}`)
                        .px(8)
                        .h(24)
                        .flex()
                        .items_center()
                        .rounded(6)
                        .border(1)
                        .border_color(active ? t.accent : t.border)
                        .bg(active ? t.selected : t.background)
                        .text_size(11)
                        .text_color(active ? t.foreground : t.muted)
                        .cursor_pointer()
                        .hover((s) => s.bg(active ? t.selected : t.hover))
                        .on_mouse_down("left", stop)
                        .on_click((_e, cx) => {
                          this.updatePrefs({ alertThreshold: val });
                          cx.notify();
                        })
                        .child(val === 0 ? "Off" : `${Math.round(val * 100)}%`);
                    }),
                  ),
              ),
          )
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .gap(8)
              .child(div().text_size(11.5).text_color(t.muted).child("Bottom bar style"))
              .child(
                h_flex()
                  .gap(5)
                  .children(
                    BAR_DENSITIES.map((mode) => {
                      const active = prefs.barDensity === mode;
                      const label = mode.charAt(0).toUpperCase() + mode.slice(1);
                      return div()
                        .id(`bar-density-${mode}`)
                        .px(8)
                        .h(24)
                        .flex()
                        .items_center()
                        .rounded(6)
                        .border(1)
                        .border_color(active ? t.accent : t.border)
                        .bg(active ? t.selected : t.background)
                        .text_size(11)
                        .text_color(active ? t.foreground : t.muted)
                        .cursor_pointer()
                        .hover((s) => s.bg(active ? t.selected : t.hover))
                        .on_mouse_down("left", stop)
                        .on_click((_e, cx) => {
                          this.updatePrefs({ barDensity: mode });
                          this.syncBarLayout();
                          cx.notify();
                        })
                        .child(label);
                    }),
                  ),
              ),
          )
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .gap(8)
              .child(div().text_size(11.5).text_color(t.muted).child("Low & reset-ready sound"))
              .child(
                div()
                  .id("toggle-alert-sound")
                  .px(9)
                  .h(24)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .border(1)
                  .border_color(prefs.alertSound ? t.accent : t.border)
                  .bg(prefs.alertSound ? t.selected : t.background)
                  .text_size(11)
                  .text_color(prefs.alertSound ? t.foreground : t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_mouse_down("left", stop)
                  .on_click((_e, cx) => {
                    this.updatePrefs({ alertSound: !prefs.alertSound });
                    cx.notify();
                  })
                  .child(prefs.alertSound ? "Sound On" : "Sound Off"),
              ),
          ),
      )
      .child(
        v_flex()
          .p(12)
          .gap(10)
          .rounded(10)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(
                div()
                  .text_size(12.5)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child("Add Account Profile"),
              )
              .child(
                div()
                  .text_size(10)
                  .text_color(t.dim)
                  .child(ACCOUNTS_FILENAME),
              ),
          )
          .child(
            h_flex()
              .gap(5)
              .flex_wrap()
              .children(
                PROVIDERS.map((p) => {
                  const sel = this.draftProvider === p.id;
                  return div()
                    .id(`draft-prov-${p.id}`)
                    .px(7)
                    .h(24)
                    .flex()
                    .items_center()
                    .rounded(6)
                    .border(1)
                    .border_color(sel ? t.accent : t.border)
                    .bg(sel ? t.selected : t.background)
                    .text_size(11)
                    .text_color(sel ? t.foreground : t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(sel ? t.selected : t.hover))
                    .on_mouse_down("left", stop)
                    .on_click((_e, cx) => {
                      this.draftProvider = p.id;
                      cx.notify();
                    })
                    .child(p.shortName);
                }),
              ),
          )
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .gap(8)
              .child(div().text_size(11).text_color(t.muted).child("Target machine"))
              .child(
                h_flex()
                  .gap(5)
                  .flex_wrap()
                  .children(
                    machineOptions.map((m) => {
                      const sel = this.draftMachine === m;
                      return div()
                        .id(`draft-mach-${m}`)
                        .px(7)
                        .h(22)
                        .flex()
                        .items_center()
                        .rounded(5)
                        .border(1)
                        .border_color(sel ? t.accent : t.border)
                        .bg(sel ? t.selected : t.background)
                        .text_size(10.5)
                        .text_color(sel ? t.foreground : t.muted)
                        .cursor_pointer()
                        .hover((s) => s.bg(sel ? t.selected : t.hover))
                        .on_mouse_down("left", stop)
                        .on_click((_e, cx) => {
                          this.draftMachine = m;
                          cx.notify();
                        })
                        .child(m === "*" ? "all hosts" : m);
                    }),
                  ),
              ),
          )
          .child(
            Input.new(this.profileLabelInput)
              .w_full()
              .h(30)
              .px(8)
              .rounded(6)
              .bg(t.input)
              .border(1)
              .border_color(t.border)
              .text_size(12)
              .text_color(t.foreground),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                Input.new(this.profileDirInput)
                  .flex_1()
                  .min_w(0)
                  .h(30)
                  .px(8)
                  .rounded(6)
                  .bg(t.input)
                  .border(1)
                  .border_color(t.border)
                  .text_size(12)
                  .text_color(t.foreground),
              )
              .child(
                div()
                  .id("browse-profile-dir")
                  .px(9)
                  .h(30)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .border(1)
                  .border_color(t.border)
                  .bg(t.raised)
                  .text_size(11)
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_mouse_down("left", stop)
                  .on_click((_e, cx) => this.pickProfileFolder(cx))
                  .child("Browse…"),
              ),
          )
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .gap(8)
              .child(
                div()
                  .text_size(10.5)
                  .text_color(this.profileErrorMsg ? t.blocked : t.done)
                  .truncate()
                  .child(this.profileErrorMsg || this.profileStatusMsg || ""),
              )
              .child(
                div()
                  .id("save-profile-btn")
                  .px(12)
                  .h(28)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .bg(t.solid)
                  .text_size(11.5)
                  .font_semibold()
                  .text_color(t.solid_foreground)
                  .cursor_pointer()
                  .on_mouse_down("left", stop)
                  .on_click((_e, cx) => this.addDraftProfile(cx))
                  .child(this.savingProfile ? "Saving…" : "Save Profile"),
              ),
          ),
      )
      .child(
        v_flex()
          .p(12)
          .gap(8)
          .rounded(10)
          .bg(t.surface)
          .border(1)
          .border_color(configError ? t.blocked : t.border)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(
                div()
                  .text_size(12.5)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child(`Configured Profiles (${allAccounts.length})`),
              )
              .child(
                div()
                  .text_size(10)
                  .text_color(t.dim)
                  .child("~/.config/herdr-app"),
              ),
          )
          .when(Boolean(configError), (el) =>
            el.child(div().text_size(11).text_color(t.blocked).child(configError)),
          )
          .when(allAccounts.length === 0, (el) =>
            el.child(
              div()
                .text_size(11)
                .text_color(t.dim)
                .child("No extra profiles saved yet. Default machine logins are tracked automatically."),
            ),
          )
          .children(
            allAccounts.map((acc, idx) => {
              const prov = getProvider(acc.provider);
              const enabled = acc.enabled !== false;
              return h_flex()
                .id(`cfg-prof-${idx}-${acc.id}`)
                .p(8)
                .gap(8)
                .items_center()
                .justify_between()
                .rounded(7)
                .bg(t.background)
                .border(1)
                .border_color(t.border)
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(2)
                    .child(
                      h_flex()
                        .gap(6)
                        .items_center()
                        .child(
                          div()
                            .text_size(11.5)
                            .font_semibold()
                            .text_color(enabled ? t.foreground : t.dim)
                            .child(`${prov.shortName} · ${acc.label || acc.id}`),
                        )
                        .child(
                          div()
                            .text_size(10)
                            .text_color(t.dim)
                            .child(acc.machine === "*" ? "all hosts" : acc.machine || "local"),
                        ),
                    )
                    .when(Boolean(acc.configDir), (el) =>
                      el.child(
                        div()
                          .text_size(10)
                          .text_color(t.dim)
                          .truncate()
                          .child(acc.configDir),
                      ),
                    ),
                )
                .child(
                  h_flex()
                    .gap(5)
                    .flex_none()
                    .items_center()
                    .child(
                      div()
                        .id(`toggle-prof-${idx}`)
                        .px(7)
                        .h(22)
                        .flex()
                        .items_center()
                        .rounded(5)
                        .border(1)
                        .border_color(enabled ? t.accent : t.border)
                        .bg(enabled ? t.selected : t.surface)
                        .text_size(10)
                        .text_color(enabled ? t.foreground : t.dim)
                        .cursor_pointer()
                        .on_mouse_down("left", stop)
                        .on_click((_e, cx) => this.toggleProfileEnabled(cx, idx))
                        .child(enabled ? "On" : "Off"),
                    )
                    .child(
                      div()
                        .id(`del-prof-${idx}`)
                        .size(22)
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(5)
                        .border(1)
                        .border_color(t.border)
                        .bg(t.raised)
                        .text_size(11)
                        .text_color(t.dim)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover).text_color(t.blocked))
                        .on_mouse_down("left", stop)
                        .on_click((_e, cx) => this.deleteProfileAt(cx, idx))
                        .child("×"),
                    ),
                );
            }),
          ),
      );
  }

  // ---------------------------------------------------------------------------
  // Individual Provider Views (Single-Account & Stacked Multi-Account)
  // ---------------------------------------------------------------------------

  renderBucket(t, scopeId, bucket) {
    const frac = clampFraction(bucket.remainingFraction);
    const pctNum = Math.round(frac * 100);
    const usedPct = Math.max(0, 100 - pctNum);
    const barColor = healthColor(t, frac);
    const pace = computeWindowPace(bucket.window, frac, bucket.resetMs, this.now);
    const paceColor =
      pace?.status === "fast" ? t.working : pace?.status === "ahead" ? t.done : t.dim;
    const resetText = bucket.resetMs
      ? `Resets in ${formatDuration(bucket.resetMs - this.now)} (${formatResetClock(bucket.resetMs, this.now)})`
      : bucket.description
        ? bucket.description
        : frac >= 0.999
          ? "Full — rolling window starts on first use"
          : "Reset time pending";

    return v_flex()
      .id(`bucket-${scopeId}-${bucket.id}`)
      .gap(5)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            div()
              .text_size(12)
              .font_medium()
              .text_color(t.foreground)
              .child(windowLabel(bucket.window, bucket.name)),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().text_size(11).text_color(t.dim).child(`${usedPct}% used`))
              .child(
                div()
                  .text_size(12.5)
                  .font_semibold()
                  .text_color(barColor)
                  .child(formatPercent(frac)),
              ),
          ),
      )
      .child(
        h_flex()
          .relative()
          .w_full()
          .h(7)
          .rounded_full()
          .bg(t.border)
          .overflow_hidden()
          .when(pctNum > 0, (el) =>
            el.child(div().h_full().w(`${pctNum}%`).rounded_full().bg(barColor)),
          )
          .when(Boolean(pace && pace.expectedPct > 2 && pace.expectedPct < 98), (el) =>
            el.child(
              div()
                .absolute()
                .top(0)
                .bottom(0)
                .left(`${pace.expectedPct}%`)
                .w(2)
                .bg(t.foreground),
            ),
          ),
      )
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .text_size(11)
          .child(div().text_color(t.muted).truncate().child(resetText))
          .when(Boolean(pace), (el) =>
            el.child(div().flex_none().text_size(10).text_color(paceColor).child(pace.label)),
          ),
      );
  }

  renderGroupCard(t, scopePrefix, group) {
    const cleanModels = (group.description || "").replace(/^Models within this group:\s*/i, "");
    return v_flex()
      .id(`group-${scopePrefix}-${group.id}`)
      .p(12)
      .gap(12)
      .rounded(10)
      .bg(t.surface)
      .border(1)
      .border_color(t.border)
      .child(
        v_flex()
          .gap(3)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .gap(8)
              .child(
                div()
                  .text_size(13)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child(group.name),
              )
              .child(
                div()
                  .px(7)
                  .py(2)
                  .rounded_full()
                  .bg(t.raised)
                  .border(1)
                  .border_color(t.border)
                  .text_size(10.5)
                  .font_medium()
                  .text_color(healthColor(t, group.lowestRemaining))
                  .child(`${formatPercent(group.lowestRemaining)} min`),
              ),
          )
          .when(Boolean(cleanModels), (el) =>
            el.child(div().text_size(11).text_color(t.dim).child(cleanModels)),
          ),
      )
      .child(
        v_flex()
          .gap(10)
          .children(group.buckets.map((b) => this.renderBucket(t, `${scopePrefix}-${group.id}`, b))),
      );
  }

  renderAccountCard(t, provider, entry, snap, err, isLoad, multiMachine, historyMap) {
    const stop = (_e, cx) => cx.stop_propagation();
    const title = formatEntryTitle(entry, snap, multiMachine);
    const subParts = [];
    const acctSummary = formatAccountSummary(snap?.account);
    if (acctSummary) subParts.push(acctSummary);
    const creditsTag = formatCreditsTag(provider.id, snap?.credits);
    if (creditsTag) subParts.push(creditsTag);
    if (entry.configDir) subParts.push(entry.configDir);
    const subLine = subParts.join(" · ");

    const frac = snap ? clampFraction(snap.lowestRemaining) : 0;
    const barColor = snap ? healthColor(t, frac) : isLoad ? t.accent : t.dim;
    const pace = snap
      ? estimateBurnEta(historyMap[entry.key], frac, snap.nextResetMs, this.now)
      : null;
    const launchBtn = this.renderLaunchButton(
      t,
      `launch-entry-${entry.key}`,
      provider,
      entry,
      "Launch",
    );

    return v_flex()
      .id(`account-card-${entry.key}`)
      .p(12)
      .gap(10)
      .rounded(10)
      .bg(t.surface)
      .border(1)
      .border_color(err && !snap ? t.blocked : t.border)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(8)
              .items_center()
              .child(div().size(8).rounded_full().flex_none().bg(barColor))
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(1)
                  .child(
                    div()
                      .text_size(13)
                      .font_semibold()
                      .text_color(t.foreground)
                      .truncate()
                      .child(title),
                  )
                  .when(Boolean(subLine), (el) =>
                    el.child(div().text_size(10.5).text_color(t.dim).truncate().child(subLine)),
                  ),
              ),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                div()
                  .text_size(15)
                  .font_semibold()
                  .text_color(snap ? barColor : t.dim)
                  .child(snap ? snap.summary : isLoad ? "…" : "—"),
              )
              .when(Boolean(launchBtn && snap), (el) => el.child(launchBtn))
              .child(
                div()
                  .id(`refresh-entry-${entry.key}`)
                  .size(22)
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(5)
                  .border(1)
                  .border_color(t.border)
                  .bg(t.raised)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_mouse_down("left", stop)
                  .on_click((_e, cx) => this.refreshEntry(entry, cx))
                  .child(
                    isLoad
                      ? svg("mods/ai-usage-monitor/icons/refresh.svg")
                          .size(11)
                          .text_color(t.accent)
                          .spin(900)
                      : svg("mods/ai-usage-monitor/icons/refresh.svg")
                          .size(11)
                          .text_color(t.muted),
                  ),
              ),
          ),
      )
      .when(Boolean(err), (el) =>
        el.child(div().text_size(11).text_color(t.blocked).child(err)),
      )
      .when(!snap && isLoad, (el) =>
        el.child(
          div()
            .text_size(11.5)
            .text_color(t.muted)
            .child(`Fetching ${provider.shortName} on ${entry.machine || "this computer"}…`),
        ),
      )
      .when(Boolean(snap), (el) =>
        el
          .child(
            v_flex()
              .gap(10)
              .children(
                snap.groups.map((g) =>
                  v_flex()
                    .id(`acct-grp-${entry.key}-${g.id}`)
                    .gap(8)
                    .when(snap.groups.length > 1, (el2) =>
                      el2.child(
                        div()
                          .text_size(11.5)
                          .font_semibold()
                          .text_color(t.muted)
                          .child(g.name),
                      ),
                    )
                    .children(
                      g.buckets.map((b) => this.renderBucket(t, `${entry.key}-${g.id}`, b)),
                    ),
                ),
              ),
          )
          .when(Boolean(pace), (el2) =>
            el2.child(
              div()
                .text_size(10.5)
                .text_color(pace.willDepleteBeforeReset ? t.working : t.dim)
                .child(pace.label),
            ),
          )
          .child(this.renderSparkline(t, entry.key, historyMap[entry.key], frac)),
      );
  }

  renderProviderBody(t, provider, machinesList, entries, snapshots, errors) {
    const stop = (_e, cx) => cx.stop_propagation();
    const prefs = this.readPrefs();
    const multiMachine = machinesList.length > 1;
    const historyMap = this.readHistory();
    const suggestion = findSwitchSuggestion(
      this.allLiveItems(machinesList, snapshots),
      prefs.alertThreshold,
    );

    if (entries.length > 1) {
      const liveEntries = entries.filter((e) => Boolean(snapshots[e.key]));
      const visibleEntries = entries.filter((e) => {
        if (snapshots[e.key] || this.loading[e.key]) return true;
        if (!e.isDefault) return true;
        return liveEntries.length === 0;
      });

      const liveSnaps = liveEntries.map((e) => snapshots[e.key]);
      const sum = liveSnaps.length > 0 ? summarizeMulti(liveSnaps) : null;
      const bestVal = sum ? formatPercent(sum.maxFrac) : "—";
      const bestColor = sum ? healthColor(t, sum.maxFrac) : t.dim;
      const resetVal = sum?.soonestReset
        ? formatDuration(sum.soonestReset - this.now)
        : liveSnaps.length > 0
          ? "None"
          : "—";
      const resetSub = sum?.soonestReset
        ? `At ${formatResetClock(sum.soonestReset, this.now)}`
        : liveSnaps.length > 0
          ? "All windows fresh"
          : "";

      return v_flex()
        .gap(12)
        .when(Boolean(suggestion && suggestion.low.provider.id === provider.id), (el) =>
          el.child(this.renderSwitchBanner(t, suggestion, multiMachine)),
        )
        .child(
          h_flex()
            .gap(8)
            .child(
              this.renderStatCard(
                t,
                "stat-accounts",
                "ACCOUNTS",
                `${liveSnaps.length}/${visibleEntries.length}`,
                multiMachine ? "Across machines" : "Configured profiles",
                t.foreground,
              ),
            )
            .child(
              this.renderStatCard(
                t,
                "stat-best",
                "BEST AVAILABLE",
                bestVal,
                sum && liveSnaps.length > 1 ? `Range ${sum.text}` : "Highest remaining",
                bestColor,
              ),
            )
            .child(
              this.renderStatCard(
                t,
                "stat-reset",
                "NEXT RESET",
                resetVal,
                resetSub,
                t.foreground,
              ),
            ),
        )
        .child(
          v_flex()
            .gap(10)
            .children(
              visibleEntries.map((entry) =>
                this.renderAccountCard(
                  t,
                  provider,
                  entry,
                  snapshots[entry.key] || null,
                  errors[entry.key] || null,
                  Boolean(this.loading[entry.key]),
                  multiMachine,
                  historyMap,
                ),
              ),
            ),
        );
    }

    // Single-account view
    const entry = entries[0];
    const machine = entry.machine;
    const snapshot = snapshots[entry.key] || null;
    const isLoading = Boolean(this.loading[entry.key]);
    const error = errors[entry.key] || null;

    const lowest = snapshot ? formatPercent(snapshot.lowestRemaining) : "—";
    const lowestColor = snapshot ? healthColor(t, snapshot.lowestRemaining) : t.dim;
    const midLabel = snapshot?.credits?.label || "PLAN";
    const midVal =
      snapshot?.credits?.display ??
      (snapshot?.credits?.remaining !== undefined ? String(snapshot.credits.remaining) : "—");
    const midSub = snapshot?.credits?.sub || provider.subtitle;
    const nextResetVal = snapshot?.nextResetMs
      ? formatDuration(snapshot.nextResetMs - this.now)
      : snapshot
        ? "None"
        : "—";
    const nextResetSub = snapshot?.nextResetMs
      ? `At ${formatResetClock(snapshot.nextResetMs, this.now)}`
      : snapshot
        ? "All windows fresh"
        : "";
    const accountText = formatAccountSummary(snapshot?.account);
    const launchBtn = this.renderLaunchButton(
      t,
      `launch-single-${entry.key}`,
      provider,
      entry,
      `Launch ${provider.shortName}`,
    );

    return v_flex()
      .gap(12)
      .when(Boolean(suggestion && suggestion.low.entry.key === entry.key), (el) =>
        el.child(this.renderSwitchBanner(t, suggestion, multiMachine)),
      )
      .when(Boolean(error), (el) =>
        el.child(
          h_flex()
            .p(10)
            .gap(10)
            .items_center()
            .justify_between()
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(t.blocked)
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(2)
                .child(
                  div()
                    .text_size(11.5)
                    .font_semibold()
                    .text_color(t.blocked)
                    .child(`Could not refresh ${provider.name} on ${machine || "this computer"}`),
                )
                .child(div().text_size(11).text_color(t.muted).child(error)),
            )
            .child(
              div()
                .id("retry-btn")
                .px(8)
                .py(4)
                .rounded(6)
                .bg(t.raised)
                .border(1)
                .border_color(t.border)
                .text_size(11)
                .text_color(t.foreground)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => this.refreshEntry(entry, cx))
                .child("Retry"),
            ),
        ),
      )
      .when(!snapshot && isLoading, (el) =>
        el.child(
          h_flex()
            .p(18)
            .gap(10)
            .items_center()
            .justify_center()
            .rounded(10)
            .bg(t.surface)
            .border(1)
            .border_color(t.border)
            .child(
              svg("mods/ai-usage-monitor/icons/refresh.svg")
                .size(15)
                .text_color(t.accent)
                .spin(900),
            )
            .child(
              div()
                .text_size(12.5)
                .text_color(t.muted)
                .child(`Fetching ${provider.name} usage on ${machine || "this computer"}…`),
            ),
        ),
      )
      .when(Boolean(snapshot), (el) =>
        el
          .child(
            h_flex()
              .px(10)
              .py(6)
              .items_center()
              .justify_between()
              .gap(8)
              .rounded(7)
              .bg(t.surface)
              .border(1)
              .border_color(t.border)
              .text_size(11)
              .child(
                div()
                  .text_color(t.muted)
                  .truncate()
                  .child(
                    [entry.label, accountText].filter(Boolean).join(" · ") ||
                      `${provider.name} · ${machine || "This computer"}`,
                  ),
              )
              .when(Boolean(launchBtn), (el2) => el2.child(launchBtn)),
          )
          .child(
            h_flex()
              .gap(8)
              .child(
                this.renderStatCard(
                  t,
                  "stat-lowest",
                  "LOWEST QUOTA",
                  lowest,
                  "Across active pools",
                  lowestColor,
                ),
              )
              .child(
                this.renderStatCard(
                  t,
                  "stat-credits",
                  midLabel,
                  midVal,
                  midSub,
                  t.foreground,
                ),
              )
              .child(
                this.renderStatCard(
                  t,
                  "stat-reset",
                  "NEXT RESET",
                  nextResetVal,
                  nextResetSub,
                  t.foreground,
                ),
              ),
          )
          .child(
            v_flex()
              .gap(10)
              .children(snapshot.groups.map((g) => this.renderGroupCard(t, entry.key, g))),
          )
          .child(this.renderSparkline(t, entry.key, historyMap[entry.key], snapshot.lowestRemaining))
          .when(Boolean(snapshot.note), (el2) =>
            el2.child(
              v_flex()
                .p(10)
                .gap(6)
                .rounded(8)
                .bg(t.surface)
                .border(1)
                .border_color(t.border)
                .child(
                  h_flex()
                    .id("toggle-note")
                    .items_center()
                    .justify_between()
                    .cursor_pointer()
                    .on_mouse_down("left", stop)
                    .on_click((_e, cx) => {
                      this.showInfo = !this.showInfo;
                      cx.notify();
                    })
                    .child(
                      div()
                        .text_size(11.5)
                        .font_medium()
                        .text_color(t.muted)
                        .child(`How ${provider.name} quota works`),
                    )
                    .child(
                      div()
                        .text_size(11)
                        .text_color(t.dim)
                        .child(this.showInfo ? "Hide" : "Show"),
                    ),
                )
                .when(this.showInfo, (el3) =>
                  el3.child(div().text_size(11).text_color(t.dim).child(snapshot.note)),
                ),
            ),
          ),
      );
  }

  render(cx) {
    const t = theme();
    const snapshots = this.readSnapshots();
    const errors = this.readErrors();

    if (this.isBarMode()) {
      return this.renderBar(t, this.activeSpaceMachine(), snapshots);
    }

    const machinesList = this.targetMachines();
    const isAll = this.selectedId === "all";
    const provider = isAll ? null : getProvider(this.selectedId);
    const entries = isAll ? [] : this.entriesForProvider(provider.id, machinesList);
    const isPanel = this.isPanelMode();

    const bodyEl = this.showSettings
      ? this.renderSettingsBody(t)
      : isAll
        ? this.renderOverviewBody(t, machinesList, snapshots)
        : this.renderProviderBody(t, provider, machinesList, entries, snapshots, errors);

    const footerLeft = this.showSettings
      ? `Saves to ~/.config/herdr-app/${ACCOUNTS_FILENAME}`
      : isAll
        ? "All providers overview"
        : provider.commandHint || "";

    const visibleCount = this.visibleProviders().length;

    return v_flex()
      .id("ai-usage-monitor-root")
      .track_focus(this.handle)
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => this.onKeyDown(e, cx))
      .size_full()
      .min_h(0)
      .when(isPanel, (el) => el.rounded(10).overflow_hidden().border_1().border_color(t.border))
      .bg(t.background)
      .text_color(t.foreground)
      .child(this.renderHeader(t, machinesList, snapshots))
      .child(this.renderProviderTabs(t, machinesList, snapshots))
      .when(this.showProviderPicker, (el) => el.child(this.renderProviderPicker(t)))
      .child(
        v_flex()
          .id("ai-usage-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(12)
          .child(bodyEl),
      )
      .child(
        h_flex()
          .px(12)
          .py(7)
          .items_center()
          .justify_between()
          .bg(t.chrome)
          .border_t(1)
          .border_color(t.border)
          .text_size(10.5)
          .text_color(t.dim)
          .child(div().truncate().child(footerLeft))
          .child(
            div()
              .flex_none()
              .child(visibleCount > 0 ? `0 all · 1-${visibleCount} tabs · r refresh` : "0 all · r refresh"),
          ),
      );
  }
}
