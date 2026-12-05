import { clampFraction } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Queries Moonshot / Kimi's official /v1/users/me/balance endpoint using
// MOONSHOT_API_KEY (or ~/.moonshot/api_key). Supports global (.ai) and CN (.cn).
const KIMI_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"api.moonshot.ai", "api.moonshot.cn"}

import json, os, sys, urllib.request, urllib.error

home = os.path.expanduser("~")
cfg_dir = os.environ.get("MOONSHOT_CONFIG_DIR") or os.path.join(home, ".moonshot")

api_key = (os.environ.get("MOONSHOT_API_KEY") or os.environ.get("KIMI_API_KEY") or "").strip()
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
    print(json.dumps({"ok": False, "error": "MOONSHOT_API_KEY not found (set env or ~/.moonshot/api_key)."}))
    sys.exit(0)

# One region per key: set MOONSHOT_REGION=cn for a China-region key. No fallback to the
# other region, so the key is only ever sent to the endpoint you chose.
endpoints = [pick_region("MOONSHOT", {"global": "https://api.moonshot.ai", "cn": "https://api.moonshot.cn"}, "/v1/users/me/balance")]

last_err = "Moonshot balance API failed"
for url in endpoints:
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "User-Agent": "ai-usage-monitor/1.0",
        },
    )
    try:
        with safe_urlopen(req, timeout=10) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            if body.get("status") is True or "data" in body:
                cur = "USD" if ".ai/" in url else "CNY"
                print(json.dumps({"ok": True, "currency": cur, "data": body.get("data") or {}}))
                sys.exit(0)
    except urllib.error.HTTPError as e:
        last_err = f"Moonshot API returned HTTP {e.code}" + (f" (key for the other region? set MOONSHOT_REGION)" if e.code in (401, 403) else "")
    except Exception as e:
        last_err = safe_error("Moonshot API", e)

print(json.dumps({"ok": False, "error": last_err}))
`;

function fmtMoney(val, cur) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "0.00";
  const sym = cur === "CNY" ? "¥" : "$";
  return `${sym}${n.toFixed(2)}`;
}

function normalizeKimi(payload, machine) {
  const now = Date.now();
  const d = payload.data || {};
  const cur = payload.currency || "USD";
  const avail = Number(d.available_balance ?? 0);
  const cash = Number(d.cash_balance ?? 0);
  const voucher = Number(d.voucher_balance ?? 0);
  const frac = clampFraction(avail / 10);
  const balStr = fmtMoney(avail, cur);

  return {
    providerId: "kimi",
    machine: machine || null,
    account: {
      label: avail > 0 ? "API Active" : "Empty",
      email: null,
      plan: `Moonshot (${cur})`,
    },
    fetchedAt: now,
    lowestRemaining: frac,
    nextResetMs: null,
    summary: balStr,
    note: "Read-only balance from Moonshot/Kimi's /v1/users/me/balance endpoint using MOONSHOT_API_KEY or ~/.moonshot/api_key.",
    credits: {
      label: "BALANCE",
      display: balStr,
      sub: `Cash ${fmtMoney(cash, cur)} · Voucher ${fmtMoney(voucher, cur)}`,
    },
    groups: [
      {
        id: "kimi-balance",
        name: "Moonshot / Kimi Balance",
        description: "Prepaid API credit wallet",
        lowestRemaining: frac,
        buckets: [
          {
            id: "kimi-avail",
            name: "Available Balance",
            window: "plan",
            remainingFraction: frac,
            resetMs: null,
            description: `Cash ${fmtMoney(cash, cur)} · Voucher ${fmtMoney(voucher, cur)}`,
          },
        ],
      },
    ],
  };
}

export const kimiProvider = {
  id: "kimi",
  code: "KMI",
  name: "Kimi / Moonshot",
  shortName: "Kimi",
  subtitle: "Moonshot API Balance",
  optional: true,
  implemented: true,
  commandHint: "Moonshot /v1/users/me/balance",
  launchCmd: null,
  async fetch({ exec, machine, profile }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.MOONSHOT_CONFIG_DIR) {
      env.MOONSHOT_CONFIG_DIR = profile.configDir;
    }

    const res = await runPython(exec, machine, KIMI_FETCH_SCRIPT, [], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `Kimi helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "kimi balance");
    if (!payload.ok) {
      throw new Error(payload.error || "Moonshot API key not found");
    }
    const snap = normalizeKimi(payload, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
