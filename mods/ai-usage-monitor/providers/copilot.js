import { clampFraction, formatPercent, parseResetTime } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Queries GitHub Copilot's internal user quota endpoint using an existing Copilot
// OAuth token (~/.config/github-copilot/apps.json, hosts.json, or `gh auth token`).
const COPILOT_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"api.github.com"}

import json, os, shutil, subprocess, sys, urllib.request, urllib.error

def read_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None

home = os.path.expanduser("~")
cfg_dir = os.environ.get("COPILOT_CONFIG_DIR") or os.path.join(home, ".config", "github-copilot")

tokens = []
for env_k in ("COPILOT_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"):
    v = (os.environ.get(env_k) or "").strip()
    if v:
        tokens.append(v)

for fname in ("apps.json", "hosts.json"):
    d = read_json(os.path.join(cfg_dir, fname))
    if isinstance(d, dict):
        for entry in d.values():
            if isinstance(entry, dict) and entry.get("oauth_token"):
                tokens.append(entry["oauth_token"])

if not tokens and not os.environ.get("COPILOT_CONFIG_DIR"):
    gh = shutil.which("gh") or ("/opt/homebrew/bin/gh" if os.path.isfile("/opt/homebrew/bin/gh") else None)
    if gh:
        try:
            r = subprocess.run([gh, "auth", "token"], capture_output=True, text=True, timeout=4)
            if r.returncode == 0 and r.stdout.strip():
                tokens.append(r.stdout.strip())
        except Exception:
            pass

# Deduplicate while preserving order.
seen = set()
ordered = []
for t in tokens:
    if t not in seen:
        seen.add(t)
        ordered.append(t)

if not ordered:
    print(json.dumps({"ok": False, "error": "No GitHub Copilot credentials found."}))
    sys.exit(0)

include_identity = len(sys.argv) > 1 and sys.argv[1] == "1"
last_err = "Copilot quota unavailable"
for tok in ordered:
    req = urllib.request.Request(
        "https://api.github.com/copilot_internal/user",
        headers={
            "Authorization": f"token {tok}",
            "Accept": "application/json",
            "User-Agent": "ai-usage-monitor/1.0",
            "Editor-Version": "vscode/1.99.0",
        },
    )
    try:
        with safe_urlopen(req, timeout=12) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if isinstance(data, dict) and not include_identity:
                data = {k: v for k, v in data.items() if k != "login"}
            print(json.dumps({"ok": True, "data": data}))
            sys.exit(0)
    except urllib.error.HTTPError as e:
        if e.code in (401, 403, 404):
            last_err = f"GitHub Copilot not enabled or token lacks access (HTTP {e.code})"
        else:
            last_err = f"GitHub Copilot API error (HTTP {e.code})"
    except Exception as e:
        last_err = str(e)

print(json.dumps({"ok": False, "error": last_err}))
`;

function normalizeCopilot(data, machine) {
  const now = Date.now();
  const plan = data?.copilot_plan
    ? String(data.copilot_plan).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    : "Copilot";
  const resetMs = parseResetTime(data?.quota_reset_date_utc || data?.quota_reset_date);
  const snapshots = data?.quota_snapshots || {};

  const buckets = [];
  let lowestRemaining = 1;

  const snapEntries = [
    ["premium_interactions", "Premium Requests", "monthly"],
    ["chat", "Chat Requests", "monthly"],
    ["completions", "Code Completions", "monthly"],
  ];

  for (const [key, label, win] of snapEntries) {
    const q = snapshots[key];
    if (!q || typeof q !== "object") continue;
    if (q.unlimited) {
      buckets.push({
        id: key,
        name: `${label} (Unlimited)`,
        window: win,
        remainingFraction: 1,
        resetMs: null,
        description: "Unlimited on current plan",
      });
      continue;
    }
    let remFrac = 1;
    if (typeof q.percent_remaining === "number") {
      remFrac = clampFraction(q.percent_remaining / 100);
    } else if (typeof q.entitlement === "number" && q.entitlement > 0 && typeof q.remaining === "number") {
      remFrac = clampFraction(q.remaining / q.entitlement);
    }
    if (remFrac < lowestRemaining) lowestRemaining = remFrac;
    const desc =
      typeof q.remaining === "number" && typeof q.entitlement === "number"
        ? `${q.remaining} / ${q.entitlement} remaining`
        : "";
    buckets.push({
      id: key,
      name: label,
      window: win,
      remainingFraction: remFrac,
      resetMs,
      description: desc,
    });
  }

  if (buckets.length === 0) {
    throw new Error("No Copilot quota snapshots found on this GitHub account.");
  }

  const prem = snapshots.premium_interactions;
  const credits =
    prem && !prem.unlimited && typeof prem.remaining === "number" && typeof prem.entitlement === "number"
      ? {
          label: "PREMIUM LEFT",
          display: `${prem.remaining}/${prem.entitlement}`,
          sub: `${plan} monthly pool`,
          remaining: prem.remaining,
        }
      : {
          label: "PLAN",
          display: plan,
          sub: "GitHub Copilot",
        };

  return {
    providerId: "copilot",
    machine: machine || null,
    account: {
      label: null,
      name: data?.login || null,
      email: null,
      plan,
    },
    fetchedAt: now,
    lowestRemaining,
    nextResetMs: resetMs && resetMs > now ? resetMs : null,
    summary: formatPercent(lowestRemaining),
    note: "Fetched read-only from GitHub Copilot's user quota endpoint using your existing Copilot or gh OAuth login.",
    credits,
    groups: [
      {
        id: "copilot-quota",
        name: `GitHub ${plan}`,
        description: "Monthly Copilot request allowances",
        lowestRemaining,
        buckets,
      },
    ],
  };
}

export const copilotProvider = {
  id: "copilot",
  code: "COP",
  name: "GitHub Copilot",
  shortName: "Copilot",
  subtitle: "GitHub Subscription",
  optional: true,
  implemented: true,
  commandHint: "GitHub Copilot /copilot_internal/user",
  launchCmd: ["gh", "copilot"],
  async fetch({ exec, machine, profile, includeIdentity = false }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.COPILOT_CONFIG_DIR) {
      env.COPILOT_CONFIG_DIR = profile.configDir;
    }

    const res = await runPython(exec, machine, COPILOT_FETCH_SCRIPT, [includeIdentity ? "1" : "0"], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `Copilot helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "copilot usage");
    if (!payload.ok) {
      throw new Error(payload.error || "GitHub Copilot not configured");
    }
    const snap = normalizeCopilot(payload.data, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
