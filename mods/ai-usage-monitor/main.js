import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  exec,
  home,
  readTextFile,
  spaces,
  machines,
  theme,
  props,
  run,
  closeOverlay,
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
  healthColor,
  windowLabel,
} from "./format.js";

const CACHE_KEY = "ai-usage-monitor.cache.v2";
const PREFS_KEY = "ai-usage-monitor.prefs.v2";
const AUTO_POLL_MS = 5 * 60 * 1000;
const CLOCK_TICK_MS = 60 * 1000;

function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function cacheKey(machine, providerId) {
  return `${machine || "local"}::${providerId}`;
}

export default class AIUsageMonitor extends View {
  init(initialProps, cx) {
    this.handle = cx.focus_handle();
    const prefs = readJsonStorage(PREFS_KEY, {});
    this.selectedId = initialProps?.provider || prefs.selectedId || "antigravity";
    // "auto" follows the active space's machine; "local" forces this computer; any other string names a remote machine.
    this.machineMode = initialProps?.machine ?? prefs.machineMode ?? "auto";
    this.autoRefresh = prefs.autoRefresh !== false;
    this.showInfo = false;
    this.snapshots = readJsonStorage(CACHE_KEY, {});
    this.loading = {};
    this.errors = {};
    this.lastPollAt = {};
    this.now = Date.now();

    if (checking()) {
      // Populate an in-memory fixture so `herdr-app check` validates the full card/meter render tree.
      this.snapshots[cacheKey(null, "antigravity")] = {
        providerId: "antigravity",
        machine: null,
        fetchedAt: this.now,
        lowestRemaining: 0.95,
        nextResetMs: this.now + 4 * 3600 * 1000,
        summary: "95%",
        note: "Sample quota description for static render check.",
        credits: { label: "AI Credits", remaining: 0, upgradeUrl: null },
        groups: [
          {
            id: "gemini-models",
            name: "Gemini Models",
            description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon",
            lowestRemaining: 0.95,
            buckets: [
              {
                id: "gemini-5h",
                name: "Five Hour Limit Remaining",
                window: "5h",
                remainingFraction: 0.95,
                resetMs: this.now + 4 * 3600 * 1000,
                description: "",
              },
              {
                id: "gemini-weekly",
                name: "Weekly Limit Remaining",
                window: "weekly",
                remainingFraction: 0.98,
                resetMs: this.now + 6 * 86400 * 1000,
                description: "",
              },
            ],
          },
        ],
      };
      return;
    }

    // Receive keyboard focus from pane.go when focusable: true.
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.handle.focus();
        } else if (cmd === "refresh") {
          this.refreshProvider(this.selectedId, cx);
        }
        cx.notify();
      }
    });

    // Tick once a minute so relative reset countdowns and "Updated Xm ago" stay fresh.
    cx.timer.every(CLOCK_TICK_MS, (cx) => {
      if (window()?.visible === false) return;
      this.now = Date.now();
      const provider = getProvider(this.selectedId);
      const machine = this.targetMachine();
      const key = cacheKey(machine, provider.id);
      const last = this.lastPollAt[key] || this.snapshots[key]?.fetchedAt || 0;
      if (
        this.autoRefresh &&
        provider.implemented &&
        !this.loading[key] &&
        this.now - last >= AUTO_POLL_MS
      ) {
        this.refreshProvider(provider.id, cx);
        return;
      }
      cx.notify();
    });

    const initial = getProvider(this.selectedId);
    if (initial.implemented) {
      this.refreshProvider(initial.id, cx);
    }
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

  targetMachine() {
    if (this.machineMode === "local") return null;
    if (this.machineMode && this.machineMode !== "auto") return this.machineMode;
    const activeSpace = spaces().find((s) => s.active);
    if (activeSpace) return activeSpace.machine ?? null;
    const remote = this.availableMachines();
    return remote.length === 1 ? remote[0] : null;
  }

  machineLabel(machine) {
    const host = machine || "local";
    return this.machineMode === "auto" ? `auto · ${host}` : host;
  }

  cycleMachine(cx) {
    const remotes = this.availableMachines();
    const modes = ["auto", "local", ...remotes];
    const currentIdx = modes.indexOf(this.machineMode);
    this.machineMode = modes[(currentIdx + 1) % modes.length];
    this.savePrefs();
    const provider = getProvider(this.selectedId);
    if (provider.implemented) {
      this.refreshProvider(provider.id, cx);
    }
    cx.notify();
  }

  savePrefs() {
    writeJsonStorage(PREFS_KEY, {
      selectedId: this.selectedId,
      machineMode: this.machineMode,
      autoRefresh: this.autoRefresh,
    });
  }

  selectProvider(id, cx) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.savePrefs();
    const provider = getProvider(id);
    const key = cacheKey(this.targetMachine(), id);
    if (provider.implemented && !this.loading[key]) {
      const snap = this.snapshots[key];
      const stale = !snap || Date.now() - (snap.fetchedAt || 0) >= AUTO_POLL_MS;
      if (stale) this.refreshProvider(id, cx);
    }
    cx.notify();
  }

  toggleAutoRefresh(cx) {
    this.autoRefresh = !this.autoRefresh;
    this.savePrefs();
    cx.notify();
  }

  refreshProvider(id, cx) {
    const provider = getProvider(id);
    const machine = this.targetMachine();
    const key = cacheKey(machine, id);
    if (!provider.implemented || this.loading[key]) return;

    this.loading[key] = true;
    this.errors[key] = null;
    this.lastPollAt[key] = Date.now();
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const snapshot = await provider.fetch({ exec, home, readTextFile, machine });
        this.snapshots[key] = snapshot;
        this.errors[key] = null;
        this.now = Date.now();
        writeJsonStorage(CACHE_KEY, this.snapshots);
      } catch (err) {
        this.errors[key] = err?.message || String(err);
      } finally {
        this.loading[key] = false;
        cx.notify();
      }
    });
  }

  onKeyDown(e, cx) {
    if (e.key === "escape" && props()?.overlay) {
      closeOverlay(props().overlay);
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

  renderHeader(t, provider, machine, snapshot, isLoading) {
    const stop = (_e, cx) => cx.stop_propagation();
    const isOverlay = Boolean(props()?.overlay);
    const hasRemotes = this.availableMachines().length > 0;
    const statusText = isLoading
      ? `Syncing from ${machine || "this computer"}…`
      : provider.implemented
        ? formatRelativeAge(snapshot?.fetchedAt, this.now)
        : "Not configured";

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
      .when(provider.implemented, (el) =>
        el
          .child(
            div()
              .id("toggle-auto")
              .px(8)
              .h(24)
              .flex()
              .items_center()
              .rounded(6)
              .border(1)
              .border_color(this.autoRefresh ? t.accent : t.border)
              .bg(this.autoRefresh ? t.selected : t.surface)
              .text_size(11)
              .text_color(this.autoRefresh ? t.foreground : t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => this.toggleAutoRefresh(cx))
              .child(this.autoRefresh ? "Auto 5m" : "Manual"),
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
              .text_color(isLoading ? t.dim : t.foreground)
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
          ),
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
                run("pane.split", { direction: "right", mod: "ai-usage-monitor" });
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

  renderProviderTabs(t, machine) {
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
          const snap = this.snapshots[key];
          const dotColor = p.implemented
            ? snap
              ? healthColor(t, snap.lowestRemaining)
              : t.accent
            : t.dim;
          const badgeText = p.implemented
            ? snap
              ? snap.summary
              : this.loading[key]
                ? "…"
                : null
            : "Soon";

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
                .text_color(active ? t.foreground : p.implemented ? t.muted : t.dim)
                .child(p.shortName),
            )
            .when(Boolean(badgeText), (el) =>
              el.child(
                div()
                  .text_size(10.5)
                  .text_color(p.implemented ? t.muted : t.dim)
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
              .child(
                div()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(`${usedPct}% used`),
              )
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
            el.child(
              div()
                .h_full()
                .w(`${pctNum}%`)
                .rounded_full()
                .bg(barColor),
            ),
          ),
      )
      .child(
        div()
          .text_size(11)
          .text_color(t.muted)
          .child(resetText),
      );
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
            el.child(
              div()
                .text_size(11)
                .text_color(t.dim)
                .child(cleanModels),
            ),
          ),
      )
      .child(
        v_flex()
          .gap(10)
          .children(group.buckets.map((b) => this.renderBucket(t, group.id, b))),
      );
  }

  renderPlannedProvider(t, provider) {
    return v_flex()
      .p(14)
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
              .text_size(14)
              .font_semibold()
              .text_color(t.foreground)
              .child(provider.name),
          )
          .child(
            div()
              .px(8)
              .py(2)
              .rounded_full()
              .bg(t.raised)
              .border(1)
              .border_color(t.border)
              .text_size(10.5)
              .text_color(t.dim)
              .child("Provider slot ready"),
          ),
      )
      .child(
        div()
          .text_size(12)
          .text_color(t.muted)
          .child(provider.plannedNotes || "This provider is scaffolded and ready to connect."),
      )
      .child(
        v_flex()
          .p(10)
          .gap(4)
          .rounded(7)
          .bg(t.background)
          .border(1)
          .border_color(t.border)
          .child(div().text_size(11).font_medium().text_color(t.dim).child("Module file"))
          .child(
            div()
              .text_size(11.5)
              .text_color(t.accent)
              .child(`mods/ai-usage-monitor/providers/${provider.id}.js`),
          ),
      );
  }

  renderBody(t, provider, machine, snapshot, isLoading, error) {
    if (!provider.implemented) {
      return this.renderPlannedProvider(t, provider);
    }

    const stop = (_e, cx) => cx.stop_propagation();
    const lowest = snapshot ? formatPercent(snapshot.lowestRemaining) : "—";
    const lowestColor = snapshot ? healthColor(t, snapshot.lowestRemaining) : t.dim;
    const creditsVal =
      snapshot?.credits !== null && snapshot?.credits !== undefined
        ? String(snapshot.credits.remaining)
        : "—";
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
                    .child(`Could not refresh quota on ${machine || "this computer"}`),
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
                  "AI CREDITS",
                  creditsVal,
                  snapshot.credits?.remaining === 0 ? "Overage pool" : "Available balance",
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
                        .child("How Antigravity quota works"),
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
    const provider = getProvider(this.selectedId);
    const machine = this.targetMachine();
    const key = cacheKey(machine, provider.id);
    const snapshot = this.snapshots[key] || null;
    const isLoading = Boolean(this.loading[key]);
    const error = this.errors[key] || null;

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
      .child(this.renderProviderTabs(t, machine))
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
          .child("r refresh · 1-4 switch"),
      );
  }
}
