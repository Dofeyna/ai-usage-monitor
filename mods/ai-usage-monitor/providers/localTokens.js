import { parseJsonPayload, runPython } from "./runtime.js";

// Parses local Claude Code, Codex, and Antigravity numeric token usage logs on-device
// (never reads prompt text — only numeric token counters, model names, timestamps, and
// project folder basenames) for Today, Last 7 Days, and Month-to-Date (MTD):
// - Total tokens, cache hit %, API-equivalent USD ("Subscription ROI")
// - Top models by 7d API-equivalent cost
// - Per-project today & 7d breakdown (matched against the active Herdr space folder)
/** Python helpers shared by the log readers: reference API prices, cost, timestamps. */
export const PRICING_PY = `
# Per-million-token reference API pricing (USD): (input, cache_read, cache_write, output)
def model_rates(model):
    m = (model or "").lower()
    if "opus" in m:
        return (15.0, 1.5, 18.75, 75.0)
    if "haiku" in m:
        return (0.8, 0.08, 1.0, 4.0)
    if "claude" in m or "sonnet" in m:
        return (3.0, 0.3, 3.75, 15.0)
    if "flash" in m:
        return (0.15, 0.0375, 0.15, 0.6)
    if "gemini" in m or "neon" in m or "carbon" in m:
        return (1.25, 0.3125, 1.25, 10.0)
    if "o3" in m or "o1" in m:
        return (10.0, 2.5, 10.0, 40.0)
    if "mini" in m or "nano" in m:
        return (0.25, 0.025, 0.25, 2.0)
    if "codex" in m or "gpt-5" in m or "gpt-4" in m:
        return (2.5, 0.25, 2.5, 10.0)
    return (3.0, 0.3, 3.75, 15.0)

def short_model(model):
    m = str(model or "unknown").strip()
    if len(m) > 26:
        m = m[:25] + "…"
    return m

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
`;

const LOCAL_TOKENS_SCRIPT = `
import datetime, glob, json, os, sys, time

${PRICING_PY}
now_ts = time.time()
local_now = datetime.datetime.now()
today_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
week_start = now_ts - 7 * 86400
month_start = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0).timestamp()
earliest_cutoff = min(week_start, month_start)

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
    "claude": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "codex": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "antigravity": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
}
projects = {}
models_week = {}

home = os.path.expanduser("~")
claude_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")
codex_dir = os.environ.get("CODEX_HOME") or os.path.join(home, ".codex")
agy_brain = os.path.join(home, ".gemini", "antigravity-cli", "brain")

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

def record_turn(prov_id, ts, model, inp, cr, cw, out, proj):
    tok = inp + cr + cw + out
    if ts < earliest_cutoff or tok <= 0:
        return
    if str(model or "").startswith("<"):
        return
    cost = calc_cost(model, inp, cr, cw, out)
    if ts >= month_start:
        add_to(providers_out[prov_id]["month"], inp, cr, cw, out, cost)
    if ts >= week_start:
        add_to(providers_out[prov_id]["week"], inp, cr, cw, out, cost)
        mlabel = short_model(model)
        mrec = models_week.setdefault(mlabel, {"model": mlabel, "provider": prov_id, "costUsd": 0.0, "tokens": 0})
        mrec["costUsd"] += cost
        mrec["tokens"] += tok
        prec = projects.setdefault(proj, {
            "name": proj,
            "todayUsd": 0.0, "todayTokens": 0, "todayIn": 0, "todayCr": 0,
            "weekUsd": 0.0, "weekTokens": 0,
        })
        prec["weekUsd"] += cost
        prec["weekTokens"] += tok
    if ts >= today_start:
        add_to(providers_out[prov_id]["today"], inp, cr, cw, out, cost)
        prec = projects.setdefault(proj, {
            "name": proj,
            "todayUsd": 0.0, "todayTokens": 0, "todayIn": 0, "todayCr": 0,
            "weekUsd": 0.0, "weekTokens": 0,
        })
        prec["todayUsd"] += cost
        prec["todayTokens"] += tok
        prec["todayIn"] += inp + cr + cw
        prec["todayCr"] += cr

# 1. Claude Code local JSONL logs (deduplicated by message.id)
claude_seen = {}
for path in glob.glob(os.path.join(claude_dir, "projects", "*", "*.jsonl")):
    try:
        if os.path.getmtime(path) < earliest_cutoff - 3600:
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
                if ts < earliest_cutoff:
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
                    proj,
                )
    except OSError:
        continue

for ts, model, inp, cr, cw, out, proj in claude_seen.values():
    record_turn("claude", ts, model, inp, cr, cw, out, proj)

# 2. Codex local JSONL session logs
for path in glob.glob(os.path.join(codex_dir, "sessions", "*", "*", "*", "*.jsonl")):
    try:
        if os.path.getmtime(path) < earliest_cutoff - 3600:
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
                    if ts < earliest_cutoff:
                        continue
                    last_u = info.get("last_token_usage") or {}
                    total_in = int(last_u.get("input_tokens") or 0)
                    cr = int(last_u.get("cached_input_tokens") or 0)
                    cw = int(last_u.get("cache_write_input_tokens") or 0)
                    inp = max(0, total_in - cr)
                    out = int(last_u.get("output_tokens") or 0)
                    record_turn("codex", ts, model, inp, cr, cw, out, proj)
    except OSError:
        continue

# 3. Antigravity local transcript.jsonl logs (numeric token fields only)
for path in glob.glob(os.path.join(agy_brain, "*", ".system_generated", "logs", "transcript.jsonl")):
    try:
        if os.path.getmtime(path) < earliest_cutoff - 3600:
            continue
    except OSError:
        continue
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if '"input_tokens"' not in line:
                    continue
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if d.get("type") != "PLANNER_RESPONSE":
                    continue
                ts = parse_ts(d.get("created_at"))
                if ts < earliest_cutoff:
                    continue
                model = d.get("model") or "gemini"
                inp = int(d.get("input_tokens") or 0)
                cr = int(d.get("cache_read_tokens") or 0)
                out = int(d.get("output_tokens") or 0)
                if inp + cr + out <= 0:
                    continue
                record_turn("antigravity", ts, model, inp, cr, 0, out, "antigravity")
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
total_month = new_bucket()
out_prov = {}
for k, v in providers_out.items():
    for field in ("input", "cacheRead", "cacheWrite", "output", "costUsd", "turns"):
        total_today[field] += v["today"][field]
        total_week[field] += v["week"][field]
        total_month[field] += v["month"][field]
    out_prov[k] = {
        "today": finalize_bucket(v["today"]),
        "week": finalize_bucket(v["week"]),
        "month": finalize_bucket(v["month"]),
    }

top_projects = sorted(projects.values(), key=lambda x: x["weekUsd"], reverse=True)[:5]
clean_projects = []
by_project = {}
for p in projects.values():
    cp = {
        "name": p["name"],
        "todayUsd": round(p["todayUsd"], 2),
        "todayTokens": p["todayTokens"],
        "todayCachePct": round((p["todayCr"] / p["todayIn"]) * 100) if p["todayIn"] > 0 else 0,
        "costUsd": round(p["weekUsd"], 2),
        "tokens": p["weekTokens"],
    }
    by_project[p["name"].lower()] = cp
for p in top_projects:
    clean_projects.append(by_project[p["name"].lower()])

top_models = sorted(models_week.values(), key=lambda x: x["costUsd"], reverse=True)[:4]
for tm in top_models:
    tm["costUsd"] = round(tm["costUsd"], 2)

print(json.dumps({
    "ok": True,
    "today": finalize_bucket(total_today),
    "week": finalize_bucket(total_week),
    "month": finalize_bucket(total_month),
    "byProvider": out_prov,
    "topProjects": clean_projects,
    "byProject": by_project,
    "topModels": top_models,
}))
`;

export async function fetchLocalTokens({ exec, machine }) {
  const res = await runPython(exec, machine, LOCAL_TOKENS_SCRIPT, [], 12000);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "").trim() || `local tokens helper exited ${res.code}`);
  }
  const payload = parseJsonPayload(res.stdout, "local tokens");
  return {
    machine: machine || null,
    fetchedAt: Date.now(),
    today: payload.today,
    week: payload.week,
    month: payload.month,
    byProvider: payload.byProvider || {},
    topProjects: Array.isArray(payload.topProjects) ? payload.topProjects : [],
    byProject: payload.byProject || {},
    topModels: Array.isArray(payload.topModels) ? payload.topModels : [],
  };
}
