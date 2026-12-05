import { clampFraction } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Queries OpenAI's official read-only /v1/organization/costs endpoint (month-to-date USD spend)
// using OPENAI_ADMIN_KEY (or ~/.openai/admin_key). Optional OPENAI_MONTHLY_BUDGET sets a progress bar cap.
const OPENAI_API_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"api.openai.com"}

import datetime, json, os, sys, urllib.request, urllib.error

home = os.path.expanduser("~")
cfg_dir = os.environ.get("OPENAI_CONFIG_DIR") or os.path.join(home, ".openai")

api_key = (os.environ.get("OPENAI_ADMIN_KEY") or "").strip()
if not api_key:
    for fname in ("admin_key", "api_key"):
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
    print(json.dumps({"ok": False, "error": "OPENAI_ADMIN_KEY not found (set env or ~/.openai/admin_key)."}))
    sys.exit(0)

now = datetime.datetime.now(datetime.timezone.utc)
month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
start_ts = int(month_start.timestamp())
budget = float(os.environ.get("OPENAI_MONTHLY_BUDGET") or 0)

url = f"https://api.openai.com/v1/organization/costs?start_time={start_ts}&limit=31"
req = urllib.request.Request(
    url,
    headers={
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
        "User-Agent": "ai-usage-monitor/1.0",
    },
)
try:
    with safe_urlopen(req, timeout=12) as resp:
        body = json.loads(resp.read().decode("utf-8"))
        total_usd = 0.0
        for bucket in body.get("data") or []:
            for r in bucket.get("results") or []:
                amt = r.get("amount") or {}
                total_usd += float(amt.get("value") or 0.0)
        print(json.dumps({"ok": True, "monthUsd": round(total_usd, 4), "budget": budget}))
except urllib.error.HTTPError as e:
    print(json.dumps({"ok": False, "error": f"OpenAI costs API returned HTTP {e.code} (requires an Admin API key)"}))
except Exception as e:
    print(json.dumps({"ok": False, "error": safe_error("OpenAI costs API", e)}))
`;

function normalizeOpenAiApi(payload, machine) {
  const now = Date.now();
  const spent = Number(payload.monthUsd ?? 0);
  const budget = Number(payload.budget ?? 0);
  const spentStr = `$${spent.toFixed(2)}`;
  const d = new Date(now);
  const nextMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).getTime();

  const frac = budget > 0 ? clampFraction(1 - spent / budget) : 1;
  const sub = budget > 0 ? `of $${budget.toFixed(0)} monthly budget` : "Month-to-date API spend";

  return {
    providerId: "openai-api",
    machine: machine || null,
    account: {
      label: "Org Costs",
      email: null,
      plan: budget > 0 ? `$${budget.toFixed(0)} cap` : "Pay-as-you-go",
    },
    fetchedAt: now,
    lowestRemaining: frac,
    nextResetMs: nextMonth,
    summary: spentStr,
    note: "Read-only month-to-date spend from OpenAI's /v1/organization/costs endpoint (requires OPENAI_ADMIN_KEY; optionally set OPENAI_MONTHLY_BUDGET for a remaining % meter).",
    credits: {
      label: "MTD SPEND",
      display: spentStr,
      sub,
    },
    groups: [
      {
        id: "openai-mtd",
        name: "OpenAI API Spend",
        description: "Current billing month",
        lowestRemaining: frac,
        buckets: [
          {
            id: "oai-month",
            name: budget > 0 ? "Monthly Budget Remaining" : "Month-to-Date Spend",
            window: "monthly",
            remainingFraction: frac,
            resetMs: nextMonth,
            description: budget > 0 ? `${spentStr} spent of $${budget.toFixed(2)}` : `${spentStr} spent this month`,
          },
        ],
      },
    ],
  };
}

export const openaiApiProvider = {
  id: "openai-api",
  code: "OAI",
  name: "OpenAI API",
  shortName: "OpenAI API",
  subtitle: "OpenAI Org Spend",
  optional: true,
  implemented: true,
  commandHint: "OpenAI /v1/organization/costs",
  launchCmd: null,
  async fetch({ exec, machine, profile }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.OPENAI_CONFIG_DIR) {
      env.OPENAI_CONFIG_DIR = profile.configDir;
    }

    const res = await runPython(exec, machine, OPENAI_API_FETCH_SCRIPT, [], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `OpenAI API helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "openai costs");
    if (!payload.ok) {
      throw new Error(payload.error || "OpenAI Admin API key not found");
    }
    const snap = normalizeOpenAiApi(payload, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
