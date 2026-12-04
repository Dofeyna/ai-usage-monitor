import { clampFraction, formatPercent, parseResetTime } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Reads Cursor's local access token (read-only from state.vscdb) and queries
// Cursor's /api/usage endpoint for monthly fast/premium request quotas.
const CURSOR_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"www.cursor.com"}

import base64, json, os, sqlite3, sys, urllib.request, urllib.error

home = os.path.expanduser("~")
custom_dir = os.environ.get("CURSOR_CONFIG_DIR") or ""

db_candidates = []
if custom_dir:
    c = os.path.expanduser(custom_dir)
    if os.path.isfile(c):
        db_candidates.append(c)
    else:
        db_candidates.append(os.path.join(c, "User", "globalStorage", "state.vscdb"))
        db_candidates.append(os.path.join(c, "state.vscdb"))
else:
    if sys.platform == "darwin":
        db_candidates.append(os.path.join(home, "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb"))
    else:
        db_candidates.append(os.path.join(home, ".config", "Cursor", "User", "globalStorage", "state.vscdb"))

include_identity = len(sys.argv) > 1 and sys.argv[1] == "1"
token = (os.environ.get("CURSOR_ACCESS_TOKEN") or "").strip()
email = None

if not token:
    for db_path in db_candidates:
        if not os.path.isfile(db_path):
            continue
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=3)
            cur = conn.cursor()
            row = cur.execute("SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken'").fetchone()
            if row and row[0]:
                token = str(row[0]).strip()
            if include_identity:
                erow = cur.execute("SELECT value FROM ItemTable WHERE key = 'cursorAuth/cachedEmail'").fetchone()
                if erow and erow[0]:
                    email = str(erow[0]).strip()
            conn.close()
            if token:
                break
        except Exception:
            pass

if not token:
    print(json.dumps({"ok": False, "error": "Cursor login not found (sign in to Cursor first)."}))
    sys.exit(0)

# Extract sub (user id) from JWT payload for the WorkosCursorSessionToken cookie.
user_id = None
try:
    parts = token.split(".")
    if len(parts) >= 2:
        pad = parts[1] + "=" * (-len(parts[1]) % 4)
        claims = json.loads(base64.urlsafe_b64decode(pad))
        sub = claims.get("sub") or ""
        if "|" in sub:
            user_id = sub.split("|", 1)[1]
        elif sub:
            user_id = sub
        if include_identity and not email and claims.get("email"):
            email = claims.get("email")
except Exception:
    pass

headers = {
    "Accept": "application/json",
    "User-Agent": "ai-usage-monitor/1.0",
    "Authorization": f"Bearer {token}",
}
if user_id:
    headers["Cookie"] = f"WorkosCursorSessionToken={user_id}%3A%3A{token}"

url = f"https://www.cursor.com/api/usage?user={user_id}" if user_id else "https://www.cursor.com/api/usage"
req = urllib.request.Request(url, headers=headers)
try:
    with safe_urlopen(req, timeout=12) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        print(json.dumps({"ok": True, "email": email, "data": data}))
except urllib.error.HTTPError as e:
    print(json.dumps({"ok": False, "error": f"Cursor usage API returned HTTP {e.code}"}))
except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)}))
`;

function normalizeCursor(payload, machine) {
  const now = Date.now();
  const data = payload.data || {};
  const startMs = parseResetTime(data.startOfMonth);
  let resetMs = null;
  if (startMs) {
    const d = new Date(startMs);
    d.setMonth(d.getMonth() + 1);
    resetMs = d.getTime();
  }

  const buckets = [];
  let lowestRemaining = 1;
  let primarySummary = null;

  for (const [modelKey, info] of Object.entries(data)) {
    if (!info || typeof info !== "object") continue;
    const used = Number(info.numRequests ?? 0);
    const max = Number(info.maxRequestUsage ?? 0);
    if (!Number.isFinite(max) || max <= 0) continue;
    const rem = Math.max(0, max - used);
    const frac = clampFraction(rem / max);
    if (frac < lowestRemaining) lowestRemaining = frac;
    if (!primarySummary) primarySummary = `${rem}/${max}`;
    buckets.push({
      id: `cur-${modelKey}`,
      name: modelKey.replace(/-/g, " ").toUpperCase(),
      window: "monthly",
      remainingFraction: frac,
      resetMs: resetMs && resetMs > now ? resetMs : null,
      description: `${rem} / ${max} requests left`,
    });
  }

  if (buckets.length === 0) {
    throw new Error("No Cursor request pools returned for this account.");
  }

  return {
    providerId: "cursor",
    machine: machine || null,
    account: {
      email: payload.email || null,
      label: null,
      plan: "Cursor",
    },
    fetchedAt: now,
    lowestRemaining,
    nextResetMs: resetMs && resetMs > now ? resetMs : null,
    summary: formatPercent(lowestRemaining),
    note: "Read-only query to Cursor's /api/usage using your local Cursor desktop login token.",
    credits: {
      label: "REQUESTS LEFT",
      display: primarySummary || formatPercent(lowestRemaining),
      sub: "Monthly fast requests",
    },
    groups: [
      {
        id: "cursor-usage",
        name: "Cursor Monthly Requests",
        description: "Premium fast request pools",
        lowestRemaining,
        buckets,
      },
    ],
  };
}

export const cursorProvider = {
  id: "cursor",
  code: "CUR",
  name: "Cursor",
  shortName: "Cursor",
  subtitle: "Cursor AI Subscription",
  optional: true,
  implemented: true,
  commandHint: "Cursor /api/usage",
  launchCmd: ["cursor"],
  async fetch({ exec, machine, profile, includeIdentity = false }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.CURSOR_CONFIG_DIR) {
      env.CURSOR_CONFIG_DIR = profile.configDir;
    }

    const res = await runPython(exec, machine, CURSOR_FETCH_SCRIPT, [includeIdentity ? "1" : "0"], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `Cursor helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "cursor usage");
    if (!payload.ok) {
      throw new Error(payload.error || "Cursor not configured");
    }
    const snap = normalizeCursor(payload, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
