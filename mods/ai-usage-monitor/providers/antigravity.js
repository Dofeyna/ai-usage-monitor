import { clampFraction, formatPercent, parseResetTime } from "../format.js";
import { parseJsonPayload, runCli } from "./runtime.js";

const WINDOW_ORDER = { "5h": 0, daily: 1, weekly: 2, monthly: 3 };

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
      label: "AI CREDITS",
      display: String(creditData.remaining_credits),
      sub: creditData.remaining_credits === 0 ? "Overage pool" : "Available balance",
      remaining: creditData.remaining_credits,
      upgradeUrl: creditData.upgrade_uri || null,
    };
  }

  return {
    providerId: "antigravity",
    machine: machine || null,
    account: null,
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
  code: "AGY",
  name: "Antigravity",
  shortName: "Antigravity",
  subtitle: "Google AI Subscription",
  implemented: true,
  commandHint: 'agy -p "/usage" & "/credits"',
  launchCmd: ["agy"],
  async fetch({ exec, machine, profile }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.HOME) env.HOME = profile.configDir;

    const [usageRes, creditsRes] = await Promise.allSettled([
      runCli(exec, machine, "agy", ["-p", "/usage", "--output-format", "json"], 30000, env),
      runCli(exec, machine, "agy", ["-p", "/credits", "--output-format", "json"], 30000, env),
    ]);

    if (usageRes.status === "rejected") {
      throw new Error(`Failed to run agy: ${usageRes.reason?.message || usageRes.reason}`);
    }
    if (usageRes.value.code !== 0) {
      const msg = (usageRes.value.stderr || usageRes.value.stdout || "").trim();
      throw new Error(msg || `agy /usage exited with code ${usageRes.value.code}`);
    }

    const usagePayload = parseJsonPayload(usageRes.value.stdout, "agy");

    let creditsPayload = null;
    if (creditsRes.status === "fulfilled" && creditsRes.value.code === 0) {
      try {
        creditsPayload = parseJsonPayload(creditsRes.value.stdout, "agy");
      } catch {
        creditsPayload = null;
      }
    }

    const snap = normalizeUsage(usagePayload, creditsPayload, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
