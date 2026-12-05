import { clampFraction, formatPercent, parseResetTime } from "../format.js";
import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Queries OpenCode Go rolling/weekly/monthly quotas and/or OpenCode Zen credit
// balance using existing local OpenCode credentials (opencode.db, auth.json, or
// OPENCODE_API_KEY). Zero tokens consumed; HTTPS to opencode.ai only.
const OPENCODE_FETCH_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"opencode.ai"}

import json, os, sqlite3, stat, sys, urllib.error, urllib.parse, urllib.request

home = os.path.expanduser("~")
custom_dir = os.environ.get("OPENCODE_CONFIG_DIR") or ""
data_dir = os.path.expanduser(custom_dir) if custom_dir else os.path.join(home, ".local", "share", "opencode")

go_key = (os.environ.get("OPENCODE_API_KEY") or "").strip()
console_token = ""
org_id = ""

def read_small_file(path, limit=65536):
    # A regular file only: never blocks on a FIFO or device, and a huge file is refused.
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0))
    except OSError:
        return None
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None
        data = os.read(fd, limit + 1)
        return None if len(data) > limit else data.decode("utf-8", "ignore")
    except OSError:
        return None
    finally:
        os.close(fd)

def extract_secret(raw):
    if isinstance(raw, str):
        s = raw.strip()
        if s.startswith("{"):
            try:
                raw = json.loads(s)
            except Exception:
                return s, ""
        else:
            return s, ""
    if not isinstance(raw, dict):
        return "", ""
    tok = (
        raw.get("key")
        or raw.get("apiKey")
        or raw.get("api_key")
        or raw.get("access")
        or raw.get("accessToken")
        or raw.get("token")
        or ""
    )
    meta = raw.get("metadata") if isinstance(raw.get("metadata"), dict) else {}
    oid = raw.get("orgID") or raw.get("orgId") or meta.get("orgID") or meta.get("orgId") or ""
    return str(tok).strip(), str(oid).strip()

db_path = os.path.join(data_dir, "opencode.db")
if os.path.isfile(db_path):
    try:
        # Percent-encode the path so "?", "#" or "%" in it can't change the URI's meaning.
        conn = sqlite3.connect("file:" + urllib.parse.quote(os.path.abspath(db_path)) + "?mode=ro", uri=True, timeout=3)
        cur = conn.cursor()
        rows = cur.execute(
            "SELECT integration_id, value FROM credential WHERE active = 1 AND integration_id IN ('opencode-go', 'opencode')"
        ).fetchall()
        conn.close()
        for iid, val in rows:
            tok, oid = extract_secret(val)
            if iid == "opencode-go" and tok and not go_key:
                go_key = tok
            elif iid == "opencode" and tok:
                if not console_token:
                    console_token = tok
                    org_id = oid or org_id
                if not go_key and not oid:
                    go_key = tok
    except Exception:
        pass

for cand in (
    os.path.join(data_dir, "auth.json"),
    os.path.join(home, ".config", "opencode", "auth.json"),
):
    if go_key and console_token:
        continue
    raw = read_small_file(cand, 1024 * 1024)
    if raw is None:
        continue
    try:
        d = json.loads(raw)
        if isinstance(d, dict):
            if not go_key and "opencode-go" in d:
                tok, _ = extract_secret(d.get("opencode-go"))
                if tok:
                    go_key = tok
            if "opencode" in d:
                tok, oid = extract_secret(d.get("opencode"))
                if tok and not console_token and oid:
                    console_token, org_id = tok, oid
                elif tok and not go_key:
                    go_key = tok
    except Exception:
        pass

if not go_key and not console_token:
    for fname in ("api_key", "key", "token"):
        v = (read_small_file(os.path.join(data_dir, fname)) or "").strip()
        if v:
            go_key = v
            break

if not go_key and not console_token:
    print(json.dumps({"ok": False, "error": "No OpenCode credentials found (sign in with 'opencode' or set OPENCODE_API_KEY)."}))
    sys.exit(0)

def get_json(url, headers):
    req = urllib.request.Request(url, headers=headers)
    with safe_urlopen(req, timeout=12) as resp:
        return json.loads(resp.read().decode("utf-8"))

go_data = None
zen_data = None
last_err = None

if go_key:
    headers = {
        "Authorization": f"Bearer {go_key}",
        "Accept": "application/json",
        "User-Agent": "ai-usage-monitor/1.0",
    }
    for url in (
        "https://opencode.ai/inference/go/v1/usage",
        "https://opencode.ai/zen/go/v1/usage",
    ):
        try:
            go_data = get_json(url, headers)
            break
        except urllib.error.HTTPError as e:
            last_err = f"OpenCode Go API returned HTTP {e.code}"
        except Exception as e:
            last_err = safe_error("OpenCode Go API", e)

if console_token and org_id:
    headers = {
        "Authorization": f"Bearer {console_token}",
        "x-org-id": org_id,
        "Accept": "application/json",
        "User-Agent": "ai-usage-monitor/1.0",
    }
    try:
        zen_data = get_json("https://opencode.ai/console/api/billing/status", headers)
    except urllib.error.HTTPError as e:
        if not go_data:
            last_err = f"OpenCode Zen API returned HTTP {e.code}"
    except Exception as e:
        if not go_data:
            last_err = safe_error("OpenCode Zen API", e)

if not go_data and not zen_data:
    print(json.dumps({"ok": False, "error": last_err or "Could not fetch OpenCode usage"}))
    sys.exit(0)

print(json.dumps({"ok": True, "go": go_data, "zen": zen_data}))
`;

function windowUsedPct(w) {
  if (!w || typeof w !== "object") return null;
  for (const k of ["percent", "usagePercent", "usedPercent", "used_percent"]) {
    if (typeof w[k] === "number" && Number.isFinite(w[k])) return w[k];
  }
  const used = Number(w.usedMicroCents ?? w.used_micro_cents);
  const lim = Number(w.limitMicroCents ?? w.limit_micro_cents);
  if (Number.isFinite(used) && Number.isFinite(lim) && lim > 0) {
    return (used / lim) * 100;
  }
  return null;
}

function windowResetMs(w, now) {
  if (!w || typeof w !== "object") return null;
  for (const k of ["resetsAt", "resetAt", "resets_at", "reset_at", "resets"]) {
    const ms = parseResetTime(w[k]);
    if (ms) return ms;
  }
  for (const k of ["resetInSec", "reset_in_sec", "resetIn", "reset_in", "resetsInSec"]) {
    const n = Number(w[k]);
    if (Number.isFinite(n) && n > 0) return now + n * 1000;
  }
  return null;
}

function normalizeOpenCode(payload, machine) {
  const now = Date.now();
  const goRaw = payload.go?.usage || payload.go || null;
  const zenRaw = payload.zen || null;

  const buckets = [];
  let lowestRemaining = 1;
  let nextResetMs = null;

  const track = (frac, resetMs) => {
    if (frac < lowestRemaining) lowestRemaining = frac;
    if (resetMs && resetMs > now && (nextResetMs === null || resetMs < nextResetMs)) {
      nextResetMs = resetMs;
    }
  };

  if (goRaw && typeof goRaw === "object") {
    const slots = [
      ["rolling", "5-Hour Window", "5h"],
      ["weekly", "Weekly Window", "weekly"],
      ["monthly", "Monthly Window", "monthly"],
      ["month", "Monthly Window", "monthly"],
    ];
    const seenWin = new Set();
    for (const [key, label, win] of slots) {
      const w = goRaw[key];
      if (!w || seenWin.has(win)) continue;
      const usedPct = windowUsedPct(w);
      if (usedPct === null) continue;
      seenWin.add(win);
      const frac = clampFraction(1 - usedPct / 100);
      const resetMs = windowResetMs(w, now);
      track(frac, resetMs);
      const usedUsd =
        typeof w.usedMicroCents === "number" && typeof w.limitMicroCents === "number" && w.limitMicroCents > 0
          ? `$${(w.usedMicroCents / 1e8).toFixed(2)} of $${(w.limitMicroCents / 1e8).toFixed(2)}`
          : "";
      buckets.push({
        id: `opc-${win}`,
        name: label,
        window: win,
        remainingFraction: frac,
        resetMs: resetMs && resetMs > now ? resetMs : null,
        description: usedUsd,
      });
    }
  }

  let zenBalUsd = null;
  if (zenRaw && typeof zenRaw.balanceMicroCents === "number") {
    zenBalUsd = zenRaw.balanceMicroCents / 1e8;
    if (buckets.length === 0) {
      const frac = clampFraction(zenBalUsd / 10);
      lowestRemaining = frac;
      buckets.push({
        id: "opc-zen",
        name: "Zen Balance",
        window: "plan",
        remainingFraction: frac,
        resetMs: null,
        description: `$${zenBalUsd.toFixed(2)} remaining`,
      });
    }
  }

  if (buckets.length === 0) {
    throw new Error("No OpenCode Go quota windows or Zen balance returned.");
  }

  const plan = goRaw && zenBalUsd !== null ? "Go + Zen" : goRaw ? "OpenCode Go" : "OpenCode Zen";
  const balStr = zenBalUsd !== null ? `$${zenBalUsd.toFixed(2)}` : null;

  return {
    providerId: "opencode",
    machine: machine || null,
    account: { label: null, email: null, plan },
    fetchedAt: now,
    lowestRemaining,
    nextResetMs,
    summary: goRaw ? formatPercent(lowestRemaining) : balStr,
    note: "Read-only query to OpenCode Go / Zen endpoints on opencode.ai using existing local OpenCode credentials.",
    credits: balStr
      ? { label: "ZEN BALANCE", display: balStr, sub: plan }
      : { label: "PLAN", display: "Go", sub: "Rolling 5h · weekly · monthly" },
    groups: [
      {
        id: "opencode-plan",
        name: plan,
        description: "OpenCode quota windows",
        lowestRemaining,
        buckets,
      },
    ],
  };
}

export const opencodeProvider = {
  id: "opencode",
  code: "OPC",
  name: "OpenCode",
  shortName: "OpenCode",
  subtitle: "OpenCode Go & Zen",
  optional: true,
  implemented: true,
  commandHint: "OpenCode opencode.ai usage",
  launchCmd: ["opencode"],
  async fetch({ exec, machine, profile }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.OPENCODE_CONFIG_DIR) {
      env.OPENCODE_CONFIG_DIR = profile.configDir;
    }
    const res = await runPython(exec, machine, OPENCODE_FETCH_SCRIPT, [], 15000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `OpenCode helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "opencode usage");
    if (!payload.ok) {
      throw new Error(payload.error || "OpenCode credentials not found");
    }
    const snap = normalizeOpenCode(payload, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
