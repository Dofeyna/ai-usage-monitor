import { parseJsonPayload, runPython } from "./runtime.js";

// Reference cloud API pricing (USD per 1M tokens) used to calculate how much
// running local LLMs (Ollama, LM Studio, or local models via coding agents)
// saved compared to equivalent cloud API usage. Each tier is the current model of
// that line at standard list prices (checked 2026-12-03); ids stay stable for saved prefs.
export const CLOUD_BENCHMARKS = [
  { id: "opus", label: "Claude Opus 5.5", shortLabel: "Opus", inPerM: 4.0, outPerM: 20.0 },
  { id: "sonnet", label: "Claude Sonnet 5.5", shortLabel: "Sonnet", inPerM: 2.0, outPerM: 10.0 },
  { id: "gpt5", label: "GPT-6.2 Sol / Codex", shortLabel: "GPT", inPerM: 2.0, outPerM: 10.0 },
  { id: "gemini", label: "Gemini 4 Neon", shortLabel: "Gemini", inPerM: 3.0, outPerM: 15.0 },
  { id: "mini", label: "Haiku 5.5 / GPT-6 Luna", shortLabel: "Mini", inPerM: 0.1, outPerM: 0.5 },
];

export const LOCAL_BASELINE_OPTIONS = [
  { id: "auto", label: "Auto" },
  { id: "sonnet", label: "Sonnet" },
  { id: "opus", label: "Opus" },
  { id: "gpt5", label: "GPT" },
  { id: "gemini", label: "Gemini" },
];

const BENCHMARK_MAP = Object.fromEntries(CLOUD_BENCHMARKS.map((b) => [b.id, b]));

export function autoMatchCloudBenchmark(modelName) {
  const m = String(modelName || "").toLowerCase();
  // Frontier / large reasoning local models -> Claude Opus tier
  if (
    /deepseek-r1|qwq|reasoning|thinking|\b(70b|72b|120b|123b|235b|405b|671b)\b/.test(m)
  ) {
    return BENCHMARK_MAP.opus;
  }
  // Mid-large coding / flagship open models -> Claude Sonnet tier
  if (
    /coder|codestral|devstral|qwen3|gpt-oss|deepseek|\b(27b|30b|32b|34b)\b/.test(m)
  ) {
    return BENCHMARK_MAP.sonnet;
  }
  // Compact and 7B-9B models (Gemma, Phi, ...) -> Mini tier
  if (
    /\b(0\.5b|1b|1\.5b|2b|3b|4b|7b|8b|9b)\b|tiny|nano|smollm|gemma|phi/.test(m)
  ) {
    return BENCHMARK_MAP.mini;
  }
  // General mid-size (12B-24B Llama/Mistral/Qwen) -> GPT / Codex tier
  return BENCHMARK_MAP.gpt5;
}

export function resolveCloudBenchmark(modelName, baselinePref = "auto") {
  if (baselinePref && baselinePref !== "auto" && BENCHMARK_MAP[baselinePref]) {
    return BENCHMARK_MAP[baselinePref];
  }
  return autoMatchCloudBenchmark(modelName);
}

export function computeBenchmarkCostUsd(inputTokens, outputTokens, benchmark) {
  if (!benchmark) return 0;
  const inp = Math.max(0, Number(inputTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  return (inp * benchmark.inPerM + out * benchmark.outPerM) / 1_000_000;
}

// Parses on-device numeric token counters for local LLMs (never reads prompt text):
// 1. LM Studio conversations (*.conversation.json stats blocks)
// 2. LM Studio server logs (server-logs/**/*.log prompt_tokens/completion_tokens)
// 3. Ollama server logs (~/.ollama/logs/server*.log prompt_eval_count / llama.cpp eval counts)
// 4. Local/open-weight models routed through Claude Code, Codex, or OpenCode logs
const LOCAL_LLM_SCRIPT = `
import datetime, glob, json, os, re, time

now_ts = time.time()
local_now = datetime.datetime.now()
today_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
week_start = now_ts - 7 * 86400
month_start = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0).timestamp()
earliest_cutoff = min(week_start, month_start)

home = os.path.expanduser("~")

def parse_ts(val, fallback=0.0):
    if not val:
        return fallback
    if isinstance(val, (int, float)):
        return val / 1000.0 if val > 1e12 else float(val)
    try:
        s = str(val).strip().replace("Z", "+00:00")
        return datetime.datetime.fromisoformat(s).timestamp()
    except Exception:
        return fallback

def clean_model(name):
    s = str(name or "local-model").strip()
    for prefix in ("ollama/", "lmstudio/", "local/", "openai/"):
        if s.lower().startswith(prefix):
            s = s[len(prefix):]
    if s.startswith(("/", "~/", "\\\\")) or re.match(r"^[A-Za-z]:[\\\\/]", s):
        s = re.split(r"[\\\\/]", s.rstrip("/\\\\"))[-1]
    elif "/" in s and len(s) > 28:
        s = s.split("/")[-1]
    if len(s) > 30:
        s = s[:29] + "…"
    return s or "local-model"

LOCAL_MODEL_RE = re.compile(
    r"(^|/)(ollama|lmstudio|local|llamacpp|vllm)/|"
    r":(latest|\d+(\.\d+)?b)\b|"
    r"(gguf|mlx|q4_k|q5_k|q6_k|q8_0|fp16|awq|exl2)|"
    r"\b(qwen|llama|deepseek-r1|qwq|gemma|mistral|mixtral|codestral|devstral|phi-?3|phi-?4|gpt-oss|starcoder|nemotron|granite|smollm|yi-)\b",
    re.I,
)

def is_local_model(name):
    if not name:
        return False
    s = str(name).strip().lower()
    if s.startswith("<"):
        return False
    if any(cloud in s for cloud in ("claude-", "gpt-4", "gpt-5", "o1-", "o3-", "gemini-", "grok-")):
        return bool(re.search(r"^(ollama|lmstudio|local)/", s))
    return bool(LOCAL_MODEL_RE.search(s))

def new_bucket():
    return {"input": 0, "output": 0, "tokens": 0, "turns": 0}

def add_bucket(b, inp, out):
    b["input"] += inp
    b["output"] += out
    b["tokens"] += inp + out
    b["turns"] += 1

models_map = {}

def record_local(runtime, ts, model_raw, inp, out):
    inp = max(0, int(inp or 0))
    out = max(0, int(out or 0))
    if inp + out <= 0 or ts < earliest_cutoff:
        return
    m = clean_model(model_raw)
    key = f"{runtime}::{m.lower()}"
    rec = models_map.get(key)
    if rec is None:
        rec = {
            "model": m,
            "runtime": runtime,
            "today": new_bucket(),
            "week": new_bucket(),
            "month": new_bucket(),
        }
        models_map[key] = rec
    if ts >= month_start:
        add_bucket(rec["month"], inp, out)
    if ts >= week_start:
        add_bucket(rec["week"], inp, out)
    if ts >= today_start:
        add_bucket(rec["today"], inp, out)

# 1. LM Studio directories (honoring ~/.lmstudio-home-pointer)
lms_dirs = []
pointer = os.path.join(home, ".lmstudio-home-pointer")
if os.path.isfile(pointer):
    try:
        p = open(pointer, "r", encoding="utf-8", errors="ignore").read().strip()
        if p and os.path.isdir(p):
            lms_dirs.append(p)
    except OSError:
        pass
for cand in (os.path.join(home, ".lmstudio"), os.path.join(home, ".cache", "lm-studio")):
    if os.path.isdir(cand) and cand not in lms_dirs:
        lms_dirs.append(cand)

def walk_lms_stats(node, default_model, default_ts, out_list):
    if isinstance(node, list):
        for item in node:
            walk_lms_stats(item, default_model, default_ts, out_list)
        return
    if not isinstance(node, dict):
        return
    m = (
        node.get("indexedModelIdentifier")
        or node.get("modelIdentifier")
        or node.get("identifier")
        or (node.get("model") if isinstance(node.get("model"), str) else None)
        or default_model
    )
    ts = parse_ts(node.get("createdAt") or node.get("timestamp") or node.get("lastUsedTime"), default_ts)
    stats = node.get("stats") if isinstance(node.get("stats"), dict) else None
    src = stats if stats else node
    p_tok = src.get("promptTokensCount")
    if p_tok is None:
        p_tok = src.get("prompt_tokens")
    c_tok = src.get("predictedTokensCount")
    if c_tok is None:
        c_tok = src.get("completion_tokens")
    if isinstance(p_tok, (int, float)) or isinstance(c_tok, (int, float)):
        inp = int(p_tok or 0)
        out = int(c_tok or 0)
        if inp + out > 0:
            out_list.append((ts, m, inp, out))
            return
    for k, v in node.items():
        if k in ("content", "text", "prompt", "systemPrompt", "attachments"):
            continue
        if isinstance(v, (dict, list)):
            walk_lms_stats(v, m, ts, out_list)

for ldir in lms_dirs:
    # 1a. LM Studio conversations/*.conversation.json
    for path in glob.glob(os.path.join(ldir, "conversations", "**", "*.json"), recursive=True):
        try:
            mtime = os.path.getmtime(path)
            if mtime < earliest_cutoff - 3600:
                continue
            with open(path, "r", encoding="utf-8", errors="ignore") as f:
                data = json.load(f)
        except Exception:
            continue
        found = []
        base_ts = parse_ts(data.get("lastUsedTime") or data.get("createdAt"), mtime) if isinstance(data, dict) else mtime
        base_model = "lmstudio-model"
        if isinstance(data, dict):
            lc = data.get("lastUsedModel") or {}
            if isinstance(lc, dict):
                base_model = lc.get("identifier") or lc.get("indexedModelIdentifier") or base_model
        walk_lms_stats(data, base_model, base_ts, found)
        for ts, m, inp, out in found:
            record_local("lmstudio", ts, m, inp, out)

    # 1b. LM Studio server-logs/**/*.log
    ts_re = re.compile(r"\[(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})")
    pt_re = re.compile(r'"prompt_tokens"\s*:\s*(\d+)')
    ct_re = re.compile(r'"completion_tokens"\s*:\s*(\d+)')
    mod_re = re.compile(r'"model"\s*:\s*"([^"]{2,120})"')
    for path in glob.glob(os.path.join(ldir, "server-logs", "**", "*.log"), recursive=True):
        try:
            mtime = os.path.getmtime(path)
            if mtime < earliest_cutoff - 3600:
                continue
            cur_ts = mtime
            cur_model = "lmstudio-model"
            with open(path, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    tm = ts_re.search(line)
                    if tm:
                        cur_ts = parse_ts(tm.group(1), cur_ts)
                    mm = mod_re.search(line)
                    if mm:
                        cur_model = mm.group(1)
                    if "prompt_tokens" in line or "completion_tokens" in line:
                        pm = pt_re.search(line)
                        cm = ct_re.search(line)
                        if pm or cm:
                            record_local(
                                "lmstudio",
                                cur_ts,
                                cur_model,
                                int(pm.group(1)) if pm else 0,
                                int(cm.group(1)) if cm else 0,
                            )
        except OSError:
            continue

# 2. Ollama server logs (~/.ollama/logs/server*.log)
ollama_log_dirs = [os.path.join(home, ".ollama", "logs")]
if os.environ.get("OLLAMA_LOGS"):
    ollama_log_dirs.insert(0, os.environ["OLLAMA_LOGS"])

iso_re = re.compile(r"(\d{4}[/-]\d{2}[/-]\d{2}[ T]\d{2}:\d{2}:\d{2})")
ol_mod_re = re.compile(r'(?:model=|loaded model |"model"\s*:\s*")([a-zA-Z0-9._:/-]{2,80})')
ol_pe_re = re.compile(r'"?prompt_eval_count"?\s*[:=]\s*(\d+)')
ol_ev_re = re.compile(r'"?eval_count"?\s*[:=]\s*(\d+)')
llama_prompt_re = re.compile(r"prompt eval time\s*=\s*[\d.]+\s*ms\s*/\s*(\d+)\s*tokens", re.I)
llama_eval_re = re.compile(r"(?<!prompt )eval time\s*=\s*[\d.]+\s*ms\s*/\s*(\d+)\s*tokens", re.I)

for odir in ollama_log_dirs:
    if not os.path.isdir(odir):
        continue
    for path in glob.glob(os.path.join(odir, "server*.log")):
        try:
            mtime = os.path.getmtime(path)
            if mtime < earliest_cutoff - 3600:
                continue
            cur_ts = mtime
            cur_model = "ollama-model"
            pending_prompt = 0
            with open(path, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    tm = iso_re.search(line)
                    if tm:
                        cur_ts = parse_ts(tm.group(1).replace("/", "-"), cur_ts)
                    mm = ol_mod_re.search(line)
                    if mm:
                        cand = mm.group(1).strip('"')
                        if not cand.startswith("/"):
                            cur_model = cand
                    pe = ol_pe_re.search(line)
                    ev = ol_ev_re.search(line)
                    if pe or ev:
                        record_local(
                            "ollama",
                            cur_ts,
                            cur_model,
                            int(pe.group(1)) if pe else 0,
                            int(ev.group(1)) if ev else 0,
                        )
                        continue
                    lp = llama_prompt_re.search(line)
                    if lp:
                        pending_prompt = int(lp.group(1))
                        continue
                    le = llama_eval_re.search(line)
                    if le:
                        record_local("ollama", cur_ts, cur_model, pending_prompt, int(le.group(1)))
                        pending_prompt = 0
        except OSError:
            continue

# 3. Local models used through Claude Code / Codex / OpenCode logs
claude_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")
claude_local_seen = {}
for path in glob.glob(os.path.join(claude_dir, "projects", "*", "*.jsonl")):
    try:
        if os.path.getmtime(path) < earliest_cutoff - 3600:
            continue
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
                model = msg.get("model") or ""
                if not is_local_model(model):
                    continue
                usage = msg.get("usage")
                if not isinstance(usage, dict):
                    continue
                ts = parse_ts(d.get("timestamp"))
                if ts < earliest_cutoff:
                    continue
                mid = msg.get("id") or d.get("uuid") or f"{path}:{ts}"
                inp = (
                    int(usage.get("input_tokens") or 0)
                    + int(usage.get("cache_read_input_tokens") or 0)
                    + int(usage.get("cache_creation_input_tokens") or 0)
                )
                out = int(usage.get("output_tokens") or 0)
                rt = "lmstudio" if "lmstudio" in model.lower() else "ollama"
                claude_local_seen[mid] = (rt, ts, model, inp, out)
    except OSError:
        continue

for rt, ts, model, inp, out in claude_local_seen.values():
    record_local(rt, ts, model, inp, out)

codex_dir = os.environ.get("CODEX_HOME") or os.path.join(home, ".codex")
for path in glob.glob(os.path.join(codex_dir, "sessions", "*", "*", "*", "*.jsonl")):
    try:
        if os.path.getmtime(path) < earliest_cutoff - 3600:
            continue
        model = ""
        last_tot = -1
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if "token_count" not in line and "turn_context" not in line:
                    continue
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                payload = d.get("payload")
                if not isinstance(payload, dict):
                    continue
                if d.get("type") == "turn_context" and payload.get("model"):
                    model = str(payload["model"])
                elif payload.get("type") == "token_count" and is_local_model(model):
                    info = payload.get("info")
                    if not isinstance(info, dict):
                        continue
                    tot = int((info.get("total_token_usage") or {}).get("total_tokens") or 0)
                    if tot <= 0 or tot == last_tot:
                        continue
                    last_tot = tot
                    ts = parse_ts(d.get("timestamp"))
                    if ts < earliest_cutoff:
                        continue
                    lu = info.get("last_token_usage") or {}
                    inp = int(lu.get("input_tokens") or 0)
                    out = int(lu.get("output_tokens") or 0)
                    rt = "lmstudio" if "lmstudio" in model.lower() else "ollama"
                    record_local(rt, ts, model, inp, out)
    except OSError:
        continue

opencode_dir = os.path.join(home, ".local", "share", "opencode", "storage", "message")
if os.path.isdir(opencode_dir):
    for path in glob.glob(os.path.join(opencode_dir, "**", "*.json"), recursive=True):
        try:
            mtime = os.path.getmtime(path)
            if mtime < earliest_cutoff - 3600:
                continue
            with open(path, "r", encoding="utf-8", errors="ignore") as f:
                d = json.load(f)
            if not isinstance(d, dict):
                continue
            prov = str(d.get("providerID") or d.get("provider") or "").lower()
            model = str(d.get("modelID") or d.get("model") or "")
            if prov not in ("ollama", "lmstudio", "local", "llamacpp", "vllm") and not is_local_model(model):
                continue
            tok = d.get("tokens")
            if not isinstance(tok, dict):
                continue
            inp = int(tok.get("input") or 0)
            out = int(tok.get("output") or 0) + int(tok.get("reasoning") or 0)
            ts = parse_ts((d.get("time") or {}).get("created") or d.get("createdAt"), mtime)
            rt = "lmstudio" if "lmstudio" in prov or "lmstudio" in model.lower() else "ollama"
            record_local(rt, ts, model or prov, inp, out)
        except Exception:
            continue

models_list = sorted(models_map.values(), key=lambda x: x["week"]["tokens"], reverse=True)
print(json.dumps({"ok": True, "models": models_list}))
`;

export async function fetchLocalLlmUsage({ exec, machine }) {
  const res = await runPython(exec, machine, LOCAL_LLM_SCRIPT, [], 10000);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "").trim() || `local LLM helper exited ${res.code}`);
  }
  const payload = parseJsonPayload(res.stdout, "local llm usage");
  return {
    machine: machine || null,
    fetchedAt: Date.now(),
    models: Array.isArray(payload.models) ? payload.models : [],
  };
}

/**
 * Aggregates raw local LLM token counters across one or more machines and
 * computes both per-model cloud savings (against auto-matched or user-chosen
 * cloud baseline) and a 4-way cloud model comparison matrix (Opus, Sonnet,
 * GPT, Gemini).
 */
export function summarizeLocalLlmSavings(rawList, { baseline = "auto", runtimeFilter = null } = {}) {
  const merged = new Map();
  for (const data of rawList || []) {
    if (!data || !Array.isArray(data.models)) continue;
    for (const m of data.models) {
      if (!m?.model) continue;
      if (runtimeFilter && m.runtime !== runtimeFilter) continue;
      const key = `${m.runtime || "local"}::${m.model.toLowerCase()}`;
      const prev = merged.get(key) || {
        model: m.model,
        runtime: m.runtime || "local",
        today: { input: 0, output: 0, tokens: 0, turns: 0 },
        week: { input: 0, output: 0, tokens: 0, turns: 0 },
        month: { input: 0, output: 0, tokens: 0, turns: 0 },
      };
      for (const win of ["today", "week", "month"]) {
        const s = m[win];
        if (!s) continue;
        prev[win].input += s.input || 0;
        prev[win].output += s.output || 0;
        prev[win].tokens += s.tokens || 0;
        prev[win].turns += s.turns || 0;
      }
      merged.set(key, prev);
    }
  }

  if (merged.size === 0) return null;

  const totals = {
    today: { input: 0, output: 0, tokens: 0, turns: 0, savedUsd: 0 },
    week: { input: 0, output: 0, tokens: 0, turns: 0, savedUsd: 0 },
    month: { input: 0, output: 0, tokens: 0, turns: 0, savedUsd: 0 },
  };

  const models = [];
  for (const m of merged.values()) {
    const bench = resolveCloudBenchmark(m.model, baseline);
    const todaySaved = computeBenchmarkCostUsd(m.today.input, m.today.output, bench);
    const weekSaved = computeBenchmarkCostUsd(m.week.input, m.week.output, bench);
    const monthSaved = computeBenchmarkCostUsd(m.month.input, m.month.output, bench);

    for (const [win, saved] of [
      ["today", todaySaved],
      ["week", weekSaved],
      ["month", monthSaved],
    ]) {
      totals[win].input += m[win].input;
      totals[win].output += m[win].output;
      totals[win].tokens += m[win].tokens;
      totals[win].turns += m[win].turns;
      totals[win].savedUsd += saved;
    }

    const vsCloud = CLOUD_BENCHMARKS.slice(0, 4).map((b) => ({
      id: b.id,
      label: b.shortLabel,
      weekUsd: computeBenchmarkCostUsd(m.week.input, m.week.output, b),
    }));

    models.push({
      model: m.model,
      runtime: m.runtime,
      benchmark: bench,
      today: { ...m.today, savedUsd: todaySaved },
      week: { ...m.week, savedUsd: weekSaved },
      month: { ...m.month, savedUsd: monthSaved },
      vsCloud,
    });
  }

  models.sort((a, b) => b.week.savedUsd - a.week.savedUsd || b.week.tokens - a.week.tokens);

  const cloudComparisonWeek = CLOUD_BENCHMARKS.slice(0, 4).map((b) => ({
    id: b.id,
    label: b.shortLabel,
    fullLabel: b.label,
    savedUsd: computeBenchmarkCostUsd(totals.week.input, totals.week.output, b),
    todayUsd: computeBenchmarkCostUsd(totals.today.input, totals.today.output, b),
    monthUsd: computeBenchmarkCostUsd(totals.month.input, totals.month.output, b),
  }));

  return {
    baseline,
    today: totals.today,
    week: totals.week,
    month: totals.month,
    models: models.slice(0, 6),
    cloudComparisonWeek,
  };
}
