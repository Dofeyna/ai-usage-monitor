// Compact left-sidebar view (`props: { mode: "sidebar" }`) designed to dock
// under Herdr's Agents list: one quiet row per live provider with a mini bar,
// remaining %, and reset countdown (or depletion forecast).
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run } from "herdr";
import {
  clampFraction,
  formatDuration,
  formatContextFill,
  groupDepletionForecast,
  healthColor,
  machineName,
} from "../format.js";

export function renderSidebarView(view, t, machine, snapshots) {
  const stop = (_e, cx) => cx.stop_propagation();
  const groups = view.barProviderGroups(machine, snapshots);
  const historyMap = view.readHistory();
  const incidents = view.readIncidentsMap();
  const activeAgentId = view.activeAgentProviderId();
  const openFull = () => {
    const act = view.openPanelAction();
    if (act) run(act.name, act.args);
  };

  // Surface the fullest agent context >= 75% as a single actionable row.
  const spend = view.readAgentSpend();
  let highCtx = null;
  for (const a of view.listAgents()) {
    const s = spend[a.address];
    const ctx = s ? formatContextFill(s.contextTokens, s.contextWindow) : null;
    if (ctx && ctx.pct >= 75 && (!highCtx || ctx.pct > highCtx.ctx.pct)) {
      highCtx = { agent: a, ctx };
    }
  }

  return v_flex()
    .id("ai-usage-sidebar-root")
    .w_full()
    .px(10)
    .py(8)
    .gap(6)
    .bg(t.chrome)
    .border_t(1)
    .border_color(t.border)
    .child(
      h_flex()
        .id("sidebar-header")
        .items_center()
        .justify_between()
        .gap(6)
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click(openFull)
        .child(div().text_size(10).font_semibold().text_color(t.dim).child("AI USAGE"))
        .child(div().text_size(9.5).text_color(t.dim).truncate().child(machineName(machine))),
    )
    .when(groups.length === 0, (el) =>
      el.child(div().text_size(10.5).text_color(t.dim).child("No active providers")),
    )
    .children(
      groups.map((g) => {
        const frac = clampFraction(g.summary.maxFrac);
        const pctNum = Math.round(frac * 100);
        const inc = incidents[g.provider.id];
        const hasInc = Boolean(inc && inc.indicator && inc.indicator !== "none");
        const dotColor = hasInc
          ? inc.indicator === "major" || inc.indicator === "critical"
            ? t.blocked
            : t.working
          : healthColor(t, frac);
        const isActive = g.provider.id === activeAgentId;
        const forecast = groupDepletionForecast(g.live, historyMap, view.now);
        const rightSub = forecast
          ? `out ~${formatDuration(forecast.etaMs)}`
          : g.summary.soonestReset && g.summary.soonestReset > view.now
            ? formatDuration(g.summary.soonestReset - view.now)
            : "";

        return v_flex()
          .id(`sb-prov-${g.provider.id}`)
          .px(6)
          .py(4)
          .gap(3)
          .rounded(6)
          .when(isActive, (el) => el.bg(t.selected))
          .cursor_pointer()
          .hover((s) => s.bg(isActive ? t.selected : t.hover))
          .on_mouse_down("left", stop)
          .on_click(openFull)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .gap(6)
              .child(
                h_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(5)
                  .items_center()
                  .child(div().size(5).rounded_full().flex_none().bg(dotColor))
                  .child(
                    div()
                      .text_size(11)
                      .font_medium()
                      .text_color(isActive ? t.foreground : t.muted)
                      .truncate()
                      .child(g.provider.shortName),
                  ),
              )
              .child(
                h_flex()
                  .flex_none()
                  .gap(5)
                  .items_center()
                  .when(Boolean(rightSub), (el) =>
                    el.child(
                      div()
                        .text_size(9.5)
                        .text_color(forecast ? t.blocked : t.dim)
                        .child(rightSub),
                    ),
                  )
                  .child(
                    div()
                      .text_size(11)
                      .font_semibold()
                      .text_color(dotColor)
                      .child(g.summary.text),
                  ),
              ),
          )
          .child(
            h_flex()
              .w_full()
              .h(3)
              .rounded_full()
              .bg(t.border)
              .overflow_hidden()
              .when(pctNum > 0, (el) =>
                el.child(div().h_full().w(`${pctNum}%`).rounded_full().bg(dotColor)),
              ),
          );
      }),
    )
    .when(Boolean(highCtx), (el) =>
      el.child(
        h_flex()
          .id(`sb-ctx-${highCtx.agent.address}`)
          .px(6)
          .py(4)
          .gap(6)
          .items_center()
          .justify_between()
          .rounded(6)
          .bg(t.surface)
          .border(1)
          .border_color(highCtx.ctx.level === "critical" ? t.blocked : t.working)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click(() => {
            try {
              run("agent.focus", { terminal: highCtx.agent.address });
            } catch {
              // Tab closed.
            }
          })
          .child(
            div()
              .text_size(10)
              .text_color(t.muted)
              .truncate()
              .child(`${highCtx.agent.programName} context`),
          )
          .child(
            div()
              .flex_none()
              .text_size(10)
              .font_semibold()
              .text_color(highCtx.ctx.level === "critical" ? t.blocked : t.working)
              .child(highCtx.ctx.label),
          ),
      ),
    );
}
