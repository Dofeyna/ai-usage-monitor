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

/** Env names that hold credentials. Their values must be references, never plain text. */
export function isSecretEnvName(name) {
  return /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION|AUTH)/i.test(String(name));
}

const REF_KINDS = ["file", "fromEnv", "keychain"];
export const ENV_REF_PREFIX = "@@ai-usage-ref:";

/** A `{ file }`, `{ fromEnv }` or `{ keychain }` reference, or null. */
export function envRef(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const kinds = REF_KINDS.filter((k) => typeof value[k] === "string" && value[k].trim());
  return kinds.length === 1 ? { kind: kinds[0], target: value[kinds[0]].trim() } : null;
}

/**
 * Splits a profile's env into what may be used and the names that were
 * refused: a secret-looking name with a plain value (it stays in the file but
 * is never used, shared or passed on), or a value that is neither text nor a
 * reference. Returns { env, refused }.
 */
export function cleanProfileEnv(raw) {
  const env = {};
  const refused = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { env: null, refused };
  for (const [k, v] of Object.entries(raw)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    const ref = envRef(v);
    if (ref) {
      env[k] = { [ref.kind]: ref.target };
    } else if ((typeof v === "string" || typeof v === "number") && String(v) !== "") {
      if (isSecretEnvName(k)) refused.push(k);
      else env[k] = String(v);
    } else if (v !== null && v !== undefined && v !== "") {
      refused.push(k);
    }
  }
  return { env: Object.keys(env).length ? env : null, refused };
}

export function parseAccountsConfig(rawText, { includeDisabled = false } = {}) {
  if (!rawText || !rawText.trim()) return [];
  const parsed = JSON.parse(rawText);
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.accounts)
      ? parsed.accounts
      : [];
  const out = [];

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const enabled = item.enabled !== false;
    if (!enabled && !includeDisabled) continue;

    const provider = String(item.provider || "").toLowerCase().trim();
    if (!VALID_PROVIDERS.has(provider)) continue;

    const configDir = item.configDir ? String(item.configDir).trim() : null;
    const { env, refused: envRefused } = cleanProfileEnv(item.env);
    const label = item.label ? String(item.label).trim() : basename(configDir) || null;
    const id = item.id
      ? slugify(item.id, `acct-${i + 1}`)
      : slugify(label || configDir, `acct-${i + 1}`);
    const machine = item.machine === "*" ? "*" : normalizeMachine(item.machine);

    out.push({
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

  return out;
}

/**
 * `previousText`: the file as it is now. Plain-text secrets found there are
 * written back untouched (they are never loaded), so saving profiles from the
 * UI doesn't silently delete them; the Profiles view asks you to move them.
 */
export function serializeAccountsConfig(accounts, previousText = null) {
  let previous = [];
  try {
    const parsed = previousText ? JSON.parse(previousText) : null;
    previous = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.accounts) ? parsed.accounts : [];
  } catch {
    previous = [];
  }
  const clean = (accounts || []).map((a) => {
    const rec = {
      id: a.id || slugify(a.label || a.configDir, "profile"),
      provider: a.provider,
    };
    if (a.label) rec.label = a.label;
    rec.machine = a.machine === null || a.machine === undefined ? "local" : a.machine;
    if (a.configDir) rec.configDir = a.configDir;
    const env = { ...(a.env || {}) };
    const old = previous.find(
      (p) =>
        p &&
        String(p.provider || "").toLowerCase() === a.provider &&
        String(p.id || "") === String(a.id) &&
        normalizeMachine(p.machine === "*" ? "*" : p.machine) === (a.machine === "*" ? "*" : normalizeMachine(a.machine)),
    );
    for (const k of a.envRefused || []) {
      if (old?.env && k in old.env && !(k in env)) env[k] = old.env[k];
    }
    if (Object.keys(env).length > 0) rec.env = env;
    if (a.enabled === false) rec.enabled = false;
    return rec;
  });
  return `${JSON.stringify({ accounts: clean }, null, 2)}\n`;
}

export async function loadAccountsConfig(readTextFile, appHomePath) {
  if (!appHomePath) return { accounts: [], allAccounts: [], error: null };
  const filePath = `${appHomePath}/${ACCOUNTS_FILENAME}`;
  try {
    const text = await readTextFile(filePath);
    if (!text) return { accounts: [], allAccounts: [], error: null };
    return {
      accounts: parseAccountsConfig(text, { includeDisabled: false }),
      allAccounts: parseAccountsConfig(text, { includeDisabled: true }),
      error: null,
    };
  } catch (err) {
    return { accounts: [], allAccounts: [], error: err?.message || String(err) };
  }
}

export async function saveAccountsConfig(readTextFile, writeTextFile, appHomePath, allAccounts) {
  if (!appHomePath) throw new Error("Herdr app home path is unavailable");
  const filePath = `${appHomePath}/${ACCOUNTS_FILENAME}`;
  const expected = await readTextFile(filePath).catch(() => null);
  const nextText = serializeAccountsConfig(allAccounts, expected);
  await writeTextFile(filePath, nextText, expected);
  return {
    accounts: parseAccountsConfig(nextText, { includeDisabled: false }),
    allAccounts: parseAccountsConfig(nextText, { includeDisabled: true }),
  };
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
    } else if (provider.id === "ollama" && !env.OLLAMA_HOST && /^https?:\/\//i.test(entry.configDir)) {
      env.OLLAMA_HOST = entry.configDir;
    } else if (provider.id === "lmstudio" && !env.LMSTUDIO_HOST && /^https?:\/\//i.test(entry.configDir)) {
      env.LMSTUDIO_HOST = entry.configDir;
    } else if ((provider.id === "antigravity" || provider.id === "grok") && !env.HOME) {
      env.HOME = entry.configDir;
    }
  }

  const envPairs = Object.entries(env).filter(
    ([k, v]) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) &&
      (envRef(v) || ((typeof v === "string" || typeof v === "number") && String(v) !== "" && !isSecretEnvName(k))),
  );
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
        if (ref.kind === "file") return `export ${k}="$(cat ${path})"`;
        if (ref.kind === "fromEnv") return `export ${k}="$(printenv ${shQuote(t)})"`;
        return `export ${k}="$(security find-generic-password -w -s ${shQuote(t)})"`;
      }
      const s = String(v);
      if (s === "~") return `export ${k}="$REAL_HOME"`;
      if (s.startsWith("~/")) return `export ${k}="$REAL_HOME/"${shQuote(s.slice(2))}`;
      return `export ${k}=${shQuote(s)}`;
    })
    .join("; ");

  const script =
    `REAL_HOME="$HOME"; ` +
    `BIN="$(command -v ${shQuote(bin)} || echo "$REAL_HOME/.local/bin/${bin}")"; ` +
    `${exports}; ` +
    `exec "$BIN"${rest ? " " + rest : ""}`;

  return ["/bin/sh", "-lc", script];
}
