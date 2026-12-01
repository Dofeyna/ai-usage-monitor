import { clampFraction, formatPercent, parseResetTime } from "../format.js";

const WINDOW_ORDER = { "5h": 0, daily: 1, weekly: 2, monthly: 3 };

function parseJsonPayload(stdout) {
  const trimmed = (stdout ?? "").trim();
  if (!trimmed) throw new Error("Empty output from agy");
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error("Could not parse JSON response from agy");
  }
}

async function runAgy(exec, machine, args) {
  const opts = { timeout: 30000 };
  if (machine) opts.on = machine;

  try {
    const direct = await exec("agy", args, opts);
    if (direct.code === 0) return direct;
    // Exit 127 or missing binary on remote PATH: fall back to login shell + ~/.local/bin/agy.
    if (direct.code !== 127) return direct;
  } catch {
    // Fall through to login-shell fallback below.
  }

  return exec(
    "/bin/zsh",
    [
      "-lc",
      'if command -v agy >/dev/null 2>&1; then exec agy "$@"; else exec "$HOME/.local/bin/agy" "$@"; fi',
      "--",
      ...args,
    ],
    opts,
  );
}

function normalizeUsage(usagePayload, creditsPayload, machine) {
  if (usagePayload?.status && usagePayload.status !== "SUCCESS") {
    throw new Error(usagePayload.error || `agy returned status ${usagePayload.status}`);
  }

  const data = usagePayload?.command?.data;
  if (!data || !Array.isArray(data.groups)) {
    throw new Error("Unexpected /usage response format from agy");
  }

  let lowestRemaining = 1;
  let nextResetMs = null;
  const now = Date.now();

  const groups = data.groups.map((g, gi) => {
    const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
    const buckets = rawBuckets
      .map((b, bi) => {
        const remainingFraction = clampFraction(b.remaining_fraction);
        const resetMs = parseResetTime(b.reset_time);
        if (remainingFraction < lowestRemaining) lowestRemaining = remainingFraction;
        if (resetMs && resetMs > now && (nextResetMs === null || resetMs < nextResetMs)) {
          nextResetMs = resetMs;
        }
        return {
          id: b.id || `${gi}-${bi}`,
          name: b.name || b.window || "Limit",
          window: b.window || "other",
          remainingFraction,
          resetMs,
          description: b.description || "",
        };
      })
      .sort((a, b) => (WINDOW_ORDER[a.window] ?? 99) - (WINDOW_ORDER[b.window] ?? 99));

    const groupLowest = buckets.reduce((min, b) => Math.min(min, b.remainingFraction), 1);

    return {
      id: g.name ? g.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") : `group-${gi}`,
      name: g.name || `Model Group ${gi + 1}`,
      description: g.description || "",
      lowestRemaining: groupLowest,
      buckets,
    };
  });

  let credits = null;
  const creditData = creditsPayload?.command?.data;
  if (creditData && typeof creditData.remaining_credits === "number") {
    credits = {
      label: "AI Credits",
      remaining: creditData.remaining_credits,
      upgradeUrl: creditData.upgrade_uri || null,
    };
  }

  return {
    providerId: "antigravity",
    machine: machine || null,
    fetchedAt: now,
    lowestRemaining,
    nextResetMs,
    summary: formatPercent(lowestRemaining),
    note: data.description || "",
    credits,
    groups,
  };
}

export const antigravityProvider = {
  id: "antigravity",
  name: "Antigravity",
  shortName: "Antigravity",
  subtitle: "Google AI Subscription",
  implemented: true,
  commandHint: 'agy -p "/usage" & "/credits"',
  async fetch({ exec, machine }) {
    const [usageRes, creditsRes] = await Promise.allSettled([
      runAgy(exec, machine, ["-p", "/usage", "--output-format", "json"]),
      runAgy(exec, machine, ["-p", "/credits", "--output-format", "json"]),
    ]);

    if (usageRes.status === "rejected") {
      throw new Error(`Failed to run agy: ${usageRes.reason?.message || usageRes.reason}`);
    }
    if (usageRes.value.code !== 0) {
      const msg = (usageRes.value.stderr || usageRes.value.stdout || "").trim();
      throw new Error(msg || `agy /usage exited with code ${usageRes.value.code}`);
    }

    const usagePayload = parseJsonPayload(usageRes.value.stdout);

    let creditsPayload = null;
    if (creditsRes.status === "fulfilled" && creditsRes.value.code === 0) {
      try {
        creditsPayload = parseJsonPayload(creditsRes.value.stdout);
      } catch {
        creditsPayload = null;
      }
    }

    return normalizeUsage(usagePayload, creditsPayload, machine);
  },
};
