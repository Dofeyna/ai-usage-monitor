#!/usr/bin/env node
// Standalone zero-dependency CLI for AI Usage Monitor.
// Reuses the exact provider fetchers, account config, and local token parsers
// from mods/ai-usage-monitor/ so quotas can be piped into Starship, tmux,
// Waybar, SketchyBar, Raycast, or shell scripts with zero tokens burned.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { PROVIDERS } from "../mods/ai-usage-monitor/providers/index.js";
import { loadAccountsConfig, resolveProviderEntries, describeProviderError } from "../mods/ai-usage-monitor/providers/accounts.js";
import { fetchLocalTokens } from "../mods/ai-usage-monitor/providers/localTokens.js";
import { fetchProviderIncidents } from "../mods/ai-usage-monitor/providers/statusPage.js";
import { buildWeeklyWrapped } from "../mods/ai-usage-monitor/providers/exportReport.js";
import {
  clampFraction,
  formatDuration,
  formatTokensCompact,
  stripIdentity,
  setShowEmails,
} from "../mods/ai-usage-monitor/format.js";

function usage() {
  console.log(`Usage: ai-usage.mjs [options]

Zero-token AI coding quota and local spend CLI (reuses mods/ai-usage-monitor).

Options:
  --json                 Print structured JSON output
  --line                 Print compact single-line status (for Starship / tmux / Waybar)
  --wrapped              Print privacy-safe 7-day Weekly Wrapped summary (implies --local-tokens)
  --providers <ids>      Comma-separated provider IDs (e.g. claude,codex,opencode)
  --all                  Probe all 16 providers (default: core 4 + configured profiles)
  --local-tokens         Opt-in: parse local CLI logs for today/7d/MTD spend & cache savings
  --incidents            Also query public provider status pages
  --show-identities      Include account emails/names (off by default)
  --config-dir <dir>     Herdr config dir (default: ~/.config/herdr-app)
  -h, --help             Show this help
`);
}

function parseArgs(argv) {
  const opts = {
    mode: "table",
    providers: null,
    all: false,
    localTokens: false,
    incidents: false,
    showIdentities: false,
    configDir: path.join(os.homedir(), ".config", "herdr-app"),
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--json") opts.mode = "json";
    else if (a === "--line") opts.mode = "line";
    else if (a === "--wrapped") {
      opts.mode = "wrapped";
      opts.localTokens = true;
    } else if (a === "--all") opts.all = true;
    else if (a === "--local-tokens") opts.localTokens = true;
    else if (a === "--incidents") opts.incidents = true;
    else if (a === "--show-identities") opts.showIdentities = true;
    else if (a === "--providers" && argv[i + 1]) {
      opts.providers = argv[++i].split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    } else if (a.startsWith("--providers=")) {
      opts.providers = a.slice("--providers=".length).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    } else if (a === "--config-dir" && argv[i + 1]) {
      opts.configDir = argv[++i];
    } else if (a.startsWith("--config-dir=")) {
      opts.configDir = a.slice("--config-dir=".length);
    } else {
      console.error(`Unknown option: ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

/** Adapter matching Herdr's exec(cmd, args, opts) -> Promise<{ code, stdout, stderr }>. */
function nodeExec(cmd, args = [], opts = {}) {
  const timeout = typeof opts.timeout === "number" ? opts.timeout : 25000;
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) {
        resolve({ code: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
        return;
      }
      if (err.code === "ENOENT") {
        resolve({ code: 127, stdout: String(stdout ?? ""), stderr: `${cmd}: command not found` });
        return;
      }
      const code = typeof err.code === "number" ? err.code : 1;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr || err.message || "") });
    });
  });
}

async function nodeReadTextFile(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    return;
  }

  setShowEmails(opts.showIdentities);
  const homeDir = os.homedir();
  const cfg = await loadAccountsConfig(nodeReadTextFile, opts.configDir);
  const customPrices = Object.keys(cfg.customPrices || {}).length ? cfg.customPrices : null;

  if (opts.mode === "wrapped") {
    const localTokens = await fetchLocalTokens({ exec: nodeExec, machine: null, prices: customPrices });
    console.log(
      buildWeeklyWrapped({
        localTokens,
        localLlmSavings: null,
        monthlyBudgetUsd: 0,
        now: Date.now(),
        redact: !opts.showIdentities,
      }),
    );
    return;
  }

  let selectedProviders;
  if (opts.providers && opts.providers.length > 0) {
    const want = new Set(opts.providers);
    selectedProviders = PROVIDERS.filter((p) => want.has(p.id));
  } else if (opts.all) {
    selectedProviders = PROVIDERS;
  } else {
    const configuredIds = new Set((cfg.accounts || []).map((a) => a.provider));
    selectedProviders = PROVIDERS.filter((p) => !p.optional || configuredIds.has(p.id));
  }

  const jobs = [];
  for (const provider of selectedProviders) {
    const entries = resolveProviderEntries(provider.id, [null], cfg.accounts || []);
    for (const entry of entries) {
      jobs.push(
        (async () => {
          try {
            const snap = await provider.fetch({
              exec: nodeExec,
              home: () => homeDir,
              readTextFile: nodeReadTextFile,
              machine: null,
              configDir: entry.configDir,
              env: entry.env,
              includeIdentity: opts.showIdentities,
            });
            if (snap?.account && !opts.showIdentities) {
              snap.account = stripIdentity(snap.account);
            }
            return { ok: true, provider, entry, snap };
          } catch (err) {
            return {
              ok: false,
              provider,
              entry,
              error: describeProviderError(err?.message || String(err)),
            };
          }
        })(),
      );
    }
  }

  const [results, localTokens, incidents] = await Promise.all([
    Promise.all(jobs),
    opts.localTokens
      ? fetchLocalTokens({ exec: nodeExec, machine: null, prices: customPrices }).catch(() => null)
      : Promise.resolve(null),
    opts.incidents
      ? fetchProviderIncidents({ exec: nodeExec, providerIds: selectedProviders.map((p) => p.id) }).catch(() => ({}))
      : Promise.resolve({}),
  ]);

  const now = Date.now();
  const live = results.filter((r) => r.ok && r.snap);

  if (opts.mode === "json") {
    const doc = {
      generatedAt: new Date(now).toISOString(),
      providers: live.map(({ provider, entry, snap }) => ({
        provider: provider.id,
        code: provider.code,
        name: provider.name,
        profile: entry.isDefault ? "default" : entry.label || entry.id,
        plan: snap.account?.plan || null,
        summary: snap.summary,
        lowestRemainingPct: Math.round(clampFraction(snap.lowestRemaining) * 100),
        nextResetIso: snap.nextResetMs ? new Date(snap.nextResetMs).toISOString() : null,
        incident: incidents?.[provider.id]?.indicator && incidents[provider.id].indicator !== "none" ? incidents[provider.id] : null,
        buckets: (snap.groups || []).flatMap((g) =>
          (g.buckets || []).map((b) => ({
            group: g.name,
            window: b.window,
            remainingPct: Math.round(clampFraction(b.remainingFraction) * 100),
            resetIso: b.resetMs ? new Date(b.resetMs).toISOString() : null,
          })),
        ),
      })),
      ...(localTokens
        ? {
            localTokens: {
              today: localTokens.today,
              week: localTokens.week,
              month: localTokens.month,
              topModels: localTokens.topModels,
            },
          }
        : {}),
    };
    console.log(JSON.stringify(doc, null, 2));
    return;
  }

  if (opts.mode === "line") {
    const parts = live.map(({ provider, entry, snap }) => {
      const label = entry.isDefault ? provider.code : `${provider.code}:${entry.label || entry.id}`;
      const reset = snap.nextResetMs && snap.nextResetMs > now && clampFraction(snap.lowestRemaining) <= 0.2
        ? `(${formatDuration(snap.nextResetMs - now)})`
        : "";
      return `${label} ${snap.summary}${reset}`;
    });
    if (localTokens && localTokens.today?.costUsd > 0) {
      parts.push(`$${localTokens.today.costUsd.toFixed(2)}/d`);
    }
    console.log(parts.join(" · ") || "AI Usage: none");
    return;
  }

  if (!live.length) {
    console.log("No active AI providers detected.");
  } else {
    for (const { provider, entry, snap } of live) {
      const prof = entry.isDefault ? "" : ` (${entry.label || entry.id})`;
      const reset = snap.nextResetMs && snap.nextResetMs > now ? `  resets in ${formatDuration(snap.nextResetMs - now)}` : "";
      const plan = snap.account?.plan ? `  [${snap.account.plan}]` : "";
      console.log(`${provider.shortName.padEnd(14)}${prof}  ${String(snap.summary).padStart(5)}${reset}${plan}`);
    }
  }
  if (localTokens && localTokens.week?.tokens > 0) {
    const saved = localTokens.week.cacheSavedUsd >= 0.5 ? ` · cache saved $${localTokens.week.cacheSavedUsd.toFixed(2)}` : "";
    console.log(
      `\nLocal tokens: $${localTokens.today.costUsd.toFixed(2)} today (${formatTokensCompact(localTokens.today.tokens)} tok) · $${localTokens.week.costUsd.toFixed(2)} / 7d (${localTokens.week.cacheHitPct}% cache${saved}) · MTD $${localTokens.month.costUsd.toFixed(2)}`,
    );
  }
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
