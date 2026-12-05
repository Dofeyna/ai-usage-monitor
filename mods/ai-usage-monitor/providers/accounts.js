import { accountIdentity, machineName } from "../format.js";
// Multi-account profile discovery, persistence, and launch command helpers.
// User config lives at ~/.config/herdr-app/ai-usage-accounts.json (outside this repo).

const VALID_PROVIDERS = new Set([
  "antigravity",
  "claude",
  "grok",
  "codex",
  "copilot",
  "cursor",
  "opencode",
  "openrouter",
  "deepseek",
  "kimi",
  "zai",
  "minimax",
  "vercel-gateway",
  "openai-api",
  "ollama",
  "lmstudio",
]);

export const ACCOUNTS_FILENAME = "ai-usage-accounts.json";

export function accountCacheKey(machine, providerId, profileId = "default") {
  return `${machine || "local"}::${providerId}::${profileId || "default"}`;
}

function slugify(value, fallback) {
  const s = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || fallback;
}

function basename(path) {
  if (!path) return "";
  const cleaned = String(path).replace(/\/+$/, "");
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || cleaned;
}

function normalizeMachine(value) {
  if (value === undefined || value === null || value === "" || value === "local") {
    return null;
  }
  return String(value);
}

// ---------------------------------------------------------------------------
// Profile env: plain values for settings, references for secrets
// ---------------------------------------------------------------------------

const PROFILE_SETTINGS = new Set([
  "HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_CONFIG_DIR", "CURSOR_CONFIG_DIR",
  "OPENCODE_CONFIG_DIR", "OPENROUTER_CONFIG_DIR", "DEEPSEEK_CONFIG_DIR", "MOONSHOT_CONFIG_DIR",
  "ZAI_CONFIG_DIR", "MINIMAX_CONFIG_DIR", "VERCEL_AI_CONFIG_DIR", "OPENAI_CONFIG_DIR",
  "OPENAI_MONTHLY_BUDGET", "MOONSHOT_REGION", "MOONSHOT_BASE_URL", "ZAI_REGION", "ZAI_BASE_URL",
  "MINIMAX_REGION", "MINIMAX_BASE_URL", "OLLAMA_HOST", "LMSTUDIO_HOST",
]);
const PROFILE_CREDENTIALS = new Set([
  "COPILOT_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "CURSOR_ACCESS_TOKEN", "OPENCODE_API_KEY",
  "OPENROUTER_API_KEY", "DEEPSEEK_API_KEY", "MOONSHOT_API_KEY", "KIMI_API_KEY",
  "ZAI_API_KEY", "ZHIPU_API_KEY", "MINIMAX_API_KEY", "AI_GATEWAY_API_KEY", "OPENAI_ADMIN_KEY",
]);

/** Diagnostic text safe to retain in Herdr shared state. */
export function describeProviderError(message) {
  const reference = /^Credential reference unavailable: ([A-Z_]+)$/.exec(message.trim())?.[1];
  if (PROFILE_CREDENTIALS.has(reference)) return `Credential reference unavailable: ${reference}`;
  if (/\b401\b|not authenticated|not signed in|not logged in/i.test(message)) return "Provider sign-in or credentials required.";
  if (/\b403\b|forbidden|access denied/i.test(message)) return "Provider denied access to usage data.";
  if (/not found|enoent|no such file|not enabled|not running|not configured/i.test(message)) return "Provider unavailable or not configured.";
  if (/timed? ?out|timeout/i.test(message)) return "Provider did not respond in time.";
  return "Could not refresh provider usage.";
}

const REF_KINDS = ["file", "fromEnv", "keychain"];
export const ENV_REF_PREFIX = "@@ai-usage-ref:";

// Shared by terminal launches and the CLI runner. The variable name is validated
// before it is passed here; neither the reference target nor its value is reported.
export const CHECK_CREDENTIAL_SH =
  'require_credential() { case "$2" in *[![:space:]]*) return 0 ;; esac; printf "Credential reference unavailable: %s\n" "$1" >&2; exit 78; }; ' +
  // A credential with a newline or other control character is refused: it could inject header lines.
  'reject_ctrl() { case "$2" in *[[:cntrl:]]*) printf "Credential reference unavailable: %s\n" "$1" >&2; exit 78 ;; esac; }; ';

/** A `{ file }`, `{ fromEnv }` or `{ keychain }` reference, or null. */
export function envRef(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const kinds = REF_KINDS.filter((k) => typeof value[k] === "string" && value[k].trim());
  return kinds.length === 1 ? { kind: kinds[0], target: value[kinds[0]].trim() } : null;
}

/** True for `scheme://user[:password]@host…`. */
export function hasUrlUserinfo(value) {
  return /^[a-z][\w+.-]*:\/\/[^/?#\s]*@/i.test(String(value || ""));
}

/** Returns supported settings and credential references, along with refused names. */
export function cleanProfileEnv(raw, { allowCredentials = true } = {}) {
  const env = {};
  const refused = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { env: null, refused };
  for (const [k, v] of Object.entries(raw)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || v === null || v === undefined || v === "") continue;
    const ref = allowCredentials && PROFILE_CREDENTIALS.has(k) ? envRef(v) : null;
    if (ref) {
      env[k] = { [ref.kind]: ref.target };
    } else if (
      PROFILE_SETTINGS.has(k) &&
      (typeof v === "string" || typeof v === "number") &&
      !String(v).startsWith(ENV_REF_PREFIX) &&
      !hasUrlUserinfo(String(v)) // a password in a URL would be stored in clear and shared state
    ) {
      env[k] = String(v);
    } else {
      refused.push(k);
    }
  }
  return { env: Object.keys(env).length ? env : null, refused };
}

/**
 * Profiles with the index of the raw entry each came from. Ids are unique per
 * provider and machine: a repeated id gets "-2", "-3"… so two "Work" profiles
 * never share a cache key or get edited together.
 */
function parseAccountEntries(rawText, { includeDisabled = false } = {}) {
  if (!rawText || !rawText.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(`${ACCOUNTS_FILENAME} contains invalid JSON.`);
  }
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.accounts)
      ? parsed.accounts
      : [];
  const out = [];
  const taken = new Set();

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const enabled = item.enabled !== false;
    // Disabled entries still take their id, so ids don't shift when one is toggled.

    const provider = String(item.provider || "").toLowerCase().trim();
    if (!VALID_PROVIDERS.has(provider)) continue;

    const rawDir = item.configDir ? String(item.configDir).trim() : null;
    // A host URL (Ollama / LM Studio) never keeps a user:password part.
    const configDir = rawDir && hasUrlUserinfo(rawDir) ? rawDir.replace(/^([a-z][\w+.-]*:\/\/)[^/?#\s]*@/i, "$1") : rawDir;
    const { env, refused: envRefused } = cleanProfileEnv(item.env, { allowCredentials: item.machine !== "*" });
    const label = item.label ? String(item.label).trim() : basename(configDir) || null;
    const baseId = item.id
      ? slugify(item.id, `acct-${i + 1}`)
      : slugify(label || configDir, `acct-${i + 1}`);
    const machine = item.machine === "*" ? "*" : normalizeMachine(item.machine);
    let id = baseId;
    for (let n = 2; taken.has(`${provider}\u0000${machine}\u0000${id}`); n++) id = `${baseId}-${n}`;
    taken.add(`${provider}\u0000${machine}\u0000${id}`);

    out.push({
      rawIndex: i,
      id,
      provider,
      machine,
      label,
      configDir,
      env,
      envRefused,
      enabled,
    });
  }

  return includeDisabled ? out : out.filter((e) => e.enabled);
}

export function parseAccountsConfig(rawText, opts = {}) {
  return parseAccountEntries(rawText, opts).map(({ rawIndex, ...entry }) => entry);
}

/**
 * Validates optional top-level `prices` overrides in ai-usage-accounts.json.
 * Accepts `{ "model-id": [in, cacheRead, cacheWrite, out] }` or
 * `{ "model-id": { input, cacheRead, cacheWrite, output } }` (USD per 1M tokens).
 */
export function parseCustomPrices(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, val] of Object.entries(raw)) {
    const id = String(key || "").trim().toLowerCase();
    if (!id || id.length > 120) continue;
    let row = null;
    if (Array.isArray(val) && val.length >= 4) {
      row = val.slice(0, 4).map(Number);
    } else if (val && typeof val === "object" && !Array.isArray(val)) {
      const inp = Number(val.input);
      const outp = Number(val.output);
      if (Number.isFinite(inp) && Number.isFinite(outp)) {
        const cr = val.cacheRead !== undefined ? Number(val.cacheRead) : Math.round(inp * 0.1 * 1e6) / 1e6;
        const cw = val.cacheWrite !== undefined ? Number(val.cacheWrite) : Math.round(inp * 1.25 * 1e6) / 1e6;
        row = [inp, cr, cw, outp];
      }
    }
    if (row && row.every((n) => Number.isFinite(n) && n >= 0 && n <= 10000)) {
      out[id] = row;
    }
  }
  return out;
}

const VALID_WEBHOOK_FORMATS = new Set(["auto", "ntfy", "slack", "discord", "json"]);

/** Built-in webhook services, matched on whole DNS labels (`evilhooks.slack.com.example` never matches). */
export const WEBHOOK_SERVICES = [
  { id: "discord", name: "Discord", hosts: ["discord.com", "discordapp.com"] },
  { id: "slack", name: "Slack", hosts: ["hooks.slack.com"] },
  { id: "ntfy", name: "ntfy", hosts: ["ntfy.sh"] },
];

export function hostMatches(host, domain) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  return h === domain || h.endsWith(`.${domain}`);
}

export function webhookServiceFor(host) {
  return WEBHOOK_SERVICES.find((svc) => svc.hosts.some((d) => hostMatches(host, d))) || null;
}

/**
 * Validates the optional top-level `webhook` block in ai-usage-accounts.json:
 * `{ "url": "https://..." | { "file" | "fromEnv" | "keychain": "..." }, "format": "auto"|"ntfy"|"slack"|"discord"|"json",
 *    "allowPrivateNetwork": false }`.
 * Returns only a public summary (never the URL or the reference target): the
 * webhook helper reads the secret itself from the accounts file on this computer,
 * so it never enters shared state, the UI or a process argument list.
 */
export function parseWebhookConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const format = VALID_WEBHOOK_FORMATS.has(String(raw.format || "auto").toLowerCase())
    ? String(raw.format || "auto").toLowerCase()
    : "auto";
  const allowPrivateNetwork = raw.allowPrivateNetwork === true;
  const ref = envRef(raw.url);
  if (ref) {
    return { configured: true, source: ref.kind, service: null, format, allowPrivateNetwork };
  }
  if (typeof raw.url === "string") {
    const u = raw.url.trim();
    if (/^https:\/\/[^\s]+$/i.test(u)) {
      // No URL global in every runtime this runs in: take the host by hand.
      const m = /^https:\/\/(?:[^@\/?#]*@)?(\[[^\]\/?#]*\]|[^:\/?#]+)/i.exec(u);
      const host = m ? m[1].toLowerCase() : "";
      if (!host) return null;
      const svc = webhookServiceFor(host);
      return { configured: true, source: "url", service: svc ? svc.id : "custom", format, allowPrivateNetwork };
    }
  }
  return null;
}

export function serializeAccountsConfig(accounts, extras = {}) {
  const clean = (accounts || []).map((a) => {
    const rec = {
      id: a.id || slugify(a.label || a.configDir, "profile"),
      provider: a.provider,
    };
    if (a.label) rec.label = a.label;
    rec.machine = a.machine === null || a.machine === undefined ? "local" : a.machine;
    if (a.configDir) rec.configDir = a.configDir;
    const { env } = cleanProfileEnv(a.env, { allowCredentials: a.machine !== "*" });
    if (env) rec.env = env;
    if (a.enabled === false) rec.enabled = false;
    return rec;
  });
  const doc = { accounts: clean };
  if (extras?.prices && typeof extras.prices === "object" && Object.keys(extras.prices).length > 0) {
    doc.prices = extras.prices;
  }
  if (extras?.webhook && typeof extras.webhook === "object") {
    doc.webhook = extras.webhook;
  }
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export async function loadAccountsConfig(readTextFile, appHomePath) {
  if (!appHomePath) return { accounts: [], allAccounts: [], customPrices: {}, webhook: null, error: null };
  const filePath = `${appHomePath}/${ACCOUNTS_FILENAME}`;
  try {
    const text = await readTextFile(filePath);
    if (!text || !text.trim()) {
      // `empty`: the file exists but holds nothing yet (e.g. an editor mid-save).
      return { accounts: [], allAccounts: [], customPrices: {}, webhook: null, error: null, empty: text !== null && text !== undefined };
    }
    const parsed = JSON.parse(text);
    const root = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    return {
      accounts: parseAccountsConfig(text, { includeDisabled: false }),
      allAccounts: parseAccountsConfig(text, { includeDisabled: true }),
      customPrices: parseCustomPrices(root.prices),
      webhook: parseWebhookConfig(root.webhook),
      error: null,
    };
  } catch (err) {
    const invalid = err instanceof SyntaxError || /invalid JSON/.test(String(err?.message));
    const error = invalid
      ? `${ACCOUNTS_FILENAME} contains invalid JSON. Fix it and the profiles reload on their own.`
      : `Could not read ${ACCOUNTS_FILENAME}. Check the file and its permissions.`;
    return { accounts: [], allAccounts: [], customPrices: {}, webhook: null, error };
  }
}

const KNOWN_PROFILE_FIELDS = new Set(["id", "provider", "label", "machine", "configDir", "env", "enabled"]);

const profileKey = (p) => `${p.provider}\u0000${p.machine}\u0000${p.id}`;

/**
 * Applies `mutate(allAccounts)` to the accounts file as one compare-and-swap:
 * the text the list was parsed from is the `expected` snapshot, so a save from
 * another copy in between makes the write fail; then the file is read again and
 * the mutation re-applied to the fresh list (up to `attempts` times). A file that
 * doesn't parse is never overwritten.
 *
 * Whatever this version doesn't understand is kept as it was: entries it skips
 * (an unknown provider, say), unknown fields on a profile, and every top-level
 * key besides "accounts". Only `env` is rewritten, which drops plaintext
 * credentials and unsupported overrides on purpose.
 */
export async function saveAccountsConfig(readTextFile, writeTextFile, appHomePath, mutate, { attempts = 3 } = {}) {
  if (!appHomePath) throw new Error("Herdr app home path is unavailable");
  if (typeof mutate !== "function") throw new Error("saveAccountsConfig needs a mutation function");
  const filePath = `${appHomePath}/${ACCOUNTS_FILENAME}`;
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    const expected = await readTextFile(filePath);
    const nextText = applyAccountsMutation(expected, mutate);
    try {
      await writeTextFile(filePath, nextText.text, expected ?? null);
    } catch (err) {
      lastErr = err;
      continue; // Changed underneath us: re-read and re-apply.
    }
    return {
      previousAccounts: nextText.previous,
      accounts: parseAccountsConfig(nextText.text, { includeDisabled: false }),
      allAccounts: parseAccountsConfig(nextText.text, { includeDisabled: true }),
      customPrices: parseCustomPrices(nextText.root.prices),
      webhook: parseWebhookConfig(nextText.root.webhook),
    };
  }
  throw new Error(
    `${ACCOUNTS_FILENAME} kept changing while saving (${lastErr?.message || "conflict"}). Try again.`,
  );
}

/** Pure part of saveAccountsConfig: the new file text for `mutate` applied to `text`. */
export function applyAccountsMutation(text, mutate) {
  let parsed = null;
  if (text && text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`${ACCOUNTS_FILENAME} contains invalid JSON. Fix it before saving profiles.`);
    }
  }
  const root = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  const rawList = Array.isArray(parsed) ? parsed : Array.isArray(root.accounts) ? root.accounts : [];
  const previous = text && text.trim() ? parseAccountsConfig(text, { includeDisabled: true }) : [];

  // Pair each raw entry with the profile parsed from it.
  const extrasByKey = new Map();
  const parsedAt = new Map();
  if (text && text.trim()) {
    for (const p of parseAccountEntries(text, { includeDisabled: true })) parsedAt.set(p.rawIndex, p);
  }
  const skipped = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const p = parsedAt.get(i);
    if (!p) {
      if (item !== null && item !== undefined) skipped.push(item);
      continue;
    }
    const extra = {};
    for (const [k, v] of Object.entries(item)) if (!KNOWN_PROFILE_FIELDS.has(k)) extra[k] = v;
    if (Object.keys(extra).length) extrasByKey.set(profileKey(p), extra);
  }

  const next = mutate([...previous]);
  const serialized = JSON.parse(serializeAccountsConfig(next));
  const accounts = serialized.accounts.map((rec, i) => {
    // serializeAccountsConfig maps 1:1, so next[i] is this record in parsed form.
    const extra = next[i] ? extrasByKey.get(profileKey({ ...next[i], id: rec.id })) : null;
    return extra ? { ...extra, ...rec } : rec;
  });
  const doc = { ...root, accounts: [...accounts, ...skipped] };
  return { text: `${JSON.stringify(doc, null, 2)}\n`, previous, root };
}

/**
 * Resolves all AccountEntry targets for a given provider across a list of target machines.
 */
export function resolveProviderEntries(providerId, targetMachines, customAccounts = []) {
  const machinesList =
    Array.isArray(targetMachines) && targetMachines.length > 0 ? targetMachines : [null];
  const entries = [];
  const seen = new Set();

  for (const machine of machinesList) {
    const matching = (customAccounts || []).filter(
      (a) =>
        a.enabled !== false &&
        a.provider === providerId &&
        (a.machine === "*" || a.machine === machine),
    );
    const defaultOverride = matching.find((a) => a.id === "default") || null;

    const defaultKey = accountCacheKey(machine, providerId, "default");
    if (!seen.has(defaultKey)) {
      seen.add(defaultKey);
      entries.push({
        key: defaultKey,
        id: "default",
        providerId,
        machine,
        label: defaultOverride?.label || null,
        configDir: defaultOverride?.configDir || null,
        env: defaultOverride?.env || null,
        isDefault: true,
      });
    }

    for (const acc of matching) {
      if (acc.id === "default") continue;
      const key = accountCacheKey(machine, providerId, acc.id);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        key,
        id: acc.id,
        providerId,
        machine,
        label: acc.label || acc.id,
        configDir: acc.configDir || null,
        env: acc.env || null,
        isDefault: false,
      });
    }
  }

  return entries;
}

export function formatEntryTitle(entry, snap, multiMachine) {
  const host = machineName(entry.machine);
  const parts = [];
  if (entry.label) {
    parts.push(entry.label);
  } else if (accountIdentity(snap?.account)) {
    parts.push(accountIdentity(snap.account));
  } else if (snap?.account?.label) {
    parts.push(snap.account.label);
  } else if (multiMachine) {
    parts.push(host);
  } else {
    parts.push("Default");
  }
  if (multiMachine && !parts.includes(host)) {
    parts.push(host);
  }
  return parts.join(" · ");
}

function shQuote(str) {
  return `'${String(str).replace(/'/g, "'\\''")}'`;
}

/**
 * Builds an argv array suitable for Herdr's `tab.new` / `terminal.open` that launches
 * the provider's CLI with the selected account's profile env already exported.
 */
export function buildLaunchArgv(provider, entry) {
  if (!provider?.launchCmd || !Array.isArray(provider.launchCmd) || provider.launchCmd.length === 0) {
    return null;
  }
  const env = { ...(entry?.env || {}) };
  if (entry?.configDir) {
    if (provider.id === "claude" && !env.CLAUDE_CONFIG_DIR) {
      env.CLAUDE_CONFIG_DIR = entry.configDir;
    } else if (provider.id === "codex" && !env.CODEX_HOME) {
      env.CODEX_HOME = entry.configDir;
    } else if (provider.id === "copilot" && !env.COPILOT_CONFIG_DIR) {
      env.COPILOT_CONFIG_DIR = entry.configDir;
    } else if (provider.id === "cursor" && !env.CURSOR_CONFIG_DIR) {
      env.CURSOR_CONFIG_DIR = entry.configDir;
    } else if (provider.id === "opencode" && !env.OPENCODE_CONFIG_DIR) {
      env.OPENCODE_CONFIG_DIR = entry.configDir;
    } else if (provider.id === "ollama" && !env.OLLAMA_HOST && /^https?:\/\//i.test(entry.configDir)) {
      env.OLLAMA_HOST = entry.configDir;
    } else if (provider.id === "lmstudio" && !env.LMSTUDIO_HOST && /^https?:\/\//i.test(entry.configDir)) {
      env.LMSTUDIO_HOST = entry.configDir;
    } else if ((provider.id === "antigravity" || provider.id === "grok") && !env.HOME) {
      env.HOME = entry.configDir;
    }
  }

  const envPairs = Object.entries(cleanProfileEnv(env).env || {});
  if (envPairs.length === 0) {
    return [...provider.launchCmd];
  }

  // Resolve binary before any HOME override, expand leading ~/ against real $HOME, then exec.
  const bin = provider.launchCmd[0];
  const rest = provider.launchCmd.slice(1).map(shQuote).join(" ");
  const exports = envPairs
    .map(([k, v]) => {
      // A reference is resolved by the tab's own shell, so the secret never
      // appears in the tab's command line.
      const ref = envRef(v);
      if (ref) {
        const t = ref.target;
        const path = t === "~" ? `"$REAL_HOME"` : t.startsWith("~/") ? `"$REAL_HOME/"${shQuote(t.slice(2))}` : shQuote(t);
        if (ref.kind === "file") {
          // Regular files only (no symlinks, FIFOs or devices), read with a size cap.
          return `VALUE=""; if [ -f ${path} ] && [ ! -L ${path} ]; then VALUE="$(head -c 65536 -- ${path} 2>/dev/null)" || VALUE=""; fi; require_credential ${k} "$VALUE"; reject_ctrl ${k} "$VALUE"; export ${k}="$VALUE"; unset VALUE`;
        }
        const lookup = ref.kind === "fromEnv" ? `printenv -- ${shQuote(t)}`
          : `security find-generic-password -w -s ${shQuote(t)}`;
        return `VALUE="$(${lookup} 2>/dev/null)" || VALUE=""; require_credential ${k} "$VALUE"; reject_ctrl ${k} "$VALUE"; export ${k}="$VALUE"; unset VALUE`;
      }
      const s = String(v);
      if (s === "~") return `export ${k}="$REAL_HOME"`;
      if (s.startsWith("~/")) return `export ${k}="$REAL_HOME/"${shQuote(s.slice(2))}`;
      return `export ${k}=${shQuote(s)}`;
    })
    .join("; ");

  const script =
    CHECK_CREDENTIAL_SH +
    `REAL_HOME="$HOME"; ` +
    `BIN="$(command -v ${shQuote(bin)} || echo "$REAL_HOME/.local/bin/${bin}")"; ` +
    `${exports}; ` +
    `exec "$BIN"${rest ? " " + rest : ""}`;

  return ["/bin/sh", "-lc", script];
}
