// Privacy-safe JSON and CSV report builders for local export to ~/Downloads.
import { clampFraction, formatDuration, formatPercent } from "../format.js";

function csvCell(val) {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildJsonReport({ liveItems, localTokens, incidents, now = Date.now() }) {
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
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function buildCsvReport({ liveItems, localTokens, now = Date.now() }) {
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
