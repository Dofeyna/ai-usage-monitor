// First-run provider detection: which AI tools and API keys exist on a machine.
// Only checks that programs, files, folders and environment variables exist;
// it never reads a key or file's contents and makes no network requests.
import { parseJsonPayload, runPython } from "./runtime.js";

/** Per provider: any program on PATH, any existing path, or any set env var counts. */
export const DETECT_SIGNALS = {
  antigravity: { bins: ["agy"], paths: ["~/.gemini/antigravity-cli"] },
  claude: { bins: ["claude"], paths: ["~/.claude/projects", "~/.claude/.credentials.json"], env: ["CLAUDE_CONFIG_DIR"] },
  grok: { bins: ["grok"], paths: ["~/.grok"] },
  codex: { bins: ["codex"], paths: ["~/.codex/auth.json"], env: ["CODEX_HOME"] },
  copilot: { paths: ["~/.config/github-copilot/apps.json", "~/.config/github-copilot/hosts.json"] },
  cursor: {
    bins: ["cursor"],
    paths: [
      "~/Library/Application Support/Cursor/User/globalStorage/state.vscdb",
      "~/.config/Cursor/User/globalStorage/state.vscdb",
    ],
  },
  openrouter: { env: ["OPENROUTER_API_KEY"], paths: ["~/.openrouter"] },
  deepseek: { env: ["DEEPSEEK_API_KEY"], paths: ["~/.deepseek"] },
  kimi: { env: ["MOONSHOT_API_KEY", "KIMI_API_KEY"], paths: ["~/.moonshot"] },
  zai: { env: ["ZAI_API_KEY", "ZHIPU_API_KEY"], paths: ["~/.zai"] },
  minimax: { env: ["MINIMAX_API_KEY"], paths: ["~/.minimax"] },
  "vercel-gateway": { env: ["AI_GATEWAY_API_KEY"], paths: ["~/.vercel-ai"] },
  "openai-api": { env: ["OPENAI_ADMIN_KEY"], paths: ["~/.openai/admin_key"] },
  ollama: { bins: ["ollama"], paths: ["~/.ollama"], env: ["OLLAMA_HOST"] },
  lmstudio: {
    bins: ["lms"],
    paths: ["~/.lmstudio", "~/.cache/lm-studio", "/Applications/LM Studio.app"],
    env: ["LMSTUDIO_HOST"],
  },
};

const DETECT_SCRIPT = `
import json, os, shutil, sys
signals = json.loads(sys.argv[1])
home = os.path.expanduser("~")
extra = [os.path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]
search = os.pathsep.join([os.environ.get("PATH", "")] + extra)
found = []
for pid, s in signals.items():
    hit = any(shutil.which(b, path=search) for b in s.get("bins", []))
    hit = hit or any(os.path.exists(os.path.expanduser(p)) for p in s.get("paths", []))
    hit = hit or any((os.environ.get(e) or "").strip() for e in s.get("env", []))
    if hit:
        found.append(pid)
print(json.dumps({"ok": True, "found": found}))
`;

/** Runs the probe on `machine` (null = this computer). Resolves { ok, found, error }. */
export async function detectProviders(exec, machine, providerIds) {
  const signals = {};
  for (const id of providerIds) if (DETECT_SIGNALS[id]) signals[id] = DETECT_SIGNALS[id];
  try {
    const res = await runPython(exec, machine, DETECT_SCRIPT, [JSON.stringify(signals)], 15000);
    const payload = parseJsonPayload(res.stdout, "provider detection");
    if (!payload?.ok || !Array.isArray(payload.found)) throw new Error("unexpected detection output");
    return { ok: true, found: payload.found.filter((id) => id in signals), error: null };
  } catch (e) {
    return { ok: false, found: [], error: String(e?.message || e) };
  }
}

/**
 * What a detection result would change. `enabled`: ids shown now; `found`: ids
 * detected; `order`: every provider id in display order; `keep`: ids that must
 * stay (they have a saved profile); `complete`: false when some machine couldn't
 * be asked. Returns the ids to add and to hide, and the resulting list. Hides
 * nothing when nothing was found or a machine didn't answer, so a failed or
 * partial probe never hides a provider that may be in use.
 */
export function planDetection({ enabled, found, order, keep = [], complete = true }) {
  const on = new Set(enabled);
  const hit = new Set(found);
  const keepSet = new Set(keep);
  const add = order.filter((id) => hit.has(id) && !on.has(id));
  const hide = hit.size && complete ? order.filter((id) => on.has(id) && !hit.has(id) && !keepSet.has(id)) : [];
  const next = order.filter((id) => (on.has(id) || hit.has(id)) && !hide.includes(id));
  return { add, hide, next, changed: add.length > 0 || hide.length > 0 };
}
