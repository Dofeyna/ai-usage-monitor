import { clampFraction } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Queries Vercel AI Gateway's official read-only GET /v1/credits endpoint using
// AI_GATEWAY_API_KEY (or ~/.vercel-ai/api_key).
const VERCEL_GW_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"ai-gateway.vercel.sh"}

import json, os, sys, urllib.request, urllib.error

home = os.path.expanduser("~")
cfg_dir = os.environ.get("VERCEL_AI_CONFIG_DIR") or os.path.join(home, ".vercel-ai")

api_key = (os.environ.get("AI_GATEWAY_API_KEY") or "").strip()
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
    print(json.dumps({"ok": False, "error": "AI_GATEWAY_API_KEY not found (set env or ~/.vercel-ai/api_key)."}))
    sys.exit(0)

req = urllib.request.Request(
    "https://ai-gateway.vercel.sh/v1/credits",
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
    print(json.dumps({"ok": False, "error": f"Vercel AI Gateway returned HTTP {e.code}"}))
except Exception as e:
    print(json.dumps({"ok": False, "error": safe_error("Vercel AI Gateway", e)}))
`;

function normalizeVercelGateway(data, machine) {
  const now = Date.now();
  const balance = Number(data?.balance ?? 0);
  const totalUsed = Number(data?.total_used ?? 0);
  const total = balance + totalUsed;
  const frac = total > 0 ? clampFraction(balance / total) : clampFraction(balance / 10);
  const balStr = `$${balance.toFixed(2)}`;
  const usedStr = `$${totalUsed.toFixed(2)}`;

  return {
    providerId: "vercel-gateway",
    machine: machine || null,
    account: { label: null, email: null, plan: "AI Gateway" },
    fetchedAt: now,
    lowestRemaining: frac,
    nextResetMs: null,
    summary: balStr,
    note: "Read-only balance from Vercel AI Gateway's /v1/credits endpoint using AI_GATEWAY_API_KEY or ~/.vercel-ai/api_key.",
    credits: {
      label: "BALANCE",
      display: balStr,
      sub: `${usedStr} total used`,
    },
    groups: [
      {
        id: "vercel-gw-credits",
        name: "Vercel AI Gateway Credits",
        description: "Prepaid unified model gateway balance",
        lowestRemaining: frac,
        buckets: [
          {
            id: "vcl-balance",
            name: "Remaining Credits",
            window: "plan",
            remainingFraction: frac,
            resetMs: null,
            description: `${balStr} remaining · ${usedStr} spent`,
          },
        ],
      },
    ],
  };
}

export const vercelGatewayProvider = {
  id: "vercel-gateway",
  code: "VCL",
  name: "Vercel AI",
  shortName: "Vercel AI",
  subtitle: "Vercel AI Gateway Credits",
  optional: true,
  implemented: true,
  commandHint: "Vercel AI /v1/credits",
  launchCmd: null,
  async fetch({ exec, machine, profile }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.VERCEL_AI_CONFIG_DIR) {
      env.VERCEL_AI_CONFIG_DIR = profile.configDir;
    }

    const res = await runPython(exec, machine, VERCEL_GW_FETCH_SCRIPT, [], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `Vercel AI helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "vercel gateway credits");
    if (!payload.ok) {
      throw new Error(payload.error || "AI_GATEWAY_API_KEY not found");
    }
    const snap = normalizeVercelGateway(payload.data, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
