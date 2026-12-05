import { clampFraction, formatPercent, parseResetTime } from "../format.js";
import { parseJsonPayload, runCli } from "./runtime.js";

function normalizeGrok(usagePayload, whoamiPayload, machine) {
  if (usagePayload?.status && usagePayload.status !== "ok") {
    throw new Error(usagePayload.error || `grok usage returned status ${usagePayload.status}`);
  }

  const now = Date.now();
  const usedPct = Number(usagePayload?.usedPercent ?? 0);
  const remainingFraction = clampFraction(1 - usedPct / 100);
  const resetMs = parseResetTime(usagePayload?.resetsAt);
  const plan = usagePayload?.plan || "Grok";
  const period = usagePayload?.period || "plan";
  const paygMode = usagePayload?.payAsYouGo?.mode || "disabled";

  const userInfo = whoamiPayload?.userInfo || null;
  const fullName = [userInfo?.firstName, userInfo?.lastName].filter(Boolean).join(" ").trim();
  const account = {
    email: userInfo?.email || null,
    label: null,
    name: fullName || null,
    plan,
  };

  const groups = [
    {
      id: "grok-plan",
      name: `${plan} Plan`,
      description: usagePayload?.partialFailure
        ? `Partial data: ${usagePayload.partialFailure}`
        : `Grok Build subscription quota`,
      lowestRemaining: remainingFraction,
      buckets: [
        {
          id: "grok-primary",
          name: period === "plan" ? "Plan Usage Limit" : `${period} Usage Limit`,
          window: period,
          remainingFraction,
          resetMs,
          description: "",
        },
      ],
    },
  ];

  const credits = {
    label: "PLAN & PAYG",
    display: plan,
    sub: paygMode === "enabled" ? "Pay-as-you-go on" : "Pay-as-you-go off",
  };

  return {
    providerId: "grok",
    machine: machine || null,
    account,
    fetchedAt: now,
    lowestRemaining: remainingFraction,
    nextResetMs: resetMs && resetMs > now ? resetMs : null,
    summary: formatPercent(remainingFraction),
    note: whoamiPayload
      ? "Fetched directly from `grok usage --json` and `grok whoami --format json` without starting an agent turn."
      : "Fetched directly from `grok usage --json` without starting an agent turn.",
    credits,
    groups,
  };
}

export const grokProvider = {
  id: "grok",
  code: "GRK",
  name: "Grok",
  shortName: "Grok",
  subtitle: "xAI / Grok Build",
  implemented: true,
  commandHint: "grok usage --json & whoami",
  launchCmd: ["grok"],
  async fetch({ exec, machine, profile, includeIdentity = false }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.HOME) env.HOME = profile.configDir;

    const [usageRes, whoamiRes] = await Promise.allSettled([
      runCli(exec, machine, "grok", ["usage", "--json"], 25000, env),
      includeIdentity
        ? runCli(exec, machine, "grok", ["whoami", "--format", "json"], 15000, env)
        : Promise.resolve(null),
    ]);

    if (usageRes.status === "rejected") {
      throw new Error(`Failed to run grok: ${usageRes.reason?.message || usageRes.reason}`);
    }
    if (usageRes.value.code !== 0) {
      const msg = (usageRes.value.stderr || usageRes.value.stdout || "").trim();
      throw new Error(msg || `grok usage exited with code ${usageRes.value.code}`);
    }

    const usagePayload = parseJsonPayload(usageRes.value.stdout, "grok usage");

    let whoamiPayload = null;
    if (includeIdentity && whoamiRes.status === "fulfilled" && whoamiRes.value?.code === 0) {
      try {
        whoamiPayload = parseJsonPayload(whoamiRes.value.stdout, "grok whoami");
      } catch {
        whoamiPayload = null;
      }
    }

    const snap = normalizeGrok(usagePayload, whoamiPayload, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
