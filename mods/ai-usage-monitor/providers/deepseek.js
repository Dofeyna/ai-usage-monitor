import { clampFraction } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Queries DeepSeek's official read-only /user/balance endpoint using DEEPSEEK_API_KEY
// or ~/.deepseek/api_key (zero tokens consumed).
const DEEPSEEK_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"api.deepseek.com"}

import json, os, sys, urllib.request, urllib.error

home = os.path.expanduser("~")
cfg_dir = os.environ.get("DEEPSEEK_CONFIG_DIR") or os.path.join(home, ".deepseek")

api_key = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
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
    print(json.dumps({"ok": False, "error": "DEEPSEEK_API_KEY not found (set env or ~/.deepseek/api_key)."}))
    sys.exit(0)

req = urllib.request.Request(
    "https://api.deepseek.com/user/balance",
    headers={
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
        "User-Agent": "ai-usage-monitor/1.0",
    },
)
try:
    with safe_urlopen(req, timeout=12) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        print(json.dumps({"ok": True, "data": data}))
except urllib.error.HTTPError as e:
    print(json.dumps({"ok": False, "error": f"DeepSeek API returned HTTP {e.code}"}))
except Exception as e:
    print(json.dumps({"ok": False, "error": safe_error("DeepSeek API", e)}))
`;

function fmtCurrency(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return "0.00";
  const sym = currency === "CNY" ? "¥" : currency === "USD" ? "$" : `${currency || ""} `;
  return `${sym}${n.toFixed(2)}`;
}

function normalizeDeepSeek(data, machine) {
  const now = Date.now();
  const infos = Array.isArray(data?.balance_infos) ? data.balance_infos : [];
  const primary = infos.find((b) => b.currency === "USD") || infos[0] || null;
  if (!primary) {
    throw new Error("No balance info returned by DeepSeek API.");
  }

  const total = Number(primary.total_balance ?? 0);
  const granted = Number(primary.granted_balance ?? 0);
  const toppedUp = Number(primary.topped_up_balance ?? 0);
  const currency = primary.currency || "USD";
  // Map prepaid balance to a practical health meter (full at >= $10, warning <= $2, critical <= $0.50).
  const frac = data?.is_available === false ? 0 : clampFraction(total / 10);
  const balStr = fmtCurrency(total, currency);

  const buckets = infos.map((b, i) => {
    const t = Number(b.total_balance ?? 0);
    const cur = b.currency || "USD";
    return {
      id: `dsk-${cur.toLowerCase()}-${i}`,
      name: `${cur} Balance`,
      window: "plan",
      remainingFraction: data?.is_available === false ? 0 : clampFraction(t / 10),
      resetMs: null,
      description: `Topped-up ${fmtCurrency(b.topped_up_balance ?? 0, cur)} · Granted ${fmtCurrency(b.granted_balance ?? 0, cur)}`,
    };
  });

  return {
    providerId: "deepseek",
    machine: machine || null,
    account: {
      label: data?.is_available === false ? "Depleted" : "API Active",
      email: null,
      plan: `${currency} Prepaid`,
    },
    fetchedAt: now,
    lowestRemaining: frac,
    nextResetMs: null,
    summary: balStr,
    note: "Read-only balance from DeepSeek's official /user/balance endpoint using DEEPSEEK_API_KEY or ~/.deepseek/api_key.",
    credits: {
      label: "BALANCE",
      display: balStr,
      sub: `Top-up ${fmtCurrency(toppedUp, currency)} · Free ${fmtCurrency(granted, currency)}`,
    },
    groups: [
      {
        id: "deepseek-balance",
        name: "DeepSeek API Balance",
        description: "Prepaid API wallet",
        lowestRemaining: frac,
        buckets,
      },
    ],
  };
}

export const deepseekProvider = {
  id: "deepseek",
  code: "DSK",
  name: "DeepSeek",
  shortName: "DeepSeek",
  subtitle: "DeepSeek API Balance",
  optional: true,
  implemented: true,
  commandHint: "DeepSeek /user/balance",
  launchCmd: null,
  async fetch({ exec, machine, profile }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.DEEPSEEK_CONFIG_DIR) {
      env.DEEPSEEK_CONFIG_DIR = profile.configDir;
    }

    const res = await runPython(exec, machine, DEEPSEEK_FETCH_SCRIPT, [], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `DeepSeek helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "deepseek balance");
    if (!payload.ok) {
      throw new Error(payload.error || "DeepSeek API key not found");
    }
    const snap = normalizeDeepSeek(payload.data, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
