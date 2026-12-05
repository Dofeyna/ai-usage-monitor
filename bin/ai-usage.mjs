#!/usr/bin/env node
// Standalone zero-dependency CLI for AI Usage Monitor.
// Reuses the exact provider fetchers, account config, and local token parsers
// from mods/ai-usage-monitor/ so quotas can be piped into Starship, tmux,
// Waybar, SketchyBar, Raycast, or shell scripts with zero tokens burned.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { PROVIDERS } from "../mods/ai-usage-monitor/providers/index.js";
import { loadAccountsConfig, resolveProviderEntries, describeProviderError, privateSnapshot, profileCredentialError } from "../mods/ai-usage-monitor/providers/accounts.js";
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
  --show-identities      Include account emails/names in table and JSON output (off by default)
  --config-dir <dir>     Herdr config dir (default: ~/.config/herdr-app)
  -h, --help             Show this help

Exit status:
  0   at least one provider reported (failures are listed on stderr / in JSON "errors")
  1   every selected provider failed, or an unexpected error
  2   invalid arguments
  78  accounts configuration is invalid or a profile credential reference is unavailable
`);
}

/** Provider text (plans, summaries, errors) printed without control characters or escape sequences. */
const tty = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f\u0080-\u009f]+/g, " ");

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const EXIT_CONFIG = 78;

class UsageError extends Error {}

function splitIds(value) {
  return value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function parseArgs(argv) {
  const opts = {
    mode: "table",
    modeExplicit: false,
    providers: null,
    all: false,
    localTokens: false,
    incidents: false,
    showIdentities: false,
    configDir: path.join(os.homedir(), ".config", "herdr-app"),
    help: false,
  };
  const setMode = (next) => {
    if (opts.modeExplicit && opts.mode !== next) {
      throw new UsageError(`Cannot combine --${opts.mode} with --${next}`);
    }
    opts.mode = next;
    opts.modeExplicit = true;
  };
  // An option's value is the next argument, unless that is missing or is
  // itself an option (so `--config-dir --json` is an error, not a folder).
  const valueOf = (name, i) => {
    const v = argv[i + 1];
    if (v === undefined || v === "" || v.startsWith("-")) throw new UsageError(`${name} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--json") setMode("json");
    else if (a === "--line") setMode("line");
    else if (a === "--wrapped") {
      setMode("wrapped");
      opts.localTokens = true;
    } else if (a === "--all") opts.all = true;
    else if (a === "--local-tokens") opts.localTokens = true;
    else if (a === "--incidents") opts.incidents = true;
    else if (a === "--show-identities") opts.showIdentities = true;
    else if (a === "--providers") opts.providers = splitIds(valueOf(a, i++));
    else if (a.startsWith("--providers=")) opts.providers = splitIds(a.slice("--providers=".length));
    else if (a === "--config-dir") opts.configDir = valueOf(a, i++);
    else if (a.startsWith("--config-dir=")) opts.configDir = a.slice("--config-dir=".length);
    else throw new UsageError(`Unknown option: ${a}`);
  }
  if (opts.providers) {
    if (!opts.providers.length) throw new UsageError("--providers needs at least one provider ID");
    const known = new Set(PROVIDERS.map((p) => p.id));
    const unknown = opts.providers.filter((id) => !known.has(id));
    if (unknown.length) {
      throw new UsageError(`Unknown provider: ${unknown.join(", ")}. Known: ${[...known].join(", ")}`);
    }
  }
  opts.configDir = opts.configDir.trim();
  if (!opts.configDir) throw new UsageError("--config-dir needs a value");
  // "--config-dir=~/x" reaches us unexpanded (the shell only expands a leading ~ word).
  if (opts.configDir === "~") opts.configDir = os.homedir();
  else if (opts.configDir.startsWith("~/")) opts.configDir = path.join(os.homedir(), opts.configDir.slice(2));
  return opts;
}

/** Adapter matching Herdr's exec(cmd, args, opts) -> Promise<{ code, stdout, stderr }>. */
function nodeExec(cmd, args = [], opts = {}) {
  const timeout = typeof opts.timeout === "number" ? opts.timeout : 25000;
  const homeDir = os.homedir();
  const cwd = opts.cwd || (existsSync(homeDir) ? homeDir : process.cwd());
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 10 * 1024 * 1024, cwd }, (err, stdout, stderr) => {
      if (!err) {
        resolve({ code: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
        return;
      }
      // Keep "not found" (127) and "timed out" (124) apart from a command
      // that ran and failed, like a shell does; runPython relies on 127.
      if (err.code === "ENOENT" || err.code === "EACCES") {
        resolve({ code: 127, stdout: String(stdout ?? ""), stderr: `${cmd}: command not found` });
        return;
      }
      if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        resolve({ code: 1, stdout: String(stdout ?? ""), stderr: `${cmd}: output exceeded buffer limit` });
        return;
      }
      if (err.killed && err.signal) {
        resolve({ code: 124, stdout: String(stdout ?? ""), stderr: `${cmd}: timed out after ${timeout} ms` });
        return;
      }
      const code = typeof err.code === "number" ? err.code : 1;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr || err.message || "") });
    });
  });
}

/** A missing file reads as null; any other failure (permissions, a folder) throws. */
async function nodeReadTextFile(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

const isConfigError = (message) => /^(Credential reference unavailable: |Profile environment is invalid\.|Local model server endpoint is invalid\.)/.test(message || "");

function profileName(entry, showIdentities) {
  const safeAlias = entry.alias ? entry.alias.toLowerCase().replace(/\s+/g, "-") : "profile";
  return entry.isDefault ? "default" : showIdentities ? entry.label || entry.id : safeAlias;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${tty(err.message)}\nRun with --help for usage.`);
    return EXIT_USAGE;
  }
  if (opts.help) {
    usage();
    return 0;
  }

  // Identities are only asked of providers when the output can show them.
  const showIdentities = opts.showIdentities && (opts.mode === "table" || opts.mode === "json");
  setShowEmails(showIdentities);
  const homeDir = os.homedir();
  const cfg = await loadAccountsConfig(nodeReadTextFile, opts.configDir);
  if (cfg.error) {
    console.error(cfg.error);
    return EXIT_CONFIG;
  }
  const customPrices = Object.keys(cfg.customPrices || {}).length ? cfg.customPrices : null;

  if (opts.mode === "wrapped") {
    let localTokens;
    try {
      localTokens = await fetchLocalTokens({ exec: nodeExec, machine: null, prices: customPrices });
    } catch (err) {
      process.exitCode = EXIT_FAILED;
      console.error(tty(`Local tokens: ${describeProviderError(err?.message || String(err))}`));
      return EXIT_FAILED;
    }
    const wrapped = buildWeeklyWrapped({
      localTokens,
      localLlmSavings: null,
      monthlyBudgetUsd: 0,
      now: Date.now(),
      redact: !opts.showIdentities,
    });
    console.log(wrapped.split("\n").map(tty).join("\n"));
    return 0;
  }

  let selectedProviders;
  if (opts.providers && opts.providers.length > 0) {
    const want = new Set(opts.providers);
    selectedProviders = PROVIDERS.filter((p) => want.has(p.id));
  } else if (opts.all) {
    selectedProviders = PROVIDERS;
  } else {
    const configuredIds = new Set(
      (cfg.accounts || [])
        .filter((a) => a.machine === null || a.machine === "*")
        .map((a) => a.provider),
    );
    selectedProviders = PROVIDERS.filter((p) => !p.optional || configuredIds.has(p.id));
  }

  const jobs = [];
  for (const provider of selectedProviders) {
    const entries = resolveProviderEntries(provider.id, [null], cfg.allAccounts || []);
    for (const entry of entries) {
      jobs.push(
        (async () => {
          try {
            // Fetchers read configDir, env (credential references, regions)
            // and labels from `profile`, exactly as the mod passes them.
            const configError = profileCredentialError(entry);
            if (configError) throw new Error(configError);
            let snap = await provider.fetch({
              exec: nodeExec,
              home: () => homeDir,
              readTextFile: nodeReadTextFile,
              machine: null,
              profile: entry,
              includeIdentity: showIdentities,
            });
            if (snap && !showIdentities) {
              snap = privateSnapshot({ ...snap, account: stripIdentity(snap.account) });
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
      ? fetchLocalTokens({ exec: nodeExec, machine: null, prices: customPrices }).catch((err) => ({
          error: describeProviderError(err?.message || String(err)),
        }))
      : Promise.resolve(null),
    opts.incidents
      ? fetchProviderIncidents({ exec: nodeExec, providerIds: selectedProviders.map((p) => p.id) }).catch(() => ({}))
      : Promise.resolve({}),
  ]);

  const now = Date.now();
  const live = results.filter((r) => r.ok && r.snap);
  const failed = results.filter((r) => !r.ok);
  const localTokensError = localTokens?.error || null;
  const tokens = localTokensError ? null : localTokens;

  let status = 0;
  if (failed.some((r) => isConfigError(r.error))) status = EXIT_CONFIG;
  else if (live.length === 0 || localTokensError) status = EXIT_FAILED;
  // Set exitCode before writing stdout/stderr so an EPIPE preserves the exit status.
  process.exitCode = status;

  if (opts.mode === "json") {
    const doc = {
      generatedAt: new Date(now).toISOString(),
      providers: live.map(({ provider, entry, snap }) => ({
        provider: provider.id,
        code: provider.code,
        name: provider.name,
        profile: profileName(entry, showIdentities),
        plan: snap.account?.plan || null,
        ...(showIdentities && snap.account
          ? { account: { email: snap.account.email || null, name: snap.account.name || snap.account.label || null } }
          : {}),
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
      errors: [
        ...failed.map(({ provider, entry, error }) => ({ provider: provider.id, profile: profileName(entry, showIdentities), error })),
        ...(localTokensError ? [{ provider: "local-tokens", profile: null, error: localTokensError }] : []),
      ],
      ...(tokens
        ? {
            localTokens: {
              partial: tokens.partial,
              partialReasons: tokens.partialReasons,
              today: tokens.today,
              week: tokens.week,
              month: tokens.month,
              topModels: tokens.topModels,
            },
          }
        : {}),
    };
    console.log(JSON.stringify(doc, null, 2));
    return status;
  }

  for (const { provider, entry, error } of failed) {
    const prof = entry.isDefault ? "" : ` (${profileName(entry, showIdentities)})`;
    console.error(tty(`${provider.shortName}${prof}: ${error}`));
  }
  if (localTokensError) console.error(tty(`Local tokens: ${localTokensError}`));

  if (opts.mode === "line") {
    const parts = live.map(({ provider, entry, snap }) => {
      const label = entry.isDefault ? provider.code : `${provider.code}:${profileName(entry, showIdentities)}`;
      const reset = snap.nextResetMs && snap.nextResetMs > now && clampFraction(snap.lowestRemaining) <= 0.2
        ? `(${formatDuration(snap.nextResetMs - now)})`
        : "";
      return `${label} ${snap.summary}${reset}`;
    });
    if (tokens && tokens.today?.costUsd > 0) {
      parts.push(`$${tokens.today.costUsd.toFixed(2)}/d`);
    }
    console.log(tty(parts.join(" · ")) || "AI Usage: none");
    return status;
  }

  if (!live.length) {
    console.log("No active AI providers detected.");
  } else {
    for (const { provider, entry, snap } of live) {
      const prof = entry.isDefault ? "" : ` (${profileName(entry, showIdentities)})`;
      const reset = snap.nextResetMs && snap.nextResetMs > now ? `  resets in ${formatDuration(snap.nextResetMs - now)}` : "";
      const plan = snap.account?.plan ? `  [${snap.account.plan}]` : "";
      const who = showIdentities && (snap.account?.email || snap.account?.name || snap.account?.label)
        ? `  ${snap.account.email || snap.account.name || snap.account.label}`
        : "";
      console.log(tty(`${provider.shortName.padEnd(14)}${prof}  ${String(snap.summary).padStart(5)}${reset}${plan}${who}`));
    }
  }
  if (tokens && tokens.week?.tokens > 0) {
    const saved = tokens.week.cacheSavedUsd >= 0.5 ? ` · cache saved $${tokens.week.cacheSavedUsd.toFixed(2)}` : "";
    console.log(
      `\nLocal tokens: $${tokens.today.costUsd.toFixed(2)} today (${formatTokensCompact(tokens.today.tokens)} tok) · $${tokens.week.costUsd.toFixed(2)} / 7d (${tokens.week.cacheHitPct}% cache${saved}) · MTD $${tokens.month.costUsd.toFixed(2)}`,
    );
  }
  return status;
}

// Piped into `head` and the like: a closed stdout/stderr ends the run quietly.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err) => {
    if (err?.code === "EPIPE") process.exit(process.exitCode ?? 0);
    throw err;
  });
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(tty(err?.message || String(err)));
    process.exitCode = EXIT_FAILED;
  },
);
