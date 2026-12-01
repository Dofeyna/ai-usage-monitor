/**
 * Multi-provider registry for AI Usage Monitor.
 *
 * Normalized UsageSnapshot returned by provider.fetch({ exec, home, readTextFile }):
 * {
 *   providerId: string,
 *   fetchedAt: number,            // Unix ms
 *   lowestRemaining: number,      // 0..1
 *   nextResetMs: number | null,   // Earliest upcoming reset in Unix ms
 *   summary: string,              // Compact badge text (e.g. "95%")
 *   note?: string,                // Optional quota model explanation
 *   credits?: {
 *     label: string,
 *     remaining: number,
 *     upgradeUrl?: string | null,
 *   } | null,
 *   groups: Array<{
 *     id: string,
 *     name: string,
 *     description?: string,
 *     lowestRemaining: number,    // 0..1
 *     buckets: Array<{
 *       id: string,
 *       name: string,
 *       window: string,           // "5h" | "daily" | "weekly" | "monthly" | ...
 *       remainingFraction: number,// 0..1
 *       resetMs: number | null,
 *       description?: string,
 *     }>
 *   }>
 * }
 */

import { antigravityProvider } from "./antigravity.js";
import { claudeProvider } from "./claude.js";
import { grokProvider } from "./grok.js";
import { codexProvider } from "./codex.js";

export const PROVIDERS = [
  antigravityProvider,
  claudeProvider,
  grokProvider,
  codexProvider,
];

export function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];
}
