// Claude Code subscription usage provider (planned).
// Implement fetch({ exec, home, readTextFile }) returning the normalized snapshot
// shape documented in providers/index.js, then set `implemented: true`.

export const claudeProvider = {
  id: "claude",
  name: "Claude Code",
  shortName: "Claude",
  subtitle: "Anthropic Subscription",
  implemented: false,
  commandHint: "Planned: Claude Code usage & local token logs",
  plannedNotes:
    "Plug in your Claude Code quota check or local ~/.claude session log aggregator here, then flip implemented to true.",
  async fetch() {
    throw new Error("Claude Code provider is not configured yet.");
  },
};
