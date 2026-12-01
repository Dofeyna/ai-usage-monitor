// OpenAI Codex subscription usage provider (planned).
// Implement fetch({ exec, home, readTextFile }) returning the normalized snapshot
// shape documented in providers/index.js, then set `implemented: true`.

export const codexProvider = {
  id: "codex",
  name: "Codex",
  shortName: "Codex",
  subtitle: "OpenAI Subscription",
  implemented: false,
  commandHint: "Planned: Codex CLI usage & ~/.codex logs",
  plannedNotes:
    "Plug in your Codex CLI quota check or local ~/.codex session log reader in mods/ai-usage-monitor/providers/codex.js, then flip implemented to true.",
  async fetch() {
    throw new Error("Codex provider is not configured yet.");
  },
};
