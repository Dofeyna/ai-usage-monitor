import { clampFraction, formatPercent } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Queries OpenRouter's read-only /api/v1/credits and /api/v1/auth/key endpoints.
// Discovers OPENROUTER_API_KEY from env or ~/.openrouter/api_key (or profile configDir).
const OPENROUTER_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"openrouter.ai"}

import json, os, sys, urllib.request, urllib.error

home = os.path.expanduser("~")
cfg_dir = os.environ.get("OPENROUTER_CONFIG_DIR") or os.path.join(home, ".openrouter")

api_key = (os.environ.get("OPENROUTER_API_KEY") or "").strip()
if not api_key:
    for fname in ("api_key", "key", "token"):
        p = os.path.join(cfg_dir, fname)
        try:
            with open(p, "r", encoding="utf-8") as f:
                v = f.read().strip()
                if v:
                    api_key = v
                    break
        except Exception:
            pass

if not api_key:
    print(json.dumps({"ok": False, "error": "OPENROUTER_API_KEY not found (set env or ~/.openrouter/api_key)."}))
    sys.exit(0)

def get_json(url):
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "User-Agent": "ai-usage-monitor/1.0",
        },
    )
    with safe_urlopen(req, timeout=12) as resp:
        return json.loads(resp.read().decode("utf-8"))

credits_data = None
key_data = None
err = None
try:
    credits_data = get_json("https://openrouter.ai/api/v1/credits").get("data")
except Exception as e:
    err = str(e)

try:
    key_data = get_json("https://openrouter.ai/api/v1/auth/key").get("data")
except Exception as e:
    if not credits_data:
        err = str(e)

if not credits_data and not key_data:
    print(json.dumps({"ok": False, "error": err or "OpenRouter API request failed"}))
    sys.exit(0)

include_identity = len(sys.argv) > 1 and sys.argv[1] == "1"
if isinstance(key_data, dict) and not include_identity:
    key_data = {k: v for k, v in key_data.items() if k != "label"}

print(json.dumps({"ok": True, "credits": credits_data, "key": key_data}))
`;

function fmtUsd(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "$0.00";
  return `$${n.toFixed(2)}`;
}

function normalizeOpenRouter(payload, machine) {
  const now = Date.now();
  const c = payload.credits || {};
  const k = payload.key || {};

  const buckets = [];
  let lowestRemaining = 1;
  let balanceStr = "—";
  let balanceSub = "OpenRouter API";

  const totalCredits = typeof c.total_credits === "number" ? c.total_credits : null;
  const totalUsage = typeof c.total_usage === "number" ? c.total_usage : null;
  if (totalCredits !== null && totalUsage !== null) {
    const remaining = Math.max(0, totalCredits - totalUsage);
    const frac = totalCredits > 0 ? clampFraction(remaining / totalCredits) : 0;
    lowestRemaining = Math.min(lowestRemaining, frac);
    balanceStr = fmtUsd(remaining);
    balanceSub = `${fmtUsd(totalUsage)} used of ${fmtUsd(totalCredits)}`;
    buckets.push({
      id: "or-credits",
      name: "Account Credit Balance",
      window: "plan",
      remainingFraction: frac,
      resetMs: null,
      description: `${fmtUsd(remaining)} remaining`,
    });
  }

  if (typeof k.limit === "number" && k.limit > 0 && typeof k.usage === "number") {
    const keyRem = Math.max(0, k.limit - k.usage);
    const keyFrac = clampFraction(keyRem / k.limit);
    lowestRemaining = Math.min(lowestRemaining, keyFrac);
    if (balanceStr === "—") {
      balanceStr = fmtUsd(keyRem);
      balanceSub = `Key limit ${fmtUsd(k.limit)}`;
    }
    buckets.push({
      id: "or-key-limit",
      name: "API Key Limit",
      window: "monthly",
      remainingFraction: keyFrac,
      resetMs: null,
      description: `${fmtUsd(k.usage)} / ${fmtUsd(k.limit)} used`,
    });
  }

  if (buckets.length === 0) {
    // Free tier or unlimited key without credit balance.
    const used = typeof k.usage === "number" ? fmtUsd(k.usage) : "$0.00";
    balanceStr = k.is_free_tier ? "Free" : used;
    balanceSub = k.is_free_tier ? "Free tier key" : "Total spend (no cap)";
    buckets.push({
      id: "or-usage",
      name: "API Spend",
      window: "plan",
      remainingFraction: 1,
      resetMs: null,
      description: `${used} spent`,
    });
  }

  return {
    providerId: "openrouter",
    machine: machine || null,
    account: {
      label: null,
      name: k.label || null,
      email: null,
      plan: k.is_free_tier ? "Free Tier" : "API Credits",
    },
    fetchedAt: now,
    lowestRemaining,
    nextResetMs: null,
    summary: totalCredits !== null ? balanceStr : formatPercent(lowestRemaining),
    note: "Read-only balance from OpenRouter's /api/v1/credits and /api/v1/auth/key endpoints using OPENROUTER_API_KEY or ~/.openrouter/api_key.",
    credits: {
      label: "BALANCE",
      display: balanceStr,
      sub: balanceSub,
    },
    groups: [
      {
        id: "openrouter-credits",
        name: "OpenRouter Balance",
        description: "Prepaid API credit pool",
        lowestRemaining,
        buckets,
      },
    ],
  };
}

export const openrouterProvider = {
  id: "openrouter",
  code: "OR",
  name: "OpenRouter",
  shortName: "OpenRouter",
  subtitle: "API Credit Balance",
  optional: true,
  implemented: true,
  commandHint: "OpenRouter /api/v1/credits",
  launchCmd: null,
  async fetch({ exec, machine, profile, includeIdentity = false }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.OPENROUTER_CONFIG_DIR) {
      env.OPENROUTER_CONFIG_DIR = profile.configDir;
    }

    const res = await runPython(exec, machine, OPENROUTER_FETCH_SCRIPT, [includeIdentity ? "1" : "0"], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `OpenRouter helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "openrouter credits");
    if (!payload.ok) {
      throw new Error(payload.error || "OpenRouter API key not found");
    }
    const snap = normalizeOpenRouter(payload, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
