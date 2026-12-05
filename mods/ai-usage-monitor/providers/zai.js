import { clampFraction, formatPercent, parseResetTime } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Queries Z.ai / Zhipu GLM Coding Plan's official read-only quota endpoint
// using ZAI_API_KEY / ZHIPU_API_KEY (or ~/.zai/api_key).
const ZAI_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"api.z.ai", "open.bigmodel.cn"}

import json, os, sys, urllib.request, urllib.error

home = os.path.expanduser("~")
cfg_dir = os.environ.get("ZAI_CONFIG_DIR") or os.path.join(home, ".zai")

api_key = (os.environ.get("ZAI_API_KEY") or os.environ.get("ZHIPU_API_KEY") or "").strip()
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
    print(json.dumps({"ok": False, "error": "ZAI_API_KEY not found (set env or ~/.zai/api_key)."}))
    sys.exit(0)

# One region per key: set ZAI_REGION=cn for a China-region key. No fallback to the
# other region, so the key is only ever sent to the endpoint you chose.
urls = [pick_region("ZAI", {"global": "https://api.z.ai", "cn": "https://open.bigmodel.cn"}, "/api/monitor/usage/quota/limit")]

last_err = "Z.ai quota API failed"
for url in urls:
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
            if body.get("success") is True or "data" in body:
                print(json.dumps({"ok": True, "data": body.get("data") or body}))
                sys.exit(0)
    except urllib.error.HTTPError as e:
        last_err = f"Z.ai API returned HTTP {e.code}" + (f" (key for the other region? set ZAI_REGION)" if e.code in (401, 403) else "")
    except Exception as e:
        last_err = safe_error("Z.ai API", e)

print(json.dumps({"ok": False, "error": last_err}))
`;

function normalizeZai(data, machine) {
  const now = Date.now();
  const limits = Array.isArray(data?.limits) ? data.limits : [];
  const plan = data?.level || data?.planName || "GLM Coding";
  const buckets = [];
  let lowestRemaining = 1;
  let nextResetMs = null;

  for (let i = 0; i < limits.length; i++) {
    const l = limits[i];
    if (!l || typeof l !== "object") continue;
    let remFrac = 1;
    if (typeof l.percentage === "number") {
      remFrac = clampFraction(1 - l.percentage / 100);
    } else if (typeof l.usage === "number" && l.usage > 0 && typeof l.remaining === "number") {
      remFrac = clampFraction(l.remaining / l.usage);
    }
    const resetMs = parseResetTime(l.nextResetTime || l.resetTime);
    if (remFrac < lowestRemaining) lowestRemaining = remFrac;
    if (resetMs && resetMs > now && (nextResetMs === null || resetMs < nextResetMs)) {
      nextResetMs = resetMs;
    }

    const typeLabel =
      l.type === "TOKENS_LIMIT"
        ? "Token Quota"
        : l.type === "TIME_LIMIT"
          ? "MCP / Tool Calls"
          : l.type || `Limit ${i + 1}`;
    const winKey = l.unit === 3 && l.number === 5 ? "5h" : l.unit === 6 ? "weekly" : "plan";

    buckets.push({
      id: `zai-${i}`,
      name: typeLabel,
      window: winKey,
      remainingFraction: remFrac,
      resetMs: resetMs && resetMs > now ? resetMs : null,
      description:
        typeof l.currentValue === "number" && typeof l.usage === "number"
          ? `${l.currentValue} / ${l.usage} used`
          : "",
    });
  }

  if (buckets.length === 0) {
    throw new Error("No Z.ai quota windows returned for this API key.");
  }

  return {
    providerId: "zai",
    machine: machine || null,
    account: { label: null, email: null, plan: String(plan) },
    fetchedAt: now,
    lowestRemaining,
    nextResetMs,
    summary: formatPercent(lowestRemaining),
    note: "Read-only query to Z.ai / Zhipu GLM Coding Plan /api/monitor/usage/quota/limit using ZAI_API_KEY or ~/.zai/api_key.",
    credits: { label: "PLAN", display: String(plan), sub: "Z.ai GLM Coding Plan" },
    groups: [
      {
        id: "zai-coding",
        name: `Z.ai ${plan}`,
        description: "GLM Coding Plan rolling quota windows",
        lowestRemaining,
        buckets,
      },
    ],
  };
}

export const zaiProvider = {
  id: "zai",
  code: "ZAI",
  name: "Z.ai (GLM)",
  shortName: "Z.ai",
  subtitle: "GLM Coding Plan",
  optional: true,
  implemented: true,
  commandHint: "Z.ai /api/monitor/usage/quota/limit",
  launchCmd: null,
  async fetch({ exec, machine, profile }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.ZAI_CONFIG_DIR) {
      env.ZAI_CONFIG_DIR = profile.configDir;
    }

    const res = await runPython(exec, machine, ZAI_FETCH_SCRIPT, [], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `Z.ai helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "z.ai quota");
    if (!payload.ok) {
      throw new Error(payload.error || "Z.ai API key not found");
    }
    const snap = normalizeZai(payload.data, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
