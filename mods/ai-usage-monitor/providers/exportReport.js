// JSON and CSV report builders for local export to ~/Downloads.
// By default machine, profile and project names are replaced with numbered
// placeholders (Settings -> Privacy turns real names on). No report holds
// tokens, keys, emails or message text.
import { clampFraction, formatDuration, formatPercent } from "../format.js";
import { runPython } from "./runtime.js";

/** CSV cell, quoted as needed; a leading = + - @ tab or CR is defused so spreadsheets don't run it. */
export function csvCell(val) {
  let s = val === null || val === undefined ? "" : String(val);
  if (/^(?:[\t\r\n]|\s*[=+\-@])/.test(s) && !/^-?\d+(\.\d+)?%?$/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Stable placeholders ("machine-1", "profile-2", ...) for names, unless `redact` is off. */
export function makeNamer(redact) {
  const seen = new Map();
  return (kind, value) => {
    if (!redact || value === null || value === undefined || value === "" || value === "local") return value;
    const k = `${kind}\u0000${value}`;
    if (!seen.has(k)) {
      const n = [...seen.keys()].filter((x) => x.startsWith(`${kind}\u0000`)).length + 1;
      seen.set(k, `${kind}-${n}`);
    }
    return seen.get(k);
  };
}

export function buildJsonReport({
  liveItems,
  localTokens,
  localLlmSavings,
  incidents,
  now = Date.now(),
  redact = true,
}) {
  const name = makeNamer(redact);
  const doc = {
    namesRedacted: redact,
    generatedAt: new Date(now).toISOString(),
    providers: (liveItems || []).map(({ provider, entry, snap }) => ({
      provider: provider.id,
      name: provider.name,
      profile: entry.isDefault ? "default" : name("profile", entry.label || entry.id),
      machine: name("machine", entry.machine || "local"),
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
          topProjects: (localTokens.topProjects || []).map((p) => ({ ...p, name: name("project", p.name) })),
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

export function buildCsvReport({ liveItems, localTokens, localLlmSavings, now = Date.now(), redact = true }) {
  const name = makeNamer(redact);
  const rows = [
    ["section", "provider", "profile", "machine", "metric", "value", "reset_in", "notes"],
  ];

  for (const { provider, entry, snap } of liveItems || []) {
    const resetIn =
      snap.nextResetMs && snap.nextResetMs > now
        ? formatDuration(snap.nextResetMs - now)
        : "";
    const profile = entry.isDefault ? "default" : name("profile", entry.label || entry.id);
    const machine = name("machine", entry.machine || "local");
    rows.push([
      "quota",
      provider.name,
      profile,
      machine,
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
          profile,
          machine,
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
      rows.push(["project_7d", "", "", "", name("project", p.name), p.costUsd.toFixed(2), "", `${p.tokens} tokens`]);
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

async function withPrivateTextFile(exec, writeTextFile, directory, content, useFile) {
  const setup = await exec("/bin/sh", [
    "-c", 'umask 077 && mkdir -p "$1" && mktemp -d "$1/.ai-usage-output.XXXXXXXX"', "--", directory,
  ], { timeout: 5000 });
  const tempDir = setup.stdout?.trim();
  const prefix = `${directory}/.ai-usage-output.`;
  if (setup.code !== 0 || !tempDir?.startsWith(prefix) || !/^[A-Za-z0-9]{8}$/.test(tempDir.slice(prefix.length))) {
    throw new Error("Could not create a private output directory");
  }

  const staging = `${tempDir}/content`;
  try {
    await writeTextFile(staging, content, null);
    return await useFile(staging);
  } finally {
    await exec("/bin/sh", ["-c", 'rm -f "$1/content"; rmdir "$1"', "--", tempDir], { timeout: 5000 }).catch(() => {});
  }
}

export async function copyReportText(exec, writeTextFile, homeDir, platform, content) {
  if (!homeDir || !homeDir.startsWith("/")) throw new Error("Home directory is unavailable");
  const command = platform === "macos"
    ? 'pbcopy < "$1"'
    : 'if command -v wl-copy >/dev/null 2>&1; then wl-copy < "$1"; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard < "$1"; else exit 127; fi';
  await withPrivateTextFile(exec, writeTextFile, homeDir, content, async (staging) => {
    const result = await exec("/bin/sh", ["-c", command, "--", staging], { timeout: 3000 });
    if (result.code !== 0) throw new Error("Could not copy summary");
  });
}

export async function exportReportFile(exec, writeTextFile, homeDir, format, content, now = Date.now()) {
  if (!homeDir || !homeDir.startsWith("/")) throw new Error("Home directory is unavailable");
  const stamp = new Date(now).toISOString().slice(0, 10);
  const ext = format === "csv" ? "csv" : "json";
  const directory = `${homeDir}/Downloads`;
  const filename = `ai-usage-report-${stamp}.${ext}`;
  return withPrivateTextFile(exec, writeTextFile, directory, content, async (staging) => {
    const result = await runPython(exec, null, `
import os, sys
source, target = sys.argv[1:]
os.chmod(source, 0o600)
os.replace(source, target)
`, [staging, `${directory}/${filename}`], 5000);
    if (result.code !== 0) throw new Error("Could not publish the report");
    return `~/Downloads/${filename}`;
  });
}
