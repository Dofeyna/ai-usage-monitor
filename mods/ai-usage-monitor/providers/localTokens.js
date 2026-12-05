import { parseJsonPayload, runPython } from "./runtime.js";

// Parses local Claude Code, Codex, and Antigravity numeric token usage logs on-device
// (never reads prompt text — only numeric token counters, model names, timestamps, and
// project folder basenames) for Today, Last 7 Days, and Month-to-Date (MTD):
// - Total tokens, cache hit %, API-equivalent USD ("Subscription ROI")
// - Top models by 7d API-equivalent cost
// - Per-project today & 7d breakdown (matched against the active Herdr space folder)
/** Python helpers shared by the log readers: reference API prices, cost, timestamps. */
export const PRICING_PY = `
# Per-million-token reference API pricing (USD): (input, cache_read, cache_write, output).
# Standard (non-batch) list prices, checked 2026-12-03 against platform.claude.com/docs/en/about-claude/pricing,
# developers.openai.com/api/docs/pricing and aistudio.google.com/docs/pricing. cache_write is the shortest
# cache tier (Claude 5m, OpenAI 30m); Gemini bills cache storage instead, so writes count as input.
import re as _re

CLAUDE_RATES = {
    # family: [(min version, rates)], newest first; a version picks the first entry at or below it
    "fable": [(5.2, (8.0, 0.2, 10.0, 40.0)), (5.1, (10.0, 0.25, 12.5, 50.0)), (0.0, (10.0, 1.0, 12.5, 50.0))],
    "opus": [(5.5, (4.0, 0.2, 5.0, 20.0)), (4.5, (5.0, 0.5, 6.25, 25.0)), (0.0, (15.0, 1.5, 18.75, 75.0))],
    "sonnet": [(5.5, (2.0, 0.1, 2.5, 10.0)), (5.0, (2.0, 0.2, 2.5, 10.0)), (0.0, (3.0, 0.3, 3.75, 15.0))],
    "haiku": [(5.5, (0.1, 0.01, 0.125, 0.5)), (4.5, (1.0, 0.1, 1.25, 5.0)), (3.5, (0.8, 0.08, 1.0, 4.0)),
              (0.0, (0.25, 0.03, 0.3, 1.25))],
}
CLAUDE_RATES["mythos"] = CLAUDE_RATES["fable"]
HAIKU_55_LONG = (0.5, 0.05, 0.625, 2.5)  # Haiku 5.5 prompts over 100k tokens

# (version, tier, rates, has long-context tier above 272k: 2x input/cache, 1.5x output)
OPENAI_RATES = [
    (6.2, "astra", (8.0, 0.4, 10.0, 40.0), True),
    (6.2, "sol", (2.0, 0.1, 2.5, 10.0), True),
    (6.1, "sol", (2.0, 0.1, 2.5, 10.0), True),
    (6.1, "terra", (1.0, 0.05, 1.25, 5.0), True),
    (6.0, "astra", (10.0, 1.0, 12.5, 50.0), True),
    (6.0, "sol", (2.0, 0.2, 2.5, 10.0), True),
    (6.0, "luna", (0.1, 0.01, 0.125, 0.5), True),
    (5.6, "sol", (5.0, 0.5, 6.25, 30.0), True),
    (5.6, "terra", (2.0, 0.2, 2.5, 12.0), True),
    (5.6, "luna", (0.2, 0.02, 0.25, 1.2), True),
    (5.5, "", (5.0, 0.5, 5.0, 30.0), True),
    (5.5, "pro", (30.0, 30.0, 30.0, 180.0), True),
    (5.4, "", (2.5, 0.25, 2.5, 15.0), True),
    (5.4, "pro", (30.0, 30.0, 30.0, 180.0), True),
    (5.4, "mini", (0.75, 0.075, 0.75, 4.5), False),
    (5.4, "nano", (0.2, 0.02, 0.2, 1.25), False),
    (5.3, "", (1.75, 0.175, 1.75, 14.0), False),  # gpt-5.3-codex
    (5.2, "", (1.75, 0.175, 1.75, 14.0), False),
    (5.2, "pro", (21.0, 21.0, 21.0, 168.0), False),
    (5.0, "", (1.25, 0.125, 1.25, 10.0), False),
    (5.0, "pro", (15.0, 15.0, 15.0, 120.0), False),
    (5.0, "mini", (0.25, 0.025, 0.25, 2.0), False),
    (5.0, "nano", (0.05, 0.005, 0.05, 0.4), False),
]

GEMINI_FLASH_2026 = (0.75, 0.075, 0.75, 3.75)
GEMINI_FLASH_2027 = (1.5, 0.15, 1.5, 7.5)  # Gemini 3.6 / 3.8 Flash from 2027-01-01
GEMINI_FLASH_RISE = 1798761600.0  # 2027-01-01T00:00:00Z

def _ver(m, pattern):
    hit = _re.search(pattern, m)
    if not hit:
        return None
    major = int(hit.group(1))
    minor = hit.group(2)
    return major + (int(minor) / 10.0 if minor else 0.0)

def _long(rates):
    return (rates[0] * 2, rates[1] * 2, rates[2] * 2, rates[3] * 1.5)

# Current list prices from models.dev when the mod passes them in (see priceList.js):
# { model id: [input, cache_read, cache_write, output, tier_above, tier_rates] }. Exact ids
# only; anything it doesn't list uses the table above.
LIVE_PRICES = {}

def _live_rates(m, prompt):
    if not LIVE_PRICES:
        return None
    k = _re.sub(r"\\[[^\\]]*\\]$", "", m.strip())
    k = k.rsplit("/", 1)[-1]
    for cand in (k, _re.sub(r"-\\d{8}$", "", k), _re.sub(r"-(minimal|low|medium|high|xhigh|max)$", "", k)):
        row = LIVE_PRICES.get(cand)
        if isinstance(row, list) and len(row) >= 4 and all(isinstance(x, (int, float)) for x in row[:4]):
            tier = row[5] if len(row) > 5 else None
            if isinstance(tier, list) and len(tier) >= 4 and row[4] and prompt > row[4]:
                return tuple(float(x) for x in tier[:4])
            return tuple(float(x) for x in row[:4])
    return None

def model_rates(model, prompt=0, ts=0.0):
    m = str(model or "").lower()
    live = _live_rates(m, prompt)
    if live:
        return live
    for fam, table in CLAUDE_RATES.items():
        if fam not in m:
            continue
        # claude-opus-5-5, claude-opus-4-1-20250805, claude-3-5-sonnet-20241022
        v = _ver(m, fam + r"[-_. ]?(\\d)(?!\\d)(?:[-_.](\\d)(?!\\d))?")
        if v is None:
            v = _ver(m, r"claude-(\\d)(?:[-.](\\d)(?!\\d))?-" + fam)
        if v is None:
            v = 99.0
        for min_v, rates in table:
            if v >= min_v:
                if fam == "haiku" and min_v == 5.5 and prompt > 100_000:
                    return HAIKU_55_LONG
                return rates
    if "gemini" in m or any(k in m for k in ("neon", "carbon", "argon", "hydrogen")):
        if "carbon" in m or "argon" in m:
            return (4.0, 0.2, 4.0, 20.0)
        if "hydrogen" in m:
            return (1.5, 0.075, 1.5, 7.5)
        if "neon" in m:
            return (3.0, 0.15, 3.0, 15.0)
        if "live" in m:
            return (0.75, 0.75, 0.75, 4.5)
        v = _ver(m, r"gemini-(\\d)(?:\\.(\\d))?") or 4.0
        if "flash-lite" in m or "flash-8b" in m:
            return (0.3, 0.03, 0.3, 2.5) if v >= 3.5 else (0.25, 0.025, 0.25, 1.5)
        if "flash" in m:
            if v >= 3.6:
                return GEMINI_FLASH_2027 if (ts or time.time()) >= GEMINI_FLASH_RISE else GEMINI_FLASH_2026
            return (0.5, 0.05, 0.5, 3.0)
        if "pro" in m:
            return (4.0, 0.4, 4.0, 18.0) if prompt > 200_000 else (2.0, 0.2, 2.0, 12.0)
        return (3.0, 0.15, 3.0, 15.0)  # unknown Gemini 4 model: Neon
    v = _ver(m, r"gpt-(\\d)(?:\\.(\\d))?")
    if v is not None and v >= 5:
        tier = ""
        for t in ("astra", "sol", "terra", "luna", "pro", "mini", "nano"):
            if t in m:
                tier = t
                break
        rows = [r for r in OPENAI_RATES if r[1] == tier] or [r for r in OPENAI_RATES if r[1] == ""]
        older = [r for r in rows if r[0] <= v + 1e-9]
        row = max(older, key=lambda r: r[0]) if older else min(rows, key=lambda r: r[0])
        return _long(row[2]) if row[3] and prompt > 272_000 else row[2]
    if "o3" in m or "o1" in m:
        return (10.0, 2.5, 10.0, 40.0)
    if "mini" in m or "nano" in m:
        return (0.25, 0.025, 0.25, 2.0)
    if "codex" in m or "gpt-4" in m:
        return (2.5, 0.25, 2.5, 10.0)
    return (3.0, 0.3, 3.75, 15.0)

def short_model(model):
    m = str(model or "unknown").strip()
    if len(m) > 26:
        m = m[:25] + "…"
    return m

def calc_cost(model, inp, cache_read, cache_write, out, ts=0.0):
    # Prices apply per request; the prompt size picks long-context tiers.
    r_in, r_cr, r_cw, r_out = model_rates(model, inp + cache_read + cache_write, ts)
    return (inp * r_in + cache_read * r_cr + cache_write * r_cw + out * r_out) / 1_000_000.0

def calc_cache_saved(model, inp, cache_read, cache_write, ts=0.0):
    if cache_read <= 0:
        return 0.0
    r_in, r_cr, _r_cw, _r_out = model_rates(model, inp + cache_read + cache_write, ts)
    return (cache_read * max(0.0, r_in - r_cr)) / 1_000_000.0

def parse_ts(val):
    # Seconds since the epoch, or 0.0 for anything that isn't a usable time.
    if not val or isinstance(val, bool):
        return 0.0
    if isinstance(val, (int, float)):
        v = float(val)
        v = v / 1000.0 if v > 1e12 else v
        return v if 0 < v < 4102444800 else 0.0
    try:
        s = str(val)[:64].strip().replace("Z", "+00:00")
        # Python 3.9's fromisoformat takes only 3 or 6 fractional digits.
        s = _re.sub(r"\\.(\\d+)", lambda m: "." + (m.group(1) + "000000")[:6], s, count=1)
        v = datetime.datetime.fromisoformat(s).timestamp()
        return v if 0 < v < 4102444800 else 0.0
    except Exception:
        return 0.0
`;

/**
 * Python helpers for reading usage logs: regular files under the intended roots
 * only (no symlinks followed), per-record validation so one malformed row is
 * skipped instead of failing the scan, bounded time/bytes per run, and per-file
 * progress kept in ~/.cache/ai-usage-monitor so a growing log is read only from
 * where the last run stopped (a replaced or truncated file is read again).
 */
export const SCAN_PY = `
# Shared log-scanning helpers: bounded work, regular files only, and per-file
# progress kept between runs so a growing log is read from where it stopped.
import fnmatch as _fnmatch, hashlib as _hashlib, json as _sjson, os as _sos, stat as _sstat
import tempfile as _stempfile, time as _stime

MAX_JSON_BYTES = 64 * 1024 * 1024    # whole-file JSON logs larger than this are skipped
MAX_LINE_BYTES = 8 * 1024 * 1024     # a longer JSONL record is skipped
MAX_FILES = 50000                    # per discovery root
MAX_STATE_BYTES = 256 * 1024 * 1024
SCAN_START = _stime.time()
SCAN_SECONDS = 6.0                   # stop reading new bytes after this (well under the 20 s helper timeout: state load/save and totals come on top); the rest is read next run
SCAN_BYTES = [1024 * 1024 * 1024]    # and after this many bytes
scan_partial = [False]
STATE_VERSION = 1

def scan_over():
    if SCAN_BYTES[0] <= 0 or _stime.time() - SCAN_START > SCAN_SECONDS:
        scan_partial[0] = True
        return True
    return False

def num(v):
    """A non-negative token count, or 0 for anything that isn't one."""
    if v is None or isinstance(v, bool):
        return 0
    if isinstance(v, int):
        return v if 0 <= v < 10 ** 15 else 0
    if isinstance(v, float):
        return int(v) if 0 <= v < 1e15 else 0
    if isinstance(v, str):
        s = v.strip()
        return int(s) if s.isascii() and s.isdigit() and len(s) < 16 else 0
    return 0

def text(v, limit=400):
    return v[:limit] if isinstance(v, str) else ""

def obj(v):
    return v if isinstance(v, dict) else {}

def each(items, fn):
    """fn(item) -> list of records, per item; one bad item never stops the rest."""
    out = []
    if not isinstance(items, list):
        return out
    for item in items:
        try:
            got = fn(item)
        except Exception:
            continue
        if got:
            out.extend(got)
    return out

def _name_ok(name, pat):
    if name.startswith(".") and not pat.startswith("."):
        return False
    return _fnmatch.fnmatchcase(name, pat)

def find_files(root, pattern):
    """[(path, lstat)] of regular files under root matching pattern ("a/*/b.jsonl",
    or "**/*.json" for any depth). Never follows a symlinked folder or file below
    root, so every result is inside it."""
    out = []
    try:
        real = _sos.path.realpath(root)
        if not _sos.path.isdir(real):
            return out
    except Exception:
        return out
    recursive = pattern.startswith("**/")
    parts = [pattern[3:]] if recursive else pattern.split("/")
    last = len(parts) - 1
    for dirpath, dirnames, filenames in _sos.walk(real, followlinks=False):
        rel = _sos.path.relpath(dirpath, real)
        level = 0 if rel == "." else rel.count(_sos.sep) + 1
        if recursive:
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            fpat = parts[0]
        elif level < last:
            dirnames[:] = sorted(d for d in dirnames if _name_ok(d, parts[level]))
            continue
        else:
            dirnames[:] = []
            if level > last:
                continue
            fpat = parts[last]
        for fn in sorted(filenames):
            if not _name_ok(fn, fpat):
                continue
            full = _sos.path.join(dirpath, fn)
            try:
                st = _sos.lstat(full)
            except OSError:
                continue
            if _sstat.S_ISREG(st.st_mode):
                out.append((full, st))
                if len(out) >= MAX_FILES:
                    scan_partial[0] = True
                    return out
    return out

def regular_stat(path):
    try:
        st = _sos.lstat(path)
    except OSError:
        return None
    return st if _sstat.S_ISREG(st.st_mode) else None

def open_regular(path):
    """Binary file object for a regular file, without following a final symlink
    or blocking on a FIFO or device; None otherwise."""
    flags = _sos.O_RDONLY | getattr(_sos, "O_NOFOLLOW", 0) | getattr(_sos, "O_NONBLOCK", 0)
    try:
        fd = _sos.open(path, flags)
    except OSError:
        return None
    try:
        if _sstat.S_ISREG(_sos.fstat(fd).st_mode):
            return _sos.fdopen(fd, "rb")
    except Exception:
        pass
    try:
        _sos.close(fd)
    except OSError:
        pass
    return None

def read_json_file(path, limit=MAX_JSON_BYTES):
    f = open_regular(path)
    if f is None:
        return None
    try:
        with f:
            raw = f.read(limit + 1)
        if len(raw) > limit:
            return None
        SCAN_BYTES[0] -= len(raw)
        return _sjson.loads(raw.decode("utf-8", "ignore"))
    except Exception:
        return None

def _mtime_ns(st):
    return getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9))

def _same_file(ent, st):
    return isinstance(ent, dict) and ent.get("dev") == st.st_dev and ent.get("ino") == st.st_ino

def _head_hash(f, n):
    f.seek(0)
    return _hashlib.sha256(f.read(min(n, 4096))).hexdigest()[:32]

def _keep(recs, cutoff):
    if cutoff is None:
        return recs
    out = []
    for r in recs:
        try:
            if r[1] >= cutoff:
                out.append(r)
        except Exception:
            continue
    return out

class ScanState:
    """Per-file progress between runs, in ~/.cache/ai-usage-monitor/<name> (0600).
    Keyed by each log file's absolute path (for Claude that path also encodes
    the project's working directory and the session id), and holds numeric
    usage, model names, timestamps and project folder names; never message
    text. Losing it only costs a full reread."""

    def __init__(self, name, keep_secs=0):
        base = _sos.environ.get("XDG_CACHE_HOME") or _sos.path.join(_sos.path.expanduser("~"), ".cache")
        self.dir = _sos.path.join(base, "ai-usage-monitor")
        self.path = _sos.path.join(self.dir, name)
        self.keep = keep_secs
        self.old = {}
        self.new = {}
        self.dirty = False
        raw = None
        f = open_regular(self.path)
        if f is not None:
            try:
                with f:
                    raw = f.read(MAX_STATE_BYTES + 1)
            except Exception:
                raw = None
        if raw and len(raw) <= MAX_STATE_BYTES:
            try:
                d = _sjson.loads(raw.decode("utf-8", "ignore"))
                if isinstance(d, dict) and d.get("v") == STATE_VERSION and isinstance(d.get("files"), dict):
                    self.old = d["files"]
            except Exception:
                self.old = {}

    def get(self, key):
        ent = self.old.get(key)
        return ent if isinstance(ent, dict) else None

    def put(self, key, ent, changed):
        ent["seen"] = int(_stime.time())
        self.new[key] = ent
        if changed:
            self.dirty = True

    def save(self):
        files = dict(self.new)
        now = _stime.time()
        for k, e in self.old.items():
            if k in files:
                continue
            if self.keep and isinstance(e, dict) and now - (e.get("seen") or 0) < self.keep:
                files[k] = e
            else:
                self.dirty = True
        if not self.dirty:
            return
        tmp = None
        try:
            _sos.makedirs(self.dir, mode=0o700, exist_ok=True)
            st = _sos.lstat(self.dir)
            if not _sstat.S_ISDIR(st.st_mode) or st.st_uid != _sos.getuid():
                return
            if st.st_mode & 0o077:
                _sos.chmod(self.dir, 0o700)
            fd, tmp = _stempfile.mkstemp(prefix=".state-", dir=self.dir)
            with _sos.fdopen(fd, "w", encoding="utf-8") as f:
                _sjson.dump({"v": STATE_VERSION, "files": files}, f, separators=(",", ":"))
            _sos.replace(tmp, self.path)
            tmp = None
        except Exception:
            pass
        finally:
            if tmp:
                try:
                    _sos.unlink(tmp)
                except OSError:
                    pass

def _parse_line(line, handler, ctx, needles, as_json):
    try:
        if needles and not any(n in line for n in needles):
            return []
        s = line.decode("utf-8", "ignore")
        if as_json:
            d = _sjson.loads(s)
            if not isinstance(d, dict):
                return []
        else:
            d = s
        return handler(d, ctx) or []
    except Exception:
        return []

def scan_lines(state, key, path, st, handler, ctx0, needles=None, as_json=True, cutoff=None):
    """Records (lists, [key, ts, ...]) from every line of an append-only log.
    handler(record_or_line, ctx) returns a list of records and may update ctx,
    which is kept with the file's progress. Only complete lines are committed;
    a replaced, truncated or rewritten file is read again from the start."""
    ent = state.get(key)
    mt = _mtime_ns(st)
    if (_same_file(ent, st) and ent.get("off") == st.st_size and ent.get("mt") == mt
            and isinstance(ent.get("recs"), list)):
        recs = _keep(ent["recs"], cutoff)
        ent["recs"] = recs
        state.put(key, ent, False)
        return recs
    f = open_regular(path)
    if f is None:
        return []
    tail = []
    with f:
        off, recs, ctx = 0, [], dict(ctx0)
        if (_same_file(ent, st) and isinstance(ent.get("off"), int) and 0 < ent["off"] <= st.st_size
                and isinstance(ent.get("recs"), list) and isinstance(ent.get("ctx"), dict)
                and _head_hash(f, ent["off"]) == ent.get("h")):
            off, recs, ctx = ent["off"], ent["recs"], ent["ctx"]
        f.seek(off)
        while not scan_over():
            line = f.readline(MAX_LINE_BYTES)
            if not line:
                break
            if not line.endswith(b"\\n"):
                if len(line) < MAX_LINE_BYTES:
                    # Unterminated last line: count it now, commit it once it is complete.
                    tail = _parse_line(line, handler, dict(ctx), needles, as_json)
                    break
                while line and not line.endswith(b"\\n"):
                    SCAN_BYTES[0] -= len(line)
                    line = f.readline(MAX_LINE_BYTES)
                if not line:
                    break
                off = f.tell()
                continue
            off = f.tell()
            SCAN_BYTES[0] -= len(line)
            recs.extend(_parse_line(line, handler, ctx, needles, as_json))
        h = _head_hash(f, off) if off else ""
    recs = _keep(recs, cutoff)
    state.put(key, {"dev": st.st_dev, "ino": st.st_ino, "off": off, "mt": mt, "h": h, "ctx": ctx, "recs": recs}, True)
    return recs + _keep(tail, cutoff)

def scan_json(state, key, path, st, handler, cutoff=None):
    """Records from a whole-file JSON log, reparsed only when the file changed."""
    ent = state.get(key)
    mt = _mtime_ns(st)
    if (_same_file(ent, st) and ent.get("off") == st.st_size and ent.get("mt") == mt
            and isinstance(ent.get("recs"), list)):
        recs = _keep(ent["recs"], cutoff)
        ent["recs"] = recs
        state.put(key, ent, False)
        return recs
    if st.st_size > MAX_JSON_BYTES or scan_over():
        return []
    data = read_json_file(path)
    recs = []
    if data is not None:
        try:
            recs = handler(data) or []
        except Exception:
            recs = []
    recs = _keep(recs, cutoff)
    state.put(key, {"dev": st.st_dev, "ino": st.st_ino, "off": st.st_size, "mt": mt, "recs": recs}, True)
    return recs
`;

export const LOCAL_TOKENS_SCRIPT = `
import datetime, json, os, sys, time

${PRICING_PY}
${SCAN_PY}
if len(sys.argv) > 1:
    try:
        LIVE_PRICES.update(json.loads(sys.argv[1]).get("prices") or {})
    except Exception:
        pass
now_ts = time.time()
local_now = datetime.datetime.now()
today_dt = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
today_start = today_dt.timestamp()
week_start = now_ts - 7 * 86400
month_start = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0).timestamp()
day30_start = (today_dt - datetime.timedelta(days=29)).timestamp()
earliest_cutoff = min(week_start, month_start, day30_start)

def new_bucket():
    return {"input": 0, "cacheRead": 0, "cacheWrite": 0, "output": 0, "costUsd": 0.0, "cacheSavedUsd": 0.0, "turns": 0}

def add_to(b, inp, cr, cw, out, cost, cache_saved=0.0):
    b["input"] += inp
    b["cacheRead"] += cr
    b["cacheWrite"] += cw
    b["output"] += out
    b["costUsd"] += cost
    b["cacheSavedUsd"] += cache_saved
    b["turns"] += 1

providers_out = {
    "claude": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "codex": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "antigravity": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "gemini": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "pi": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "opencode": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "omp": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "hermes": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "aider": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "kiro": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "cline": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "amp": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "droid": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "goose": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
    "qwen": {"today": new_bucket(), "week": new_bucket(), "month": new_bucket()},
}
daily_keys = [(today_dt - datetime.timedelta(days=i)).strftime("%Y-%m-%d") for i in range(29, -1, -1)]
daily_map = {k: {"date": k, "costUsd": 0.0, "tokens": 0, "turns": 0} for k in daily_keys}
projects = {}
models_week = {}

home = os.path.expanduser("~")
claude_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")
codex_dir = os.environ.get("CODEX_HOME") or os.path.join(home, ".codex")
agy_brain = os.path.join(home, ".gemini", "antigravity-cli", "brain")

def clean_project(cwd, fallback_slug=""):
    c = (cwd if isinstance(cwd, str) else "").rstrip("/")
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
    cost = calc_cost(model, inp, cr, cw, out, ts)
    cache_saved = calc_cache_saved(model, inp, cr, cw, ts)
    if ts >= day30_start:
        dkey = datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d")
        drec = daily_map.get(dkey)
        if drec is not None:
            drec["costUsd"] += cost
            drec["tokens"] += tok
            drec["turns"] += 1
    if ts >= month_start:
        add_to(providers_out[prov_id]["month"], inp, cr, cw, out, cost, cache_saved)
    if ts >= week_start:
        add_to(providers_out[prov_id]["week"], inp, cr, cw, out, cost, cache_saved)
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
        add_to(providers_out[prov_id]["today"], inp, cr, cw, out, cost, cache_saved)
        prec = projects.setdefault(proj, {
            "name": proj,
            "todayUsd": 0.0, "todayTokens": 0, "todayIn": 0, "todayCr": 0,
            "weekUsd": 0.0, "weekTokens": 0,
        })
        prec["todayUsd"] += cost
        prec["todayTokens"] += tok
        prec["todayIn"] += inp + cr + cw
        prec["todayCr"] += cr

# Every source below is read through find_files (regular files under its root,
# no symlinks followed) and scan_lines/scan_json (one bad record is skipped, not
# fatal; progress is kept so an unchanged log isn't parsed again). A record is
# [dedupe key or None, ts, model, input, cache_read, cache_write, output, project].
state = ScanState("local-tokens-v1.json")
collected = []

def fresh(st):
    return st.st_mtime >= earliest_cutoff - 3600

def turn(key, ts, model, inp, cr, cw, out, proj):
    if ts < earliest_cutoff:
        return []
    return [[key, ts, model, inp, cr, cw, out, proj]]

def take(prov_id, recs):
    for r in recs:
        collected.append((prov_id, r))

def lines_of(prov_id, path, st, handler, ctx0, needles):
    take(prov_id, scan_lines(state, prov_id + "|" + path, path, st, handler, ctx0, needles, cutoff=earliest_cutoff))

def json_of(prov_id, path, st, handler):
    take(prov_id, scan_json(state, prov_id + "|" + path, path, st, handler, cutoff=earliest_cutoff))

# 1. Claude Code local JSONL logs (deduplicated by message.id)
def h_claude(d, path, slug):
    msg = obj(d.get("message"))
    usage = msg.get("usage")
    if not isinstance(usage, dict):
        return []
    ts = parse_ts(d.get("timestamp"))
    mid = text(msg.get("id")) or text(d.get("uuid")) or "%s:%s" % (path, ts)
    return turn(
        mid, ts, text(msg.get("model")) or "claude",
        num(usage.get("input_tokens")),
        num(usage.get("cache_read_input_tokens")),
        num(usage.get("cache_creation_input_tokens")),
        num(usage.get("output_tokens")),
        clean_project(text(d.get("cwd")), slug),
    )

for path, st in find_files(claude_dir, "projects/*/*.jsonl"):
    if fresh(st):
        slug = os.path.basename(os.path.dirname(path))
        lines_of("claude", path, st, lambda d, ctx, p=path, s=slug: h_claude(d, p, s), {}, [b'"usage"'])

# 2. Codex local JSONL session logs
def h_codex(d, ctx):
    payload = d.get("payload")
    if not isinstance(payload, dict):
        return []
    if d.get("type") == "session_meta" and payload.get("cwd"):
        ctx["proj"] = clean_project(text(payload.get("cwd")), "codex")
    elif d.get("type") == "turn_context" and payload.get("model"):
        ctx["model"] = text(payload.get("model")) or ctx["model"]
    elif payload.get("type") == "token_count":
        info = payload.get("info")
        if not isinstance(info, dict):
            return []
        tot_n = num(obj(info.get("total_token_usage")).get("total_tokens"))
        if tot_n <= 0 or tot_n == ctx["last"]:
            return []
        ctx["last"] = tot_n
        ts = parse_ts(d.get("timestamp"))
        last_u = obj(info.get("last_token_usage"))
        total_in = num(last_u.get("input_tokens"))
        cr = num(last_u.get("cached_input_tokens"))
        cw = num(last_u.get("cache_write_input_tokens"))
        return turn(None, ts, ctx["model"], max(0, total_in - cr), cr, cw, num(last_u.get("output_tokens")), ctx["proj"])
    return []

for path, st in find_files(codex_dir, "sessions/*/*/*/*.jsonl"):
    if fresh(st):
        lines_of("codex", path, st, h_codex, {"proj": "codex", "model": "codex", "last": -1},
                 [b"token_count", b"session_meta", b"turn_context"])

# 3. Antigravity local transcript.jsonl logs (numeric token fields only)
def h_agy(d, ctx):
    if d.get("type") != "PLANNER_RESPONSE":
        return []
    inp = num(d.get("input_tokens"))
    cr = num(d.get("cache_read_tokens"))
    out = num(d.get("output_tokens"))
    if inp + cr + out <= 0:
        return []
    return turn(None, parse_ts(d.get("created_at")), text(d.get("model")) or "gemini", inp, cr, 0, out, "antigravity")

for path, st in find_files(agy_brain, "*/.system_generated/logs/transcript.jsonl"):
    if fresh(st):
        lines_of("antigravity", path, st, h_agy, {}, [b'"input_tokens"'])

# 4. Gemini CLI and 15. Qwen Code local session JSON logs (~/.<tool>/tmp/*/chats/session-*.json)
def h_gemini_like(data, name):
    if not isinstance(data, dict):
        return []
    proj = clean_project(text(data.get("cwd")) or text(data.get("projectRoot")), name)

    def one(msg):
        if not isinstance(msg, dict):
            return []
        tok = msg.get("tokens")
        if not isinstance(tok, dict):
            return []
        ts = parse_ts(msg.get("timestamp") or data.get("lastUpdated") or data.get("startTime"))
        cr = num(tok.get("cached"))
        inp = max(0, num(tok.get("input")) - cr)
        out = num(tok.get("output")) + num(tok.get("thoughts"))
        if inp + cr + out <= 0:
            return []
        model = text(msg.get("model")) or text(data.get("model")) or name
        return turn(None, ts, model, inp, cr, 0, out, proj)

    return each(data.get("messages"), one)

for path, st in find_files(os.path.join(home, ".gemini", "tmp"), "*/chats/session-*.json"):
    if fresh(st):
        json_of("gemini", path, st, lambda data: h_gemini_like(data, "gemini"))

# 5. Pi coding agent and 7. OMP (Oh-My-Pi) local JSONL logs (~/.<tool>/agent/sessions/**/*.jsonl)
def h_pi_like(d, ctx, name):
    if d.get("type") == "session" and d.get("cwd"):
        ctx["proj"] = clean_project(text(d.get("cwd")), name)
        return []
    msg = d.get("message")
    if not isinstance(msg, dict) or msg.get("role") != "assistant":
        return []
    u = msg.get("usage")
    if not isinstance(u, dict):
        return []
    inp = num(u.get("input") or u.get("input_tokens"))
    cr = num(u.get("cacheRead") or u.get("cache_read_input_tokens"))
    cw = num(u.get("cacheWrite") or u.get("cache_creation_input_tokens"))
    out = num(u.get("output") or u.get("output_tokens"))
    if inp + cr + cw + out <= 0:
        return []
    ts = parse_ts(d.get("timestamp") or msg.get("timestamp"))
    return turn(None, ts, text(msg.get("model")) or name, inp, cr, cw, out, ctx["proj"])

for name in ("pi", "omp"):
    for path, st in find_files(os.path.join(home, "." + name, "agent", "sessions"), "**/*.jsonl"):
        if fresh(st):
            proj0 = clean_project("", os.path.basename(os.path.dirname(path)))
            lines_of(name, path, st, lambda d, ctx, n=name: h_pi_like(d, ctx, n), {"proj": proj0},
                     [b'"usage"', b'"cwd"'])

# 6. OpenCode cloud-model local message logs (~/.local/share/opencode/storage/message/**/*.json)
def h_opencode(d, mtime):
    if not isinstance(d, dict):
        return []
    prov = (text(d.get("providerID")) or text(d.get("provider"))).lower()
    if prov in ("ollama", "lmstudio", "local", "llamacpp", "vllm"):
        return []
    tok = d.get("tokens")
    if not isinstance(tok, dict):
        return []
    ts = parse_ts(obj(d.get("time")).get("created") or d.get("createdAt")) or mtime
    cache = obj(tok.get("cache"))
    inp = num(tok.get("input"))
    cr = num(cache.get("read") or tok.get("cacheRead"))
    cw = num(cache.get("write") or tok.get("cacheWrite"))
    out = num(tok.get("output")) + num(tok.get("reasoning"))
    if inp + cr + cw + out <= 0:
        return []
    model = text(d.get("modelID")) or text(d.get("model")) or "opencode"
    proj = clean_project(text(obj(d.get("path")).get("root")), "opencode")
    return turn(None, ts, model, inp, cr, cw, out, proj)

for path, st in find_files(os.path.join(home, ".local", "share", "opencode", "storage", "message"), "**/*.json"):
    if fresh(st):
        json_of("opencode", path, st, lambda d, m=st.st_mtime: h_opencode(d, m))

# 8. Hermes local JSONL session/usage logs (~/.hermes/sessions/**/*.jsonl, ~/.hermes/logs/**/*.jsonl)
def h_hermes(d, ctx, mtime):
    if d.get("cwd"):
        ctx["proj"] = clean_project(text(d.get("cwd")), "hermes")
    msg = obj(d.get("message"))
    u = d.get("usage")
    if not isinstance(u, dict):
        u = msg.get("usage")
    if not isinstance(u, dict):
        return []
    ts = parse_ts(d.get("timestamp") or d.get("created_at") or d.get("ts")) or mtime
    model = text(d.get("model")) or text(msg.get("model")) or "hermes"
    cr = num(u.get("cache_read_input_tokens") or u.get("cached_tokens") or u.get("cacheRead"))
    cw = num(u.get("cache_creation_input_tokens") or u.get("cacheWrite"))
    raw_in = num(u.get("input_tokens") or u.get("prompt_tokens") or u.get("input"))
    inp = max(0, raw_in - cr) if u.get("prompt_tokens") and cr else raw_in
    out = num(u.get("output_tokens") or u.get("completion_tokens") or u.get("output"))
    if inp + cr + cw + out <= 0:
        return []
    return turn(None, ts, model, inp, cr, cw, out, ctx["proj"])

for h_sub in ("sessions", "logs"):
    for path, st in find_files(os.path.join(home, ".hermes", h_sub), "**/*.jsonl"):
        if fresh(st):
            proj0 = clean_project("", os.path.basename(os.path.dirname(path)))
            lines_of("hermes", path, st, lambda d, ctx, m=st.st_mtime: h_hermes(d, ctx, m), {"proj": proj0},
                     [b"tokens", b'"usage"'])

# 9. Aider local analytics JSONL (~/.aider.analytics.jsonl or ~/.aider/analytics.jsonl)
def h_aider(d, ctx):
    props = d.get("properties") if isinstance(d.get("properties"), dict) else d
    ts = parse_ts(d.get("time") or d.get("timestamp"))
    model = text(props.get("main_model")) or text(props.get("model")) or "aider"
    inp = num(props.get("prompt_tokens") or props.get("input_tokens"))
    cr = num(props.get("cache_read_tokens"))
    cw = num(props.get("cache_write_tokens"))
    out = num(props.get("completion_tokens") or props.get("output_tokens"))
    if inp + cr + cw + out <= 0:
        return []
    return turn(None, ts, model, inp, cr, cw, out, "aider")

for a_path in (os.path.join(home, ".aider.analytics.jsonl"), os.path.join(home, ".aider", "analytics.jsonl")):
    st = regular_stat(a_path)
    if st is not None and fresh(st):
        lines_of("aider", a_path, st, h_aider, {}, [b"tokens"])

# 10. Kiro local session JSON/JSONL logs (~/.kiro/sessions/**/*.{json,jsonl})
def kiro_item(item, proj, mtime):
    if not isinstance(item, dict):
        return []
    u = item.get("usage") or item.get("tokens")
    if not isinstance(u, dict):
        return []
    ts = parse_ts(item.get("timestamp") or item.get("createdAt")) or mtime
    inp = num(u.get("input_tokens") or u.get("input") or u.get("prompt_tokens"))
    cr = num(u.get("cache_read_input_tokens") or u.get("cached") or u.get("cacheRead"))
    cw = num(u.get("cache_creation_input_tokens") or u.get("cacheWrite"))
    out = num(u.get("output_tokens") or u.get("output") or u.get("completion_tokens"))
    if inp + cr + cw + out <= 0:
        return []
    return turn(None, ts, text(item.get("model")) or "kiro", inp, cr, cw, out, proj)

def h_kiro_json(data, proj, mtime):
    if isinstance(data, dict):
        proj = clean_project(text(data.get("cwd")) or text(data.get("workspace")), "kiro")
        items = data.get("messages") or data.get("turns") or [data]
    elif isinstance(data, list):
        items = data
    else:
        return []
    return each(items, lambda it: kiro_item(it, proj, mtime))

kiro_sessions = os.path.join(home, ".kiro", "sessions")
for pattern in ("**/*.json", "**/*.jsonl"):
    for path, st in find_files(kiro_sessions, pattern):
        if not fresh(st):
            continue
        proj0 = clean_project("", os.path.basename(os.path.dirname(path)))
        if pattern == "**/*.json":
            json_of("kiro", path, st, lambda data, p=proj0, m=st.st_mtime: h_kiro_json(data, p, m))
        else:
            lines_of("kiro", path, st, lambda d, ctx, m=st.st_mtime: kiro_item(d, ctx["proj"], m), {"proj": proj0},
                     [b"token", b'"usage"'])

# 11. Cline & Roo Code local task usage logs (VS Code / Cursor globalStorage)
def cline_item(item, mtime):
    if not isinstance(item, dict) or item.get("say") != "api_req_started":
        return []
    ts = parse_ts(item.get("ts")) or mtime
    if ts < earliest_cutoff:
        return []
    txt = item.get("text")
    if not isinstance(txt, str) or '"tokensIn"' not in txt or len(txt) > 1000000:
        return []
    meta = json.loads(txt)
    if not isinstance(meta, dict):
        return []
    inp = num(meta.get("tokensIn"))
    out = num(meta.get("tokensOut"))
    cr = num(meta.get("cacheReads"))
    cw = num(meta.get("cacheWrites"))
    if inp + cr + cw + out <= 0:
        return []
    model = text(meta.get("model")) or text(meta.get("apiModelId")) or "cline"
    return turn(None, ts, model, inp, cr, cw, out, "cline")

cline_bases = [
    os.path.join(home, "Library", "Application Support", "Code", "User", "globalStorage"),
    os.path.join(home, "Library", "Application Support", "Cursor", "User", "globalStorage"),
    os.path.join(home, ".config", "Code", "User", "globalStorage"),
    os.path.join(home, ".config", "Cursor", "User", "globalStorage"),
]
for base in cline_bases:
    for ext_id in ("saoudrizwan.claude-dev", "rooveterinaryinc.roo-cline"):
        for path, st in find_files(base, ext_id + "/tasks/*/ui_messages.json"):
            if fresh(st):
                json_of("cline", path, st, lambda items, m=st.st_mtime: each(items, lambda it: cline_item(it, m)))

# 12. Amp local thread/session logs (~/.local/share/amp/threads/*.json, ~/.amp/sessions/**/*.jsonl)
def amp_item(item, proj, mtime):
    if not isinstance(item, dict):
        return []
    msg = obj(item.get("message"))
    u = item.get("usage")
    if not isinstance(u, dict):
        u = msg.get("usage")
    if not isinstance(u, dict):
        return []
    ts = parse_ts(item.get("timestamp") or item.get("createdAt")) or mtime
    model = text(item.get("model")) or text(msg.get("model")) or "amp"
    inp = num(u.get("input_tokens") or u.get("inputTokens") or u.get("input"))
    cr = num(u.get("cache_read_input_tokens") or u.get("cacheReadInputTokens") or u.get("cacheRead"))
    cw = num(u.get("cache_creation_input_tokens") or u.get("cacheCreationInputTokens") or u.get("cacheWrite"))
    out = num(u.get("output_tokens") or u.get("outputTokens") or u.get("output"))
    if inp + cr + cw + out <= 0:
        return []
    return turn(None, ts, model, inp, cr, cw, out, proj)

def h_amp_json(data, mtime):
    if not isinstance(data, dict):
        return []
    proj = clean_project(text(data.get("cwd")), "amp")
    return each(data.get("messages"), lambda it: amp_item(it, proj, mtime))

for path, st in find_files(os.path.join(home, ".local", "share", "amp", "threads"), "**/*.json"):
    if fresh(st):
        json_of("amp", path, st, lambda data, m=st.st_mtime: h_amp_json(data, m))
for path, st in find_files(os.path.join(home, ".amp", "sessions"), "**/*.jsonl"):
    if fresh(st):
        lines_of("amp", path, st, lambda d, ctx, m=st.st_mtime: amp_item(d, "amp", m), {}, [b'"usage"', b"tokens"])

# 13. Factory Droid local JSONL sessions (~/.factory/sessions/**/*.jsonl)
def h_droid(d, ctx, mtime):
    if d.get("cwd"):
        ctx["proj"] = clean_project(text(d.get("cwd")), "droid")
    msg = obj(d.get("message"))
    u = d.get("usage") or msg.get("usage")
    if not isinstance(u, dict):
        return []
    ts = parse_ts(d.get("timestamp") or d.get("created_at")) or mtime
    model = text(d.get("model")) or text(msg.get("model")) or "droid"
    inp = num(u.get("input_tokens") or u.get("prompt_tokens") or u.get("input"))
    cr = num(u.get("cache_read_input_tokens") or u.get("cached_tokens") or u.get("cacheRead"))
    cw = num(u.get("cache_creation_input_tokens") or u.get("cacheWrite"))
    out = num(u.get("output_tokens") or u.get("completion_tokens") or u.get("output"))
    if inp + cr + cw + out <= 0:
        return []
    return turn(None, ts, model, inp, cr, cw, out, ctx["proj"])

for path, st in find_files(os.path.join(home, ".factory", "sessions"), "**/*.jsonl"):
    if fresh(st):
        lines_of("droid", path, st, lambda d, ctx, m=st.st_mtime: h_droid(d, ctx, m), {"proj": "droid"},
                 [b'"usage"', b"tokens", b'"cwd"'])

# 14. Goose local JSONL sessions (~/.local/share/goose/sessions, ~/.config/goose/sessions)
def h_goose(d, ctx, mtime):
    if d.get("working_dir"):
        ctx["proj"] = clean_project(text(d.get("working_dir")), "goose")
    u = d.get("usage") or obj(d.get("metadata")).get("usage")
    if not isinstance(u, dict):
        return []
    ts = parse_ts(d.get("created") or d.get("timestamp")) or mtime
    inp = num(u.get("input_tokens") or u.get("prompt_tokens"))
    cr = num(u.get("cache_read_input_tokens") or u.get("cached_tokens"))
    cw = num(u.get("cache_creation_input_tokens"))
    out = num(u.get("output_tokens") or u.get("completion_tokens"))
    if inp + cr + cw + out <= 0:
        return []
    return turn(None, ts, text(d.get("model")) or "goose", inp, cr, cw, out, ctx["proj"])

for goose_dir in (
    os.path.join(home, ".local", "share", "goose", "sessions"),
    os.path.join(home, ".config", "goose", "sessions"),
):
    for path, st in find_files(goose_dir, "**/*.jsonl"):
        if fresh(st):
            lines_of("goose", path, st, lambda d, ctx, m=st.st_mtime: h_goose(d, ctx, m), {"proj": "goose"},
                     [b"token", b'"usage"', b'"working_dir"'])

# 15. Qwen Code (same layout as Gemini CLI)
for path, st in find_files(os.path.join(home, ".qwen", "tmp"), "*/chats/session-*.json"):
    if fresh(st):
        json_of("qwen", path, st, lambda data: h_gemini_like(data, "qwen"))

state.save()

claude_seen = {}
for prov_id, r in collected:
    if prov_id == "claude":
        claude_seen[r[0]] = r
for r in claude_seen.values():
    record_turn("claude", *r[1:])
for prov_id, r in collected:
    if prov_id != "claude":
        record_turn(prov_id, *r[1:])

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
        "cacheSavedUsd": round(b["cacheSavedUsd"], 2),
        "turns": b["turns"],
    }

total_today = new_bucket()
total_week = new_bucket()
total_month = new_bucket()
out_prov = {}
for k, v in providers_out.items():
    for field in ("input", "cacheRead", "cacheWrite", "output", "costUsd", "cacheSavedUsd", "turns"):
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

daily_out = [
    {
        "date": daily_map[k]["date"],
        "costUsd": round(daily_map[k]["costUsd"], 2),
        "tokens": daily_map[k]["tokens"],
        "turns": daily_map[k]["turns"],
    }
    for k in daily_keys
]

print(json.dumps({
    "ok": True,
    "today": finalize_bucket(total_today),
    "week": finalize_bucket(total_week),
    "month": finalize_bucket(total_month),
    "byProvider": out_prov,
    "topProjects": clean_projects,
    "byProject": by_project,
    "topModels": top_models,
    "daily": daily_out,
    "partial": scan_partial[0],
}))
`;

export async function fetchLocalTokens({ exec, machine, prices = null }) {
  const res = await runPython(exec, machine, LOCAL_TOKENS_SCRIPT, [JSON.stringify({ prices: prices || {} })], 20000);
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
    daily: Array.isArray(payload.daily) ? payload.daily : [],
    // true while a large backlog is still being read over several runs
    partial: payload.partial === true,
  };
}
