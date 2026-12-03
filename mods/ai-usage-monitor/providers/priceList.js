import { parseJsonPayload, runPython, SAFE_HTTP_PY } from "./runtime.js";

// Current API list prices from models.dev (an open, community-maintained model
// catalogue: https://github.com/sst/models.dev). Fetched on this computer at most
// once a day; only the Anthropic, OpenAI and Google entries are kept, as
// { modelId: [input, cacheRead, cacheWrite, output, tierAbove, tierRates] } in USD
// per million tokens. Models it doesn't list fall back to the built-in table in
// localTokens.js (PRICING_PY).
export const PRICE_LIST_URL = "https://models.dev/api.json";
export const PRICE_LIST_SITE = "models.dev";
export const PRICE_SOURCES = [
  { id: "live", label: "models.dev" },
  { id: "builtin", label: "Built-in" },
];
/** When the built-in table was last checked against the providers' own pricing pages. */
export const BUILTIN_PRICES_CHECKED = "3 Dec 2026";
export const PRICE_REFRESH_MS = 24 * 3600 * 1000;
export const PRICE_RETRY_MS = 3 * 3600 * 1000;

const PRICE_LIST_SCRIPT = `${SAFE_HTTP_PY}
ALLOWED_HOSTS = {"models.dev"}

import gzip, json, sys, urllib.error, urllib.request

req_in = json.loads(sys.argv[1])
headers = {"Accept": "application/json", "Accept-Encoding": "gzip", "User-Agent": "ai-usage-monitor"}
if req_in.get("etag"):
    headers["If-None-Match"] = req_in["etag"]
try:
    with safe_urlopen(urllib.request.Request(req_in["url"], headers=headers), timeout=20) as resp:
        body = resp.read(40 * 1024 * 1024)
        if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
            body = gzip.decompress(body)
        etag = resp.headers.get("ETag") or ""
except urllib.error.HTTPError as e:
    if e.code == 304:
        print(json.dumps({"ok": True, "notModified": True}))
        sys.exit(0)
    raise

data = json.loads(body.decode("utf-8"))

def num(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v) if 0 <= v <= 1000 else None

def rates(c):
    i, o = num(c.get("input")), num(c.get("output"))
    if i is None or o is None or (i == 0 and o == 0):
        return None
    cr = num(c.get("cache_read"))
    cw = num(c.get("cache_write"))
    return [i, i if cr is None else cr, i if cw is None else cw, o]

prices = {}
for prov in ("anthropic", "openai", "google"):
    models = (data.get(prov) or {}).get("models") or {}
    for mid, m in models.items():
        cost = m.get("cost") if isinstance(m, dict) else None
        if not isinstance(cost, dict):
            continue
        base = rates(cost)
        if not base:
            continue
        row = base + [0, None]
        for tier in cost.get("tiers") or []:
            t = (tier or {}).get("tier") or {}
            size, tr = t.get("size"), rates(tier)
            if t.get("type") == "context" and isinstance(size, int) and size > 0 and tr:
                row[4], row[5] = size, tr
                break
        prices[str(mid).lower()] = row

if len(prices) < 20:
    raise SystemExit("price list looks incomplete (%d models)" % len(prices))
print(json.dumps({"ok": True, "etag": etag, "prices": prices}))
`;

/**
 * Fetches the price list. Resolves { notModified: true } when the cached copy
 * (named by `etag`) is current, else { etag, prices, count }.
 */
export async function fetchPriceList({ exec, etag = "" }) {
  // A public catalogue: always fetched locally, never on a remote machine.
  const res = await runPython(exec, null, PRICE_LIST_SCRIPT, [JSON.stringify({ url: PRICE_LIST_URL, etag })], 30000);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "").trim().split("\n").pop() || `price list helper exited ${res.code}`);
  }
  const payload = parseJsonPayload(res.stdout, "price list");
  if (payload.notModified) return { notModified: true };
  const prices = payload.prices && typeof payload.prices === "object" ? payload.prices : {};
  return { etag: payload.etag || "", prices, count: Object.keys(prices).length };
}

/** One line for Settings: where cost figures come from right now. */
function ago(ms, now) {
  if (!ms) return "never";
  const mins = Math.max(0, Math.floor((now - ms) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return hrs < 48 ? `${hrs}h ago` : `${Math.floor(hrs / 24)}d ago`;
}

export function priceSourceSummary(source, cache, now = Date.now()) {
  const builtin = `Built-in table, checked ${BUILTIN_PRICES_CHECKED}.`;
  if (source === "builtin") return `${builtin} No price list is downloaded.`;
  const age = (ms) => ago(ms, now);
  if (cache?.prices && cache.count > 0) {
    const fail = cache.error ? ` Last check failed ${age(cache.checkedAt)}; keeping this copy.` : "";
    return `${PRICE_LIST_SITE}: ${cache.count} Anthropic, OpenAI and Google models, updated ${age(cache.fetchedAt)}. Others use the built-in table (checked ${BUILTIN_PRICES_CHECKED}).${fail}`;
  }
  if (cache?.error) return `Couldn't reach ${PRICE_LIST_SITE} (${age(cache.checkedAt)}). ${builtin}`;
  return `Downloading prices from ${PRICE_LIST_SITE}… ${builtin}`;
}
