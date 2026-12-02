// In-panel Profiles Manager, Visible Providers, Bottom-Bar Style/Lane, Alerts & Budget ROI settings.
import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { PROVIDERS, getProvider } from "../providers/index.js";
import { ACCOUNTS_FILENAME } from "../providers/accounts.js";
import { LOCAL_BASELINE_OPTIONS } from "../providers/localLlmSavings.js";

export const ALERT_THRESHOLDS = [0, 0.1, 0.2, 0.3];
export const BAR_DENSITIES = ["minimal", "compact", "detailed"];
export const BAR_WINDOWS = [
  { id: "min", label: "Lowest" },
  { id: "5h", label: "5h" },
  { id: "weekly", label: "7d" },
];
export const MONTHLY_BUDGET_PRESETS = [0, 20, 100, 200];

export function renderProviderPicker(view, t) {
  const stop = (_e, cx) => cx.stop_propagation();
  const visibleIds = new Set(view.visibleProviders().map((p) => p.id));
  const lockedByProfile = new Set(
    view
      .readCustomAccounts()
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
              view.showProviderPicker = false;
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
              .on_click((_e, cx) => view.toggleProviderVisibility(p.id, cx))
              .child(on ? "✓" : "+")
              .child(p.shortName)
              .when(hasProfile && on, (el) =>
                el.child(div().text_size(9.5).text_color(t.dim).child("(profile)")),
              );
          }),
        ),
    );
}

export function renderSettingsView(view, t) {
  const stop = (_e, cx) => cx.stop_propagation();
  const prefs = view.readPrefs();
  const visibleIds = new Set(view.visibleProviders().map((p) => p.id));
  const { allAccounts, error: configError } = view.readCustomAccountsState();
  const machineOptions = ["local", ...view.availableMachines(), "*"];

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
            .child(div().text_size(10).text_color(t.dim).child("Also via + in tab bar")),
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
                  .on_click((_e, cx) => view.toggleProviderVisibility(p.id, cx))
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
            .child("Bar, Alerts & ROI"),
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
                        view.updatePrefs({ barDensity: mode });
                        view.syncBarLayout();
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
            .child(div().text_size(11.5).text_color(t.muted).child("Bottom bar window"))
            .child(
              h_flex()
                .gap(5)
                .children(
                  BAR_WINDOWS.map((w) => {
                    const active = prefs.barWindow === w.id;
                    return div()
                      .id(`bar-win-${w.id}`)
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
                        view.updatePrefs({ barWindow: w.id });
                        view.syncBarLayout();
                        cx.notify();
                      })
                      .child(w.label);
                  }),
                ),
            ),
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
                        view.updatePrefs({ alertThreshold: val });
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
            .child(div().text_size(11.5).text_color(t.muted).child("Monthly plan / ROI target"))
            .child(
              h_flex()
                .gap(5)
                .children(
                  MONTHLY_BUDGET_PRESETS.map((val) => {
                    const active = prefs.monthlyBudgetUsd === val;
                    return div()
                      .id(`budget-${val}`)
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
                        view.updatePrefs({ monthlyBudgetUsd: val });
                        cx.notify();
                      })
                      .child(val === 0 ? "Off" : `$${val}`);
                  }),
                ),
            ),
        )
        .child(
          h_flex()
            .items_center()
            .justify_between()
            .gap(8)
            .child(div().text_size(11.5).text_color(t.muted).child("Local LLM comparison"))
            .child(
              h_flex()
                .gap(4)
                .children(
                  LOCAL_BASELINE_OPTIONS.map((opt) => {
                    const active = (prefs.localLlmBaseline || "auto") === opt.id;
                    return div()
                      .id(`llm-base-${opt.id}`)
                      .px(7)
                      .h(24)
                      .flex()
                      .items_center()
                      .rounded(6)
                      .border(1)
                      .border_color(active ? t.accent : t.border)
                      .bg(active ? t.selected : t.background)
                      .text_size(10.5)
                      .text_color(active ? t.foreground : t.muted)
                      .cursor_pointer()
                      .hover((s) => s.bg(active ? t.selected : t.hover))
                      .on_mouse_down("left", stop)
                      .on_click((_e, cx) => {
                        view.updatePrefs({ localLlmBaseline: opt.id });
                        cx.notify();
                      })
                      .child(opt.label);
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
                  view.updatePrefs({ alertSound: !prefs.alertSound });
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
            .child(div().text_size(10).text_color(t.dim).child(ACCOUNTS_FILENAME)),
        )
        .child(
          h_flex()
            .gap(5)
            .flex_wrap()
            .children(
              PROVIDERS.map((p) => {
                const sel = view.draftProvider === p.id;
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
                    view.draftProvider = p.id;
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
                    const sel = view.draftMachine === m;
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
                        view.draftMachine = m;
                        cx.notify();
                      })
                      .child(m === "*" ? "all hosts" : m);
                  }),
                ),
            ),
        )
        .child(
          Input.new(view.profileLabelInput)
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
              Input.new(view.profileDirInput)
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
                .on_click((_e, cx) => view.pickProfileFolder(cx))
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
                .text_color(view.profileErrorMsg ? t.blocked : t.done)
                .truncate()
                .child(view.profileErrorMsg || view.profileStatusMsg || ""),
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
                .on_click((_e, cx) => view.addDraftProfile(cx))
                .child(view.savingProfile ? "Saving…" : "Save Profile"),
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
            .child(div().text_size(10).text_color(t.dim).child("~/.config/herdr-app")),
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
                      div().text_size(10).text_color(t.dim).truncate().child(acc.configDir),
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
                      .on_click((_e, cx) => view.toggleProfileEnabled(cx, idx))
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
                      .on_click((_e, cx) => view.deleteProfileAt(cx, idx))
                      .child("×"),
                  ),
              );
          }),
        ),
    );
}
