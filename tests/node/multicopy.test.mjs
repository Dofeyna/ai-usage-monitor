// Multi-copy logic in main.js (leases, external accounts edits, profile saves),
// run under Node with stubbed Herdr modules:
//   node --import ./tests/node/register.mjs tests/node/multicopy.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

const store = globalThis.__herdr = { shared: new Map(), files: new Map() };
const local = new Map();
globalThis.localStorage = {
  getItem: (k) => (local.has(k) ? local.get(k) : null),
  setItem: (k, v) => local.set(k, String(v)),
  removeItem: (k) => local.delete(k),
};

const MAIN = "../../mods/ai-usage-monitor/main.js";
// Each import URL is its own module instance, so each copy gets its own COPY_ID.
const { default: CopyA } = await import(`${MAIN}?copy=a`);
const { default: CopyB } = await import(`${MAIN}?copy=b`);
const { accountCacheKey, saveAccountsConfig, ACCOUNTS_FILENAME } = await import("../../mods/ai-usage-monitor/providers/accounts.js");

const ACCOUNTS = `/herdr-test-home/${ACCOUNTS_FILENAME}`;
const SAVE_KEY = "ai-usage-monitor.accounts-save.v1";
const LEASE = (key) => [...store.shared.keys()].find((k) => k.endsWith(key));

function makeCopy(Cls) {
  const v = Object.create(Cls.prototype);
  Object.assign(v, {
    closed: false, heldLeases: new Map(), leaseSequence: 0, accountsState: {}, accountsRead: 0,
    accountsSaveSeen: undefined, accountsReady: false, accountsEmptySince: 0, loading: {},
    lastPollAt: {}, checkFixtures: null, now: Date.now(),
  });
  v.refreshAll = () => {};
  v.syncBarLayout = () => {};
  v.repriceLocalStats = () => {};
  return v;
}

function makeCx() {
  const pending = [];
  const cx = {
    spawn: (fn) => { pending.push(fn(cx)); },
    notify() {},
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    settle: async () => { while (pending.length) await pending.shift(); },
  };
  return cx;
}

async function reload(copy) {
  const cx = makeCx();
  copy.refreshAccountsConfig(cx, false);
  await cx.settle();
}

test("two copies that both read back their claim: only one keeps the lease", async () => {
  store.shared.clear();
  const a = makeCopy(CopyA), b = makeCopy(CopyB);
  const ta = a.claimInflight("tokens::local");
  // B read the store before A's write reached it, then wrote its own claim.
  const key = LEASE("tokens::local");
  const aWrite = store.shared.get(key);
  store.shared.delete(key);
  const tb = b.claimInflight("tokens::local");
  assert.ok(ta && tb && aWrite.token === ta, "both copies think they claimed");
  const cx = makeCx();
  const [okA, okB] = await Promise.all([a.confirmInflight("tokens::local", ta, cx), b.confirmInflight("tokens::local", tb, cx)]);
  assert.equal(okA, false);
  assert.equal(okB, true);
  b.releaseInflight("tokens::local", tb);
  a.releaseInflight("tokens::local", ta);
  assert.equal(store.shared.get(key), null, "released by its owner only");
});

test("an external accounts edit blocks a stale copy until it reloads", async () => {
  store.shared.clear();
  store.files.set(ACCOUNTS, JSON.stringify({ accounts: [{ id: "work", provider: "claude", label: "Work", configDir: "/a" }] }));
  const a = makeCopy(CopyA), b = makeCopy(CopyB);
  await reload(a);
  await reload(b);
  assert.equal(a.accountsSaveSeen, b.accountsSaveSeen, "copies loading the same file agree on the revision");
  const entry = { providerId: "claude", machine: null, key: accountCacheKey(null, "claude", "work") };
  assert.equal(b.currentAccountEntry(entry)?.configDir, "/a");
  const startedWith = b.accountsSaveSeen; // a fetch B starts now captures this

  store.files.set(ACCOUNTS, JSON.stringify({ accounts: [{ id: "work", provider: "claude", label: "Work", configDir: "/b" }] }));
  await reload(a);
  assert.notEqual(store.shared.get(SAVE_KEY), startedWith, "A publishes a new revision with the invalidation");
  assert.equal(b.currentAccountEntry(entry), null, "stale B can't start a fetch");
  assert.notEqual(startedWith, store.shared.get(SAVE_KEY), "B's in-flight fetch would fail the commit check");

  await reload(b);
  assert.equal(b.currentAccountEntry(entry)?.configDir, "/b", "after reloading B uses the new folder");
  assert.equal(b.accountsSaveSeen, store.shared.get(SAVE_KEY));
  await reload(a);
  assert.equal(a.accountsSaveSeen, store.shared.get(SAVE_KEY), "no further churn once both agree");
});

test("two concurrent profile saves both land", async () => {
  store.files.set(ACCOUNTS, JSON.stringify({ accounts: [{ id: "a", provider: "claude", label: "A" }] }));
  const add = (id) => (list) => [...list, { id, provider: "codex", machine: null, label: id, configDir: null, env: null, enabled: true }];
  const { writeTextFile } = await import("herdr");
  const read = async (path) => store.files.get(path) ?? null;
  await Promise.all([
    saveAccountsConfig(read, writeTextFile, "/herdr-test-home", add("x")),
    saveAccountsConfig(read, writeTextFile, "/herdr-test-home", add("y")),
  ]);
  const ids = JSON.parse(store.files.get(ACCOUNTS)).accounts.map((p) => p.id).sort();
  assert.deepEqual(ids, ["a", "x", "y"]);
});

test("manual refresh during a step backoff: one early try across copies, and a 429 keeps the wait", async () => {
  store.shared.clear();
  const { getProvider } = await import("../../mods/ai-usage-monitor/providers/index.js");
  const provider = getProvider("claude");
  const realFetch = provider.fetch;
  let calls = 0;
  provider.fetch = async () => {
    calls += 1;
    const err = new Error("HTTP 429");
    err.rateLimited = true;
    throw err;
  };
  try {
    const entry = { providerId: "claude", machine: null, key: accountCacheKey(null, "claude", "default") };
    const a = makeCopy(CopyA), b = makeCopy(CopyB);
    for (const v of [a, b]) {
      v.entriesForProvider = () => [entry];
      v.currentAccountEntry = (e) => e;
      v.reportHeldBackoffs = (held) => { v.held = held; };
    }
    const since = Date.now() - 2 * 60_000;
    const until = since + 5 * 60_000;
    a.writeBackoff(entry.key, { untilMs: until, sinceMs: since, attempts: 1, retryAfterSec: 300 });
    const cx = makeCx();
    a.refreshProvider("claude", cx, true);
    b.refreshProvider("claude", cx, true);
    await cx.settle();
    assert.equal(calls, 1, "only one copy tries early");
    const bo = a.readBackoffs()[entry.key];
    assert.equal(bo.untilMs, until, "the failed try does not extend the backoff");
    assert.equal(bo.probed, true);
    assert.equal(b.held?.length, 1, "the copy that held off says so");
    a.refreshProvider("claude", cx, true);
    await cx.settle();
    assert.equal(calls, 1, "the early try is spent");
    assert.equal(a.held?.length, 1);
  } finally {
    provider.fetch = realFetch;
  }
});
