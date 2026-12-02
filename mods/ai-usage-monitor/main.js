import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, HoverCard } from "gpui-base";
import {
  exec,
  home,
  readTextFile,
  spaces,
  machines,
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
import {
  clampFraction,
  formatPercent,
  formatDuration,
  formatResetClock,
  formatRelativeAge,
  formatAccountSummary,
  healthColor,
  windowLabel,
} from "./format.js";

const SHARED_SNAPSHOTS_KEY = "ai-usage-monitor.snapshots.v3";
const SHARED_PREFS_KEY = "ai-usage-monitor.prefs.v3";
const SHARED_ERRORS_KEY = "ai-usage-monitor.errors.v3";
const AUTO_POLL_MS = 5 * 60 * 1000;
const CLOCK_TICK_MS = 60 * 1000;

function readSharedObject(key, fallback = {}) {
  try {
    const val = shared(key);
    return val && typeof val === "object" && !Array.isArray(val) ? val : fallback;
  } catch {
    return fallback;
  }
}

function cacheKey(machine, providerId) {
  return `${machine || "local"}::${providerId}`;
}

function buildCheckFixtures(now) {
  return {
    [cacheKey(null, "antigravity")]: {
      providerId: "antigravity",
      machine: null,
      account: null,
      fetchedAt: now,
      lowestRemaining: 0.95,
      nextResetMs: now + 4 * 3600 * 1000,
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
            { id: "gemini-5h", name: "5-Hour Window", window: "5h", remainingFraction: 0.95, resetMs: now + 4 * 3600 * 1000 },
            { id: "gemini-weekly", name: "Weekly Window", window: "weekly", remainingFraction: 0.98, resetMs: now + 6 * 86400 * 1000 },
          ],
        },
      ],
    },
    [cacheKey(null, "claude")]: {
      providerId: "claude",
      machine: null,
      account: { email: "user@example.com", plan: "Max 5x" },
      fetchedAt: now,
      lowestRemaining: 0.97,
      nextResetMs: now + 2 * 3600 * 1000,
      summary: "97%",
      credits: { label: "PLAN & EXTRA", display: "Max 5x", sub: "Extra usage off" },
      groups: [
        {
          id: "claude-subscription",
          name: "Claude Subscription",
          lowestRemaining: 0.97,
          buckets: [
            { id: "five-hour", name: "5-Hour Session Window", window: "5h", remainingFraction: 0.97, resetMs: now + 2 * 3600 * 1000 },
            { id: "seven-day", name: "7-Day Weekly Window", window: "weekly", remainingFraction: 1.0, resetMs: now + 6 * 86400 * 1000 },
          ],
        },
      ],
    },
    [cacheKey(null, "grok")]: {
      providerId: "grok",
      machine: null,
      account: { email: "user@example.com", plan: "Free" },
      fetchedAt: now,
      lowestRemaining: 0.975,
      nextResetMs: now + 10 * 86400 * 1000,
      summary: "98%",
      credits: { label: "PLAN & PAYG", display: "Free", sub: "Pay-as-you-go off" },
      groups: [
        {
          id: "grok-plan",
          name: "Free Plan",
          lowestRemaining: 0.975,
          buckets: [
            { id: "grok-primary", name: "Plan Usage Limit", window: "plan", remainingFraction: 0.975, resetMs: now + 10 * 86400 * 1000 },
          ],
        },
      ],
    },
    [cacheKey(null, "codex")]: {
      providerId: "codex",
      machine: null,
      account: { email: "user@example.com", plan: "Plus" },
      fetchedAt: now,
      lowestRemaining: 0.99,
      nextResetMs: now + 4 * 3600 * 1000,
      summary: "99%",
      credits: { label: "RESET CREDITS", display: "2", sub: "Plus · Free full resets" },
      groups: [
        {
          id: "codex",
          name: "Codex",
          lowestRemaining: 0.99,
          buckets: [
            { id: "codex-primary", name: "5-Hour Window", window: "5h", remainingFraction: 0.99, resetMs: now + 4 * 3600 * 1000 },
            { id: "codex-secondary", name: "Weekly Window", window: "weekly", remainingFraction: 0.99, resetMs: now + 6 * 86400 * 1000 },
          ],
        },
      ],
    },
  };
}

export default class AIUsageMonitor extends View {
  init(initialProps, cx) {
    this.handle = cx.focus_handle();
    this.isBar = initialProps?.mode === "bar";
    const prefs = this.readPrefs();
    this.selectedId = initialProps?.provider || prefs.selectedId || "antigravity";
    this.localMachineOverride = initialProps?.machine ?? null;
    this.showInfo = false;
    this.loading = {};
    this.lastPollAt = {};
    this.now = Date.now();
    this.checkSnapshots = null;

    if (checking()) {
      this.checkSnapshots = buildCheckFixtures(this.now);
      return;
    }

    // Receive keyboard focus & custom commands from Herdr.
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus" && !this.isBar) {
          this.handle.focus();
        } else if (cmd === "refresh") {
          this.refreshAll(cx, true);
        }
        cx.notify();
      }
    });

    // Tick once a minute for relative timestamps and gentle 5-minute background refresh.
    cx.timer.every(CLOCK_TICK_MS, (cx) => {
      if (window()?.visible === false) return;
      this.now = Date.now();
      const currentPrefs = this.readPrefs();
      if (currentPrefs.autoRefresh !== false) {
        this.refreshAll(cx, false);
        return;
      }
      cx.notify();
    });

    // Initial sync for any stale or uncached providers.
    this.refreshAll(cx, false);
  }

  readPrefs() {
    const raw = readSharedObject(SHARED_PREFS_KEY, {});
    return {
      selectedId: raw.selectedId || "antigravity",
      machineMode: raw.machineMode || "auto",
      autoRefresh: raw.autoRefresh !== false,
    };
  }

  updatePrefs(patch) {
    const next = { ...this.readPrefs(), ...patch };
    setShared(SHARED_PREFS_KEY, next);
  }

  readSnapshots() {
    if (this.checkSnapshots) return this.checkSnapshots;
    return readSharedObject(SHARED_SNAPSHOTS_KEY, {});
  }

  writeSnapshot(key, snapshot) {
    const prev = readSharedObject(SHARED_SNAPSHOTS_KEY, {});
    setShared(SHARED_SNAPSHOTS_KEY, { ...prev, [key]: snapshot });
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

  availableMachines() {
    const names = [];
    for (const m of machines()) {
      if (m.name && !names.includes(m.name)) names.push(m.name);
    }
    for (const s of spaces()) {
      if (s.machine && !names.includes(s.machine)) names.push(s.machine);
    }
    return names;
  }

  machineMode() {
    if (this.localMachineOverride) return this.localMachineOverride;
    return this.readPrefs().machineMode || "auto";
  }

  targetMachine() {
    const mode = this.machineMode();
    if (mode === "local") return null;
    if (mode && mode !== "auto") return mode;
    const activeSpace = spaces().find((s) => s.active);
    if (activeSpace) return activeSpace.machine ?? null;
    const remote = this.availableMachines();
    return remote.length === 1 ? remote[0] : null;
  }

  machineLabel(machine) {
    const host = machine || "local";
    return this.machineMode() === "auto" ? `auto · ${host}` : host;
  }

  cycleMachine(cx) {
    const remotes = this.availableMachines();
    const modes = ["auto", "local", ...remotes];
    const currentIdx = modes.indexOf(this.machineMode());
    const nextMode = modes[(currentIdx + 1) % modes.length];
    this.localMachineOverride = null;
    this.updatePrefs({ machineMode: nextMode });
    this.refreshAll(cx, false);
    cx.notify();
  }

  selectProvider(id, cx) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.updatePrefs({ selectedId: id });
    const key = cacheKey(this.targetMachine(), id);
    const snap = this.readSnapshots()[key];
    const stale = !snap || Date.now() - (snap.fetchedAt || 0) >= AUTO_POLL_MS;
    if (stale) this.refreshProvider(id, cx);
    cx.notify();
  }

  toggleAutoRefresh(cx) {
    const curr = this.readPrefs().autoRefresh !== false;
    this.updatePrefs({ autoRefresh: !curr });
    cx.notify();
  }

  refreshAll(cx, force = false) {
    const machine = this.targetMachine();
    const snaps = this.readSnapshots();
    const now = Date.now();
    for (const p of PROVIDERS) {
      if (!p.implemented) continue;
      const key = cacheKey(machine, p.id);
      if (this.loading[key]) continue;
      const snap = snaps[key];
      const last = Math.max(this.lastPollAt[key] || 0, snap?.fetchedAt || 0);
      if (force || !snap || now - last >= AUTO_POLL_MS) {
        this.refreshProvider(p.id, cx);
      }
    }
  }

  refreshProvider(id, cx) {
    const provider = getProvider(id);
    const machine = this.targetMachine();
    const key = cacheKey(machine, id);
    if (!provider.implemented || this.loading[key]) return;

    this.loading[key] = true;
    this.lastPollAt[key] = Date.now();
    this.writeError(key, null);
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const snapshot = await provider.fetch({ exec, home, readTextFile, machine });
        this.now = Date.now();
        this.writeSnapshot(key, snapshot);
        this.writeError(key, null);
      } catch (err) {
        this.writeError(key, err?.message || String(err));
      } finally {
        this.loading[key] = false;
        cx.notify();
      }
    });
  }

  openFullWindow(providerId) {
    openOverlay({
      mod: "ai-usage-monitor",
      kind: "window",
      key: "ai-usage-monitor",
      width: 490,
      height: 600,
      props: providerId ? { provider: providerId } : undefined,
    });
  }

  openSplitPane(providerId) {
    run("pane.split", {
      direction: "right",
      mod: "ai-usage-monitor",
      props: providerId ? { provider: providerId } : undefined,
    });
  }

  onKeyDown(e, cx) {
    if (e.key === "escape" && props()?.overlay) {
      closeOverlay(props().overlay);
      return;
    }
    if (e.key === "r" && e.modifiers?.shift && !e.modifiers?.cmd && !e.modifiers?.ctrl) {
      this.refreshAll(cx, true);
      return;
    }
    if (e.key === "r" && !e.modifiers?.cmd && !e.modifiers?.ctrl) {
      this.refreshProvider(this.selectedId, cx);
      return;
    }
    const idx = Number(e.key) - 1;
    if (Number.isInteger(idx) && idx >= 0 && idx < PROVIDERS.length) {
      this.selectProvider(PROVIDERS[idx].id, cx);
    }
  }

  // ---------------------------------------------------------------------------
  // Compact Bottom Bar Glimpse + Native HoverCard (`props().mode === "bar"`)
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

  renderHoverCardContent(t, machine, snapshots, errors) {
    const stop = (_e, cx) => cx.stop_propagation();
    const hasRemotes = this.availableMachines().length > 0;
    const anyLoading = PROVIDERS.some((p) => this.loading[cacheKey(machine, p.id)]);

    return v_flex()
      .w(360)
      .p(12)
      .gap(10)
      .rounded(10)
      .bg(t.popover)
      .border(1)
      .border_color(t.border)
      .shadow_lg()
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                svg("mods/ai-usage-monitor/icons/gauge.svg")
                  .size(14)
                  .text_color(t.accent),
              )
              .child(div().text_size(12.5).font_semibold().child("AI Usage")),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .when(hasRemotes, (el) =>
                el.child(
                  div()
                    .id("bar-cycle-machine")
                    .px(7)
                    .h(22)
                    .flex()
                    .items_center()
                    .rounded(5)
                    .border(1)
                    .border_color(t.border)
                    .bg(t.surface)
                    .text_size(10.5)
                    .text_color(t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_mouse_down("left", stop)
                    .on_click((_e, cx) => this.cycleMachine(cx))
                    .child(this.machineLabel(machine)),
                ),
              )
              .child(
                h_flex()
                  .id("bar-refresh-all")
                  .px(7)
                  .h(22)
                  .gap(4)
                  .items_center()
                  .rounded(5)
                  .border(1)
                  .border_color(t.border)
                  .bg(t.raised)
                  .text_size(10.5)
                  .text_color(anyLoading ? t.dim : t.foreground)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_mouse_down("left", stop)
                  .on_click((_e, cx) => this.refreshAll(cx, true))
                  .child(
                    anyLoading
                      ? svg("mods/ai-usage-monitor/icons/refresh.svg")
                          .size(11)
                          .text_color(t.accent)
                          .spin(900)
                      : svg("mods/ai-usage-monitor/icons/refresh.svg")
                          .size(11)
                          .text_color(t.muted),
                  )
                  .child(anyLoading ? "Sync" : "Refresh"),
              ),
          ),
      )
      .child(
        v_flex()
          .gap(6)
          .children(
            PROVIDERS.map((p) => {
              const key = cacheKey(machine, p.id);
              const snap = snapshots[key];
              const err = errors[key];
              const isLoad = Boolean(this.loading[key]);
              const frac = snap ? clampFraction(snap.lowestRemaining) : 0;
              const pctNum = snap ? Math.round(frac * 100) : 0;
              const barColor = snap ? healthColor(t, frac) : t.dim;
              const acctText = snap?.account?.plan || snap?.account?.email || p.subtitle;
              const resetText = snap?.nextResetMs
                ? `Resets ${formatDuration(snap.nextResetMs - this.now)}`
                : snap
                  ? "Fresh"
                  : isLoad
                    ? "Syncing…"
                    : err
                      ? "Unavailable"
                      : "Not synced";

              return v_flex()
                .id(`hover-row-${p.id}`)
                .p(8)
                .gap(5)
                .rounded(8)
                .bg(t.surface)
                .border(1)
                .border_color(t.border)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).border_color(t.accent))
                .on_mouse_down("left", stop)
                .on_click(() => this.openFullWindow(p.id))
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
                        .child(div().size(6).rounded_full().flex_none().bg(barColor))
                        .child(
                          div()
                            .text_size(12)
                            .font_semibold()
                            .text_color(t.foreground)
                            .child(p.shortName),
                        )
                        .when(Boolean(acctText), (el) =>
                          el.child(
                            div()
                              .text_size(10.5)
                              .text_color(t.dim)
                              .truncate()
                              .child(acctText),
                          ),
                        ),
                    )
                    .child(
                      div()
                        .text_size(12)
                        .font_semibold()
                        .text_color(snap ? barColor : t.dim)
                        .child(snap ? snap.summary : isLoad ? "…" : "—"),
                    ),
                )
                .when(Boolean(snap), (el) =>
                  el
                    .child(
                      h_flex()
                        .w_full()
                        .h(4)
                        .rounded_full()
                        .bg(t.border)
                        .overflow_hidden()
                        .when(pctNum > 0, (el2) =>
                          el2.child(div().h_full().w(`${pctNum}%`).rounded_full().bg(barColor)),
                        ),
                    )
                    .child(
                      h_flex()
                        .items_center()
                        .justify_between()
                        .gap(8)
                        .text_size(10)
                        .text_color(t.muted)
                        .child(div().truncate().child(this.compactBucketLine(snap)))
                        .child(div().flex_none().text_color(t.dim).child(resetText)),
                    ),
                )
                .when(!snap && Boolean(err), (el) =>
                  el.child(
                    div()
                      .text_size(10)
                      .text_color(t.dim)
                      .truncate()
                      .child(err),
                  ),
                );
            }),
          ),
      )
      .child(
        h_flex()
          .pt(2)
          .items_center()
          .justify_between()
          .gap(8)
          .text_size(10.5)
          .text_color(t.dim)
          .child("Click a provider for full view")
          .child(
            div()
              .id("bar-open-split")
              .px(7)
              .py(3)
              .rounded(5)
              .bg(t.surface)
              .border(1)
              .border_color(t.border)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click(() => this.openSplitPane(this.selectedId))
              .child("Split Pane"),
          ),
      );
  }

  renderBar(t, machine, snapshots, errors) {
    const stop = (_e, cx) => cx.stop_propagation();

    const trigger = h_flex()
      .id("ai-usage-bar-trigger")
      .h_full()
      .px(8)
      .gap(4)
      .items_center()
      .justify_end()
      .children(
        PROVIDERS.map((p) => {
          const key = cacheKey(machine, p.id);
          const snap = snapshots[key];
          const isLoad = Boolean(this.loading[key]);
          const dotColor = snap
            ? healthColor(t, snap.lowestRemaining)
            : isLoad
              ? t.accent
              : t.dim;
          const valColor = snap
            ? snap.lowestRemaining <= 0.4
              ? healthColor(t, snap.lowestRemaining)
              : t.foreground
            : t.dim;
          const valText = snap ? snap.summary : isLoad ? "…" : "—";

          return h_flex()
            .id(`bar-pill-${p.id}`)
            .h(20)
            .px(6)
            .gap(4)
            .items_center()
            .rounded(5)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stop)
            .on_click(() => this.openFullWindow(p.id))
            .child(div().size(5).rounded_full().bg(dotColor))
            .child(div().text_size(10.5).text_color(t.dim).child(p.code))
            .child(div().text_size(11).font_medium().text_color(valColor).child(valText));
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
          .open_delay(160)
          .close_delay(280)
          .trigger(trigger)
          .content(this.renderHoverCardContent(t, machine, snapshots, errors)),
      );
  }

  // ---------------------------------------------------------------------------
  // Full Pane / Floating Window View
  // ---------------------------------------------------------------------------

  renderHeader(t, provider, machine, snapshot, isLoading) {
    const stop = (_e, cx) => cx.stop_propagation();
    const isOverlay = Boolean(props()?.overlay);
    const hasRemotes = this.availableMachines().length > 0;
    const autoOn = this.readPrefs().autoRefresh !== false;
    const anyLoading = PROVIDERS.some((p) => this.loading[cacheKey(machine, p.id)]);
    const statusText = isLoading
      ? `Syncing from ${machine || "this computer"}…`
      : formatRelativeAge(snapshot?.fetchedAt, this.now);

    return h_flex()
      .px(14)
      .py(10)
      .gap(8)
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
                  .text_size(13.5)
                  .font_semibold()
                  .text_color(t.foreground)
                  .truncate()
                  .child("AI Usage Monitor"),
              )
              .child(
                div()
                  .text_size(11)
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
            .px(8)
            .h(24)
            .flex()
            .items_center()
            .rounded(6)
            .border(1)
            .border_color(t.border)
            .bg(t.surface)
            .text_size(11)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => this.cycleMachine(cx))
            .child(this.machineLabel(machine)),
        ),
      )
      .child(
        div()
          .id("toggle-auto")
          .px(8)
          .h(24)
          .flex()
          .items_center()
          .rounded(6)
          .border(1)
          .border_color(autoOn ? t.accent : t.border)
          .bg(autoOn ? t.selected : t.surface)
          .text_size(11)
          .text_color(autoOn ? t.foreground : t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => this.toggleAutoRefresh(cx))
          .child(autoOn ? "Auto 5m" : "Manual"),
      )
      .child(
        h_flex()
          .id("refresh-btn")
          .px(8)
          .h(24)
          .gap(5)
          .items_center()
          .rounded(6)
          .border(1)
          .border_color(t.border)
          .bg(t.raised)
          .text_size(11.5)
          .text_color(anyLoading ? t.dim : t.foreground)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => this.refreshProvider(provider.id, cx))
          .child(
            isLoading
              ? svg("mods/ai-usage-monitor/icons/refresh.svg")
                  .size(12)
                  .text_color(t.accent)
                  .spin(900)
              : svg("mods/ai-usage-monitor/icons/refresh.svg")
                  .size(12)
                  .text_color(t.muted),
          )
          .child(isLoading ? "Syncing" : "Refresh"),
      )
      .when(isOverlay, (el) =>
        el
          .child(
            div()
              .id("pin-pane")
              .px(8)
              .h(24)
              .flex()
              .items_center()
              .rounded(6)
              .border(1)
              .border_color(t.border)
              .bg(t.surface)
              .text_size(11)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click(() => {
                const overlayId = props()?.overlay;
                if (overlayId) closeOverlay(overlayId);
                this.openSplitPane(this.selectedId);
              })
              .child("Dock Pane"),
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
      );
  }

  renderProviderTabs(t, machine, snapshots) {
    const stop = (_e, cx) => cx.stop_propagation();
    return h_flex()
      .px(12)
      .py(8)
      .gap(6)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .children(
        PROVIDERS.map((p) => {
          const active = p.id === this.selectedId;
          const key = cacheKey(machine, p.id);
          const snap = snapshots[key];
          const isLoad = Boolean(this.loading[key]);
          const dotColor = snap
            ? healthColor(t, snap.lowestRemaining)
            : isLoad
              ? t.accent
              : t.dim;
          const badgeText = snap ? snap.summary : isLoad ? "…" : null;

          return h_flex()
            .id(`provider-tab-${p.id}`)
            .h(28)
            .px(10)
            .gap(6)
            .items_center()
            .rounded(7)
            .border(1)
            .border_color(active ? t.accent : t.border)
            .bg(active ? t.selected : t.background)
            .cursor_pointer()
            .hover((s) => s.bg(active ? t.selected : t.hover))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => this.selectProvider(p.id, cx))
            .child(div().size(6).rounded_full().bg(dotColor))
            .child(
              div()
                .text_size(12)
                .font_medium()
                .text_color(active ? t.foreground : t.muted)
                .child(p.shortName),
            )
            .when(Boolean(badgeText), (el) =>
              el.child(
                div()
                  .text_size(10.5)
                  .text_color(t.muted)
                  .child(badgeText),
              ),
            );
        }),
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
      .child(div().text_size(10.5).font_medium().text_color(t.dim).truncate().child(label))
      .child(
        div()
          .text_size(18)
          .font_semibold()
          .text_color(valueColor || t.foreground)
          .truncate()
          .child(value),
      )
      .when(Boolean(sub), (el) =>
        el.child(div().text_size(10.5).text_color(t.muted).truncate().child(sub)),
      );
  }

  renderBucket(t, groupId, bucket) {
    const frac = clampFraction(bucket.remainingFraction);
    const pctNum = Math.round(frac * 100);
    const usedPct = Math.max(0, 100 - pctNum);
    const barColor = healthColor(t, frac);
    const resetText = bucket.resetMs
      ? `Resets in ${formatDuration(bucket.resetMs - this.now)} (${formatResetClock(bucket.resetMs, this.now)})`
      : frac >= 0.999
        ? "Full — rolling window starts on first use"
        : "Reset time pending";

    return v_flex()
      .id(`bucket-${groupId}-${bucket.id}`)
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
          .w_full()
          .h(7)
          .rounded_full()
          .bg(t.border)
          .overflow_hidden()
          .when(pctNum > 0, (el) =>
            el.child(div().h_full().w(`${pctNum}%`).rounded_full().bg(barColor)),
          ),
      )
      .child(div().text_size(11).text_color(t.muted).child(resetText));
  }

  renderGroupCard(t, group) {
    const cleanModels = (group.description || "").replace(/^Models within this group:\s*/i, "");
    return v_flex()
      .id(`group-${group.id}`)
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
          .children(group.buckets.map((b) => this.renderBucket(t, group.id, b))),
      );
  }

  renderBody(t, provider, machine, snapshot, isLoading, error) {
    const stop = (_e, cx) => cx.stop_propagation();
    const lowest = snapshot ? formatPercent(snapshot.lowestRemaining) : "—";
    const lowestColor = snapshot ? healthColor(t, snapshot.lowestRemaining) : t.dim;
    const midLabel = snapshot?.credits?.label || "PLAN";
    const midVal = snapshot?.credits?.display ?? (snapshot?.credits?.remaining !== undefined ? String(snapshot.credits.remaining) : "—");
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

    return v_flex()
      .gap(12)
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
                .on_click((_e, cx) => this.refreshProvider(provider.id, cx))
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
          .when(Boolean(accountText), (el2) =>
            el2.child(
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
                .child(div().text_color(t.muted).truncate().child(accountText))
                .child(
                  div()
                    .flex_none()
                    .text_size(10.5)
                    .text_color(t.dim)
                    .child(machine || "This computer"),
                ),
            ),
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
              .children(snapshot.groups.map((g) => this.renderGroupCard(t, g))),
          )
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
    const machine = this.targetMachine();
    const snapshots = this.readSnapshots();
    const errors = this.readErrors();

    if (this.isBar) {
      return this.renderBar(t, machine, snapshots, errors);
    }

    const provider = getProvider(this.selectedId);
    const key = cacheKey(machine, provider.id);
    const snapshot = snapshots[key] || null;
    const isLoading = Boolean(this.loading[key]);
    const error = errors[key] || null;

    return v_flex()
      .id("ai-usage-monitor-root")
      .track_focus(this.handle)
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => this.onKeyDown(e, cx))
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .child(this.renderHeader(t, provider, machine, snapshot, isLoading))
      .child(this.renderProviderTabs(t, machine, snapshots))
      .child(
        v_flex()
          .id("ai-usage-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(12)
          .child(this.renderBody(t, provider, machine, snapshot, isLoading, error)),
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
          .child(provider.commandHint || "")
          .child("r refresh · R sync all · 1-4 switch"),
      );
  }
}
