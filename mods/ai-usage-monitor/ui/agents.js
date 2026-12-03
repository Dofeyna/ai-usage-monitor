// "Agent tabs" card: each running agent terminal with the tokens and
// API-equivalent cost of its session, and any usage limit it hit (with
// resume-at-reset, resume-now and dismiss).
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run } from "herdr";
import { formatResetClock, formatTokensCompact, machineName } from "../format.js";
import { getProvider } from "../providers/index.js";

function statusColor(t, status, limited) {
  if (limited || status === "blocked") return t.blocked;
  if (status === "working") return t.working;
  if (status === "done") return t.done;
  return t.dim;
}

function smallButton(t, id, label, onClick, { active = false } = {}) {
  return div()
    .id(id)
    .px(7)
    .h(20)
    .flex()
    .items_center()
    .rounded(5)
    .border(1)
    .border_color(active ? t.accent : t.border)
    .bg(active ? t.selected : t.background)
    .text_size(10.5)
    .text_color(active ? t.foreground : t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onClick(cx);
    })
    .child(label);
}

/** Null when there are no agent tabs (for `providerId`, when given). */
export function renderAgentsCard(view, t, { providerId = null } = {}) {
  const list = view.listAgents().filter((a) => !providerId || a.providerId === providerId);
  if (!list.length) return null;
  const spend = view.readAgentSpend();
  const limits = view.readLimits();
  const prefs = view.readPrefs();
  const now = view.now || Date.now();
  const multiMachine = new Set(list.map((a) => a.machine || "")).size > 1;
  const anyReadable = list.some((a) => a.kind);
  const logsOff = anyReadable && list.every((a) => !a.kind || !view.logsAllowed(a.machine));
  const total = list.reduce((sum, a) => sum + (spend[a.address]?.costUsd || 0), 0);

  const rows = list.map((a) => {
    const s = spend[a.address];
    const L = limits[a.address];
    const name = (a.providerId && getProvider(a.providerId)?.shortName) || a.programName;
    const place = [multiMachine ? (a.machine ? machineName(a.machine) : "this computer") : null, a.where].filter(Boolean).join(" · ");
    const right = s
      ? `${formatTokensCompact(s.tokens)} tok · $${s.costUsd.toFixed(2)}`
      : a.kind && view.logsAllowed(a.machine)
        ? "…"
        : "";
    const sub = s ? [s.model, `${s.turns} turn${s.turns === 1 ? "" : "s"}`].filter(Boolean).join(" · ") : null;

    const row = v_flex()
      .id(`agent-row-${a.address}`)
      .px(8)
      .py(6)
      .gap(4)
      .rounded(7)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => {
        try {
          run("agent.focus", { terminal: a.address });
        } catch {
          // The tab closed meanwhile.
        }
      })
      .child(
        h_flex()
          .items_center()
          .gap(7)
          .child(div().size(7).rounded_full().flex_none().bg(statusColor(t, a.status, Boolean(L))))
          .child(div().flex_none().text_size(12).font_medium().text_color(t.foreground).child(name))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(place))
          .when(Boolean(right), (el) =>
            el.child(div().flex_none().text_size(11).text_color(t.muted).child(right)),
          ),
      )
      .when(Boolean(sub) && !L, (el) =>
        el.child(div().pl(14).text_size(10.5).text_color(t.dim).truncate().child(sub)),
      );

    if (!L) return row;
    const when = L.resetAt ? `resets ${formatResetClock(L.resetAt, now)}` : "reset time unknown";
    const state = L.resumedAt
      ? `Resumed ${formatResetClock(L.resumedAt, now)}`
      : L.failed
        ? "Couldn't resume it"
        : L.armed
          ? L.resetAt
            ? `Hit its usage limit · resumes after ${formatResetClock(L.resetAt, now)}`
            : "Hit its usage limit · resumes when its quota is back"
          : `Hit its usage limit · ${when}`;
    return row.child(
      v_flex()
        .pl(14)
        .gap(5)
        .child(div().text_size(10.5).text_color(t.blocked).child(state))
        .child(div().text_size(10).text_color(t.dim).truncate().child(L.line))
        .child(
          h_flex()
            .gap(5)
            .when(!L.resumedAt, (el) =>
              el.child(
                smallButton(
                  t,
                  `agent-arm-${a.address}`,
                  L.armed ? "Resume at reset ✓" : "Resume at reset",
                  (cx) => view.setResumeArmed(a.address, !L.armed, cx),
                  { active: L.armed },
                ),
              ),
            )
            .child(smallButton(t, `agent-now-${a.address}`, "Resume now", (cx) => view.resumeNow(a.address, cx)))
            .child(smallButton(t, `agent-dismiss-${a.address}`, "Dismiss", (cx) => view.dismissLimit(a.address, cx))),
        ),
    );
  });

  return v_flex()
    .id(providerId ? `agents-card-${providerId}` : "agents-card")
    .p(10)
    .gap(4)
    .rounded(9)
    .bg(t.surface)
    .border(1)
    .border_color(t.border)
    .child(
      h_flex()
        .items_center()
        .justify_between()
        .px(2)
        .pb(2)
        .child(div().text_size(11).font_medium().text_color(t.muted).child("AGENT TABS"))
        .child(
          div()
            .text_size(10.5)
            .text_color(t.dim)
            .child(total > 0 ? `$${total.toFixed(2)} at API prices` : `${list.length} open`),
        ),
    )
    .children(rows)
    .when(logsOff, (el) =>
      el.child(
        div()
          .px(2)
          .pt(2)
          .text_size(10)
          .text_color(t.dim)
          .child("Turn on Settings → Privacy → Token stats from agent logs to see each tab's tokens and cost."),
      ),
    )
    .when(!prefs.alertRateLimit && !prefs.autoResume, (el) =>
      el.child(
        div().px(2).pt(2).text_size(10).text_color(t.dim).child("Usage-limit alerts are off (Settings → Alerts)."),
      ),
    );
}
