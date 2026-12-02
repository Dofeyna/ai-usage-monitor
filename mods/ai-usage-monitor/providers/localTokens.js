import { parseJsonPayload, runPython } from "./runtime.js";

// Parses local Claude Code (~/.claude/projects/*/*.jsonl) and Codex (~/.codex/sessions/*/*/*/*.jsonl)
// numeric token usage counters for Today and Last 7 Days to compute:
// - Total tokens & cache hit ratio (cache_read / (input + cache_read + cache_write))
// - API-equivalent dollar value ("Subscription ROI")
// - Top projects by 7-day API-equivalent spend (folder basename only, never reads prompts)
const LOCAL_TOKENS_SCRIPT = `
import datetime, glob, json, os, sys, time

# Per-million-token reference API pricing (USD): (input, cache_read, cache_write, output)
def model_rates(model):
    m = (model or "").lower()
    if "opus" in m:
        return (15.0, 1.5, 18.75, 75.0)
    if "haiku" in m:
        return (0.8, 0.08, 1.0, 4.0)
    if "claude" in m or "sonnet" in m:
        return (3.0, 0.3, 3.75, 15.0)
    if "o3" in m or "o1" in m:
        return (10.0, 2.5, 10.0, 40.0)
    if "mini" in m or "nano" in m:
        return (0.25, 0.025, 0.25, 2.0)
    if "codex" in m or "gpt-5" in m or "gpt-4" in m:
        return (2.5, 0.25, 2.5, 10.0)
    return (3.0, 0.3, 3.75, 15.0)

def calc_cost(model, inp, cache_read, cache_write, out):
    r_in, r_cr, r_cw, r_out = model_rates(model)
    return (inp * r_in + cache_read * r_cr + cache_write * r_cw + out * r_out) / 1_000_000.0

def parse_ts(val):
    if not val:
        return 0.0
    if isinstance(val, (int, float)):
        return val / 1000.0 if val > 1e12 else float(val)
    try:
        s = str(val).replace("Z", "+00:00")
        return datetime.datetime.fromisoformat(s).timestamp()
    except Exception:
        return 0.0

now_ts = time.time()
local_now = datetime.datetime.now()
today_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
week_start = now_ts - 7 * 86400

def new_bucket():
    return {"input": 0, "cacheRead": 0, "cacheWrite": 0, "output": 0, "costUsd": 0.0, "turns": 0}

def add_to(b, inp, cr, cw, out, cost):
    b["input"] += inp
    b["cacheRead"] += cr
    b["cacheWrite"] += cw
    b["output"] += out
    b["costUsd"] += cost
    b["turns"] += 1

providers_out = {
    "claude": {"today": new_bucket(), "week": new_bucket()},
    "codex": {"today": new_bucket(), "week": new_bucket()},
}
projects = {}

home = os.path.expanduser("~")
claude_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")
codex_dir = os.environ.get("CODEX_HOME") or os.path.join(home, ".codex")

def clean_project(cwd, fallback_slug=""):
    c = (cwd or "").rstrip("/")
    if c:
        if c == home or c == "~":
            return "~"
        return os.path.basename(c) or "~"
    home_slug = home.replace("/", "-")
    if fallback_slug == home_slug:
        return "~"
    if fallback_slug.startswith(home_slug + "-"):
        return fallback_slug[len(home_slug) + 1:].split("-")[-1] or "~"
    return fallback_slug.split("-")[-1] or "session"

# 1. Claude Code local JSONL logs (deduplicated by message.id so streaming chunks aren't double-counted)
claude_seen = {}
for path in glob.glob(os.path.join(claude_dir, "projects", "*", "*.jsonl")):
    try:
        if os.path.getmtime(path) < week_start - 3600:
            continue
    except OSError:
        continue
    proj_slug = os.path.basename(os.path.dirname(path))
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if '"usage"' not in line:
                    continue
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                msg = d.get("message")
                if not isinstance(msg, dict):
                    continue
                usage = msg.get("usage")
                if not isinstance(usage, dict):
                    continue
                ts = parse_ts(d.get("timestamp"))
                if ts < week_start:
                    continue
                mid = msg.get("id") or d.get("uuid") or f"{path}:{ts}"
                proj = clean_project(d.get("cwd"), proj_slug)
                claude_seen[mid] = (
                    ts,
                    msg.get("model") or "claude",
                    int(usage.get("input_tokens") or 0),
                    int(usage.get("cache_read_input_tokens") or 0),
                    int(usage.get("cache_creation_input_tokens") or 0),
                    int(usage.get("output_tokens") or 0),
                    proj or "session",
                )
    except OSError:
        continue

for ts, model, inp, cr, cw, out, proj in claude_seen.values():
    cost = calc_cost(model, inp, cr, cw, out)
    add_to(providers_out["claude"]["week"], inp, cr, cw, out, cost)
    if ts >= today_start:
        add_to(providers_out["claude"]["today"], inp, cr, cw, out, cost)
    p = projects.setdefault(proj, {"name": proj, "costUsd": 0.0, "tokens": 0})
    p["costUsd"] += cost
    p["tokens"] += inp + cr + cw + out

# 2. Codex local JSONL session logs (last_token_usage per unique total_tokens)
for path in glob.glob(os.path.join(codex_dir, "sessions", "*", "*", "*", "*.jsonl")):
    try:
        if os.path.getmtime(path) < week_start - 3600:
            continue
    except OSError:
        continue
    proj = "codex"
    model = "codex"
    last_tot = -1
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if "token_count" not in line and "session_meta" not in line and "turn_context" not in line:
                    continue
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                payload = d.get("payload")
                if not isinstance(payload, dict):
                    continue
                ptype = payload.get("type")
                if d.get("type") == "session_meta" and payload.get("cwd"):
                    proj = clean_project(str(payload["cwd"]), "codex")
                elif d.get("type") == "turn_context" and payload.get("model"):
                    model = str(payload["model"])
                elif ptype == "token_count":
                    info = payload.get("info")
                    if not isinstance(info, dict):
                        continue
                    tot = info.get("total_token_usage") or {}
                    tot_n = int(tot.get("total_tokens") or 0)
                    if tot_n <= 0 or tot_n == last_tot:
                        continue
                    last_tot = tot_n
                    ts = parse_ts(d.get("timestamp"))
                    if ts < week_start:
                        continue
                    last_u = info.get("last_token_usage") or {}
                    total_in = int(last_u.get("input_tokens") or 0)
                    cr = int(last_u.get("cached_input_tokens") or 0)
                    cw = int(last_u.get("cache_write_input_tokens") or 0)
                    inp = max(0, total_in - cr)
                    out = int(last_u.get("output_tokens") or 0)
                    cost = calc_cost(model, inp, cr, cw, out)
                    add_to(providers_out["codex"]["week"], inp, cr, cw, out, cost)
                    if ts >= today_start:
                        add_to(providers_out["codex"]["today"], inp, cr, cw, out, cost)
                    p = projects.setdefault(proj, {"name": proj, "costUsd": 0.0, "tokens": 0})
                    p["costUsd"] += cost
                    p["tokens"] += inp + cr + cw + out
    except OSError:
        continue

def finalize_bucket(b):
    total_tok = b["input"] + b["cacheRead"] + b["cacheWrite"] + b["output"]
    in_total = b["input"] + b["cacheRead"] + b["cacheWrite"]
    cache_pct = round((b["cacheRead"] / in_total) * 100) if in_total > 0 else 0
    return {
        "tokens": total_tok,
        "input": b["input"],
        "cacheRead": b["cacheRead"],
        "cacheWrite": b["cacheWrite"],
        "output": b["output"],
        "cacheHitPct": cache_pct,
        "costUsd": round(b["costUsd"], 2),
        "turns": b["turns"],
    }

total_today = new_bucket()
total_week = new_bucket()
out_prov = {}
for k, v in providers_out.items():
    for field in ("input", "cacheRead", "cacheWrite", "output", "costUsd", "turns"):
        total_today[field] += v["today"][field]
        total_week[field] += v["week"][field]
    out_prov[k] = {
        "today": finalize_bucket(v["today"]),
        "week": finalize_bucket(v["week"]),
    }

top_projects = sorted(projects.values(), key=lambda x: x["costUsd"], reverse=True)[:4]
for tp in top_projects:
    tp["costUsd"] = round(tp["costUsd"], 2)

print(json.dumps({
    "ok": True,
    "today": finalize_bucket(total_today),
    "week": finalize_bucket(total_week),
    "byProvider": out_prov,
    "topProjects": top_projects,
}))
`;

export async function fetchLocalTokens({ exec, machine }) {
  const res = await runPython(exec, machine, LOCAL_TOKENS_SCRIPT, [], 10000);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "").trim() || `local tokens helper exited ${res.code}`);
  }
  const payload = parseJsonPayload(res.stdout, "local tokens");
  return {
    machine: machine || null,
    fetchedAt: Date.now(),
    today: payload.today,
    week: payload.week,
    byProvider: payload.byProvider || {},
    topProjects: Array.isArray(payload.topProjects) ? payload.topProjects : [],
  };
}
