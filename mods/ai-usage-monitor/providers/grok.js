// Grok subscription usage provider (planned).
// Implement fetch({ exec, home, readTextFile }) returning the normalized snapshot
// shape documented in providers/index.js, then set `implemented: true`.

export const grokProvider = {
  id: "grok",
  name: "Grok",
  shortName: "Grok",
  subtitle: "xAI Subscription",
  implemented: false,
  commandHint: "Planned: Grok CLI / xAI usage source",
  plannedNotes:
    "Plug in your Grok CLI or xAI account usage fetcher in mods/ai-usage-monitor/providers/grok.js, then flip implemented to true.",
  async fetch() {
    throw new Error("Grok provider is not configured yet.");
  },
};
