// Multi-account profile discovery & resolution across Herdr machines and local config directories.
// User config lives at ~/.config/herdr-app/ai-usage-accounts.json (outside this repo).

const VALID_PROVIDERS = new Set(["antigravity", "claude", "grok", "codex"]);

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

export function parseAccountsConfig(rawText) {
  if (!rawText || !rawText.trim()) return [];
  const parsed = JSON.parse(rawText);
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.accounts) ? parsed.accounts : [];
  const out = [];

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    if (item.enabled === false) continue;

    const provider = String(item.provider || "").toLowerCase().trim();
    if (!VALID_PROVIDERS.has(provider)) continue;

    const configDir = item.configDir ? String(item.configDir).trim() : null;
    const env = item.env && typeof item.env === "object" && !Array.isArray(item.env) ? item.env : null;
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
    });
  }

  return out;
}

export async function loadAccountsConfig(readTextFile, appHomePath) {
  if (!appHomePath) return { accounts: [], error: null };
  const filePath = `${appHomePath}/${ACCOUNTS_FILENAME}`;
  try {
    const text = await readTextFile(filePath);
    if (!text) return { accounts: [], error: null };
    return { accounts: parseAccountsConfig(text), error: null };
  } catch (err) {
    return { accounts: [], error: err?.message || String(err) };
  }
}

/**
 * Resolves all AccountEntry targets for a given provider across a list of target machines.
 * Each machine gets a "default" entry (which a user can optionally label via id: "default")
 * plus any additional configured profiles for that machine (or machine: "*").
 */
export function resolveProviderEntries(providerId, targetMachines, customAccounts = []) {
  const machinesList = Array.isArray(targetMachines) && targetMachines.length > 0 ? targetMachines : [null];
  const entries = [];
  const seen = new Set();

  for (const machine of machinesList) {
    const matching = (customAccounts || []).filter(
      (a) => a.provider === providerId && (a.machine === "*" || a.machine === machine),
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
  const host = entry.machine || "local";
  const parts = [];
  if (entry.label) {
    parts.push(entry.label);
  } else if (snap?.account?.email) {
    parts.push(snap.account.email.split("@")[0]);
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
