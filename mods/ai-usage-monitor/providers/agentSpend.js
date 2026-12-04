// Per-tab spend: tokens and API-equivalent cost of the session each running
// agent terminal is on. Reads only numeric usage fields and model names from
// that one session's log (never message text), on the machine the agent runs on.
//
// Claude Code: ~/.claude/sessions/<pid>.json names the session the process is
// on, so the match is exact; its log is projects/*/<session>.jsonl plus the
// session's sub-agent logs. Codex: the rollout whose session_meta has the
// process's folder and starts when the process started (or the id passed to
// `codex resume`).
import { parseJsonPayload, runPython } from "./runtime.js";
import { PRICING_PY } from "./localTokens.js";

const AGENT_SPEND_SCRIPT = `
import datetime, glob, json, os, re, subprocess, sys, time
${PRICING_PY}

req = json.loads(sys.argv[1])
LIVE_PRICES.update(req.get("prices") or {})
home = os.path.expanduser("~")

def expand(dirs, default):
    out = []
    for d in (dirs or []) + [default]:
        p = os.path.expanduser(d)
        if p not in out and os.path.isdir(p):
            out.append(p)
    return out

claude_dirs = expand(req.get("claudeDirs"), os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude")
codex_dirs = expand(req.get("codexDirs"), os.environ.get("CODEX_HOME") or "~/.codex")

def proc_start(pid):
    try:
        out = subprocess.run(["ps", "-o", "lstart=", "-p", str(int(pid))], capture_output=True, text=True, timeout=5).stdout.strip()
        return time.mktime(time.strptime(" ".join(out.split()), "%a %b %d %H:%M:%S %Y")) if out else 0.0
    except Exception:
        return 0.0

UUID_RE = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")

def proc_cwd(pid):
    try:
        return os.readlink("/proc/%d/cwd" % int(pid))
    except OSError:
        pass
    try:
        out = subprocess.run(["lsof", "-a", "-p", str(int(pid)), "-d", "cwd", "-Fn"], capture_output=True, text=True, timeout=5).stdout
        for line in out.splitlines():
            if line.startswith("n") and len(line) > 1:
                return line[1:]
    except Exception:
        pass
    return ""

def proc_session_id(pid):
    try:
        raw = open("/proc/%d/cmdline" % int(pid), "rb").read().decode("utf-8", errors="ignore")
        for arg in raw.split("\\x00"):
            if UUID_RE.fullmatch(arg):
                return arg
    except OSError:
        pass
    try:
        out = subprocess.run(["ps", "-o", "args=", "-p", str(int(pid))], capture_output=True, text=True, timeout=5).stdout
        m = UUID_RE.search(out)
        if m:
            return m.group(0)
    except Exception:
        pass
    return ""

def bucket():
    return {"input": 0, "cacheRead": 0, "cacheWrite": 0, "output": 0, "costUsd": 0.0, "turns": 0, "model": None, "lastAt": 0.0}

def add(b, model, inp, cr, cw, out, ts):
    b["input"] += inp; b["cacheRead"] += cr; b["cacheWrite"] += cw; b["output"] += out
    b["costUsd"] += calc_cost(model, inp, cr, cw, out, ts)
    b["turns"] += 1
    if ts >= b["lastAt"]:
        b["lastAt"] = ts
        b["model"] = model

def claude_files(pid):
    for d in claude_dirs:
        try:
            sid = json.load(open(os.path.join(d, "sessions", "%d.json" % int(pid)))).get("sessionId")
        except Exception:
            continue
        if not sid or not re.match(r"^[0-9a-fA-F-]{8,}$", str(sid)):
            continue
        files = glob.glob(os.path.join(d, "projects", "*", sid + ".jsonl"))
        files += glob.glob(os.path.join(d, "projects", "*", sid, "subagents", "*.jsonl"))
        if files:
            return files
    return []

def claude_usage(files):
    b = bucket()
    seen = {}
    for path in files:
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
                    u = msg.get("usage") if isinstance(msg, dict) else None
                    if not isinstance(u, dict):
                        continue
                    model = msg.get("model") or "claude"
                    if str(model).startswith("<"):
                        continue
                    mid = msg.get("id") or d.get("uuid") or "%s:%s" % (path, d.get("timestamp"))
                    seen[mid] = (model, int(u.get("input_tokens") or 0), int(u.get("cache_read_input_tokens") or 0),
                                 int(u.get("cache_creation_input_tokens") or 0), int(u.get("output_tokens") or 0),
                                 parse_ts(d.get("timestamp")))
        except OSError:
            continue
    for model, inp, cr, cw, out, ts in seen.values():
        if inp + cr + cw + out > 0:
            add(b, model, inp, cr, cw, out, ts)
    return b

def codex_meta(path):
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            d = json.loads(f.readline())
        p = d.get("payload") or {}
        return parse_ts(p.get("timestamp") or d.get("timestamp")), str(p.get("cwd") or "")
    except Exception:
        return 0.0, ""

def codex_candidates(since):
    out = []
    day = datetime.date.fromtimestamp(max(since, 0) - 86400) if since else datetime.date.today()
    while day <= datetime.date.today() + datetime.timedelta(days=1):
        for d in codex_dirs:
            out += glob.glob(os.path.join(d, "sessions", "%04d" % day.year, "%02d" % day.month, "%02d" % day.day, "*.jsonl"))
        day += datetime.timedelta(days=1)
    return out

def codex_usage(path):
    b = bucket()
    model = "codex"
    last_tot = -1
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if "token_count" not in line and "turn_context" not in line:
                    continue
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                p = d.get("payload")
                if not isinstance(p, dict):
                    continue
                if d.get("type") == "turn_context" and p.get("model"):
                    model = str(p["model"])
                elif p.get("type") == "token_count" and isinstance(p.get("info"), dict):
                    tot = int((p["info"].get("total_token_usage") or {}).get("total_tokens") or 0)
                    if tot <= 0 or tot == last_tot:
                        continue
                    last_tot = tot
                    u = p["info"].get("last_token_usage") or {}
                    cr = int(u.get("cached_input_tokens") or 0)
                    inp = max(0, int(u.get("input_tokens") or 0) - cr)
                    add(b, model, inp, cr, int(u.get("cache_write_input_tokens") or 0), int(u.get("output_tokens") or 0),
                        parse_ts(d.get("timestamp")))
    except OSError:
        pass
    return b

agents = req.get("agents") or []
for a in agents:
    pid = a.get("pid")
    a["started"] = proc_start(pid) if pid else 0.0
    if a.get("kind") == "codex" and pid:
        if not a.get("cwd"):
            a["cwd"] = proc_cwd(pid) or None
        if not a.get("sessionId"):
            a["sessionId"] = proc_session_id(pid) or None

result = {}
claimed = set()
# Codex: newest process first, so an older one in the same folder doesn't take a newer session.
codex_agents = sorted([a for a in agents if a.get("kind") == "codex"], key=lambda a: -a["started"])
metas = {}
for a in codex_agents:
    session_id = a.get("sessionId") or ""
    path = None
    if re.fullmatch(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", session_id):
        for d in codex_dirs:
            hits = glob.glob(os.path.join(d, "sessions", "*", "*", "*", "*%s.jsonl" % session_id))
            if hits:
                path = hits[0]
                break
    if not path and a["started"]:
        best = None
        for c in codex_candidates(a["started"]):
            if c in claimed:
                continue
            if c not in metas:
                metas[c] = codex_meta(c)
            ts, cwd = metas[c]
            if ts < a["started"] - 5 or (a.get("cwd") and cwd and cwd != a["cwd"]):
                continue
            mtime = os.path.getmtime(c)
            if best is None or mtime > best[0]:
                best = (mtime, c)
        path = best[1] if best else None
    if path:
        claimed.add(path)
        result[a["key"]] = codex_usage(path)

for a in agents:
    if a.get("kind") == "claude" and a.get("pid"):
        files = claude_files(a["pid"])
        if files:
            result[a["key"]] = claude_usage(files)

out = {}
for key, b in result.items():
    tok = b["input"] + b["cacheRead"] + b["cacheWrite"] + b["output"]
    out[key] = {
        "tokens": tok, "input": b["input"], "cacheRead": b["cacheRead"], "cacheWrite": b["cacheWrite"],
        "output": b["output"], "costUsd": round(b["costUsd"], 4), "turns": b["turns"],
        "model": short_model(b["model"]) if b["model"] else None,
        "lastAt": int(b["lastAt"] * 1000) if b["lastAt"] else None,
    }
print(json.dumps({"ok": True, "byKey": out}))
`;

/** Which session-log reader fits an agent's reported app or program, if any. */
export function spendKind(agent) {
  const s = `${agent?.app || ""} ${agent?.program?.key || ""} ${agent?.program?.name || ""}`.toLowerCase();
  if (/claude/.test(s)) return "claude";
  if (/codex/.test(s)) return "codex";
  return null;
}

/**
 * `agents`: [{ key, kind, pid, cwd, sessionId }] for one machine. Resolves
 * { byKey: { key: { tokens, costUsd, model, turns, lastAt, ... } } }.
 */
export async function fetchAgentSpend({ exec, machine, agents, claudeDirs = [], codexDirs = [], prices = null }) {
  const res = await runPython(
    exec,
    machine,
    AGENT_SPEND_SCRIPT,
    [JSON.stringify({ agents, claudeDirs, codexDirs, prices: prices || {} })],
    15000,
  );
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "").trim() || `agent spend helper exited ${res.code}`);
  }
  const payload = parseJsonPayload(res.stdout, "agent spend");
  return { byKey: payload.byKey || {} };
}
