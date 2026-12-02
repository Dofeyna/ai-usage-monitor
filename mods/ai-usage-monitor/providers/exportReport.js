// Privacy-safe JSON and CSV report builders for local export to ~/Downloads.
import { clampFraction, formatDuration, formatPercent } from "../format.js";

function csvCell(val) {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildJsonReport({
  liveItems,
  localTokens,
  localLlmSavings,
  incidents,
  now = Date.now(),
}) {
  const doc = {
    generatedAt: new Date(now).toISOString(),
    providers: (liveItems || []).map(({ provider, entry, snap }) => ({
      provider: provider.id,
      name: provider.name,
      profile: entry.label || entry.id,
      machine: entry.machine || "local",
      plan: snap.account?.plan || null,
      lowestRemainingPct: Math.round(clampFraction(snap.lowestRemaining) * 100),
      summary: snap.summary,
      nextResetIso: snap.nextResetMs ? new Date(snap.nextResetMs).toISOString() : null,
      incident: incidents?.[provider.id]?.indicator !== "none" ? incidents?.[provider.id] : null,
      buckets: (snap.groups || []).flatMap((g) =>
        (g.buckets || []).map((b) => ({
          group: g.name,
          window: b.window,
          name: b.name,
          remainingPct: Math.round(clampFraction(b.remainingFraction) * 100),
          resetIso: b.resetMs ? new Date(b.resetMs).toISOString() : null,
        })),
      ),
    })),
    localTokensRoi: localTokens
      ? {
          today: localTokens.today,
          week: localTokens.week,
          month: localTokens.month,
          topModels: localTokens.topModels || [],
          topProjects: localTokens.topProjects || [],
        }
      : null,
    localLlmSavings: localLlmSavings
      ? {
          baseline: localLlmSavings.baseline,
          today: localLlmSavings.today,
          week: localLlmSavings.week,
          month: localLlmSavings.month,
          cloudComparisonWeek: localLlmSavings.cloudComparisonWeek || [],
          models: (localLlmSavings.models || []).map((m) => ({
            model: m.model,
            runtime: m.runtime,
            comparedAgainst: m.benchmark?.label || null,
            todayTokens: m.today.tokens,
            todaySavedUsd: Number(m.today.savedUsd.toFixed(2)),
            weekTokens: m.week.tokens,
            weekSavedUsd: Number(m.week.savedUsd.toFixed(2)),
            monthTokens: m.month.tokens,
            monthSavedUsd: Number(m.month.savedUsd.toFixed(2)),
          })),
        }
      : null,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function buildCsvReport({ liveItems, localTokens, localLlmSavings, now = Date.now() }) {
  const rows = [
    ["section", "provider", "profile", "machine", "metric", "value", "reset_in", "notes"],
  ];

  for (const { provider, entry, snap } of liveItems || []) {
    const resetIn =
      snap.nextResetMs && snap.nextResetMs > now
        ? formatDuration(snap.nextResetMs - now)
        : "";
    rows.push([
      "quota",
      provider.name,
      entry.label || entry.id,
      entry.machine || "local",
      "lowest_remaining",
      formatPercent(snap.lowestRemaining),
      resetIn,
      snap.account?.plan || "",
    ]);
    for (const g of snap.groups || []) {
      for (const b of g.buckets || []) {
        const bReset = b.resetMs && b.resetMs > now ? formatDuration(b.resetMs - now) : "";
        rows.push([
          "bucket",
          provider.name,
          entry.label || entry.id,
          entry.machine || "local",
          `${g.name} / ${b.window}`,
          formatPercent(b.remainingFraction),
          bReset,
          "",
        ]);
      }
    }
  }

  if (localTokens) {
    rows.push([
      "roi",
      "all",
      "local",
      "local",
      "today_api_equiv_usd",
      localTokens.today?.costUsd?.toFixed(2) || "0.00",
      "",
      `${localTokens.today?.tokens || 0} tokens (${localTokens.today?.cacheHitPct || 0}% cache)`,
    ]);
    rows.push([
      "roi",
      "all",
      "local",
      "local",
      "7d_api_equiv_usd",
      localTokens.week?.costUsd?.toFixed(2) || "0.00",
      "",
      `${localTokens.week?.tokens || 0} tokens (${localTokens.week?.cacheHitPct || 0}% cache)`,
    ]);
    rows.push([
      "roi",
      "all",
      "local",
      "local",
      "mtd_api_equiv_usd",
      localTokens.month?.costUsd?.toFixed(2) || "0.00",
      "",
      `${localTokens.month?.tokens || 0} tokens`,
    ]);
    for (const m of localTokens.topModels || []) {
      rows.push(["model_7d", m.provider, "", "", m.model, m.costUsd.toFixed(2), "", `${m.tokens} tokens`]);
    }
    for (const p of localTokens.topProjects || []) {
      rows.push(["project_7d", "", "", "", p.name, p.costUsd.toFixed(2), "", `${p.tokens} tokens`]);
    }
  }

  if (localLlmSavings && localLlmSavings.week?.tokens > 0) {
    rows.push([
      "local_llm_savings",
      "local",
      "",
      "local",
      "week_saved_usd",
      localLlmSavings.week.savedUsd.toFixed(2),
      "",
      `${localLlmSavings.week.tokens} tokens (${localLlmSavings.baseline} baseline)`,
    ]);
    for (const m of localLlmSavings.models || []) {
      rows.push([
        "local_llm_model_7d",
        m.runtime,
        "",
        "local",
        m.model,
        m.week.savedUsd.toFixed(2),
        "",
        `${m.week.tokens} tokens vs ${m.benchmark?.label || "cloud"}`,
      ]);
    }
    for (const cmp of localLlmSavings.cloudComparisonWeek || []) {
      rows.push([
        "local_llm_vs_cloud_7d",
        "local",
        "",
        "local",
        `vs_${cmp.id}`,
        cmp.savedUsd.toFixed(2),
        "",
        cmp.fullLabel,
      ]);
    }
  }

  return `${rows.map((r) => r.map(csvCell).join(",")).join("\n")}\n`;
}

export async function exportReportFile(exec, homeDir, format, content, now = Date.now()) {
  const stamp = new Date(now).toISOString().slice(0, 10);
  const ext = format === "csv" ? "csv" : "json";
  const baseDir = homeDir ? `${homeDir}/Downloads` : "$HOME/Downloads";
  const filename = `ai-usage-report-${stamp}.${ext}`;
  const fullPath = `${baseDir}/${filename}`;

  await exec(
    "/bin/sh",
    [
      "-lc",
      'mkdir -p "$HOME/Downloads" && printf "%s" "$2" > "$HOME/Downloads/$1"',
      "--",
      filename,
      content,
    ],
    { timeout: 5000 },
  );
  return `~/Downloads/${filename}`;
}
