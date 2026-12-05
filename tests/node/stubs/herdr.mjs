// Minimal stand-in for Herdr's "herdr" module: one shared store and one file
// map for every mod copy loaded in the process (like Herdr's shared state).
const g = (globalThis.__herdr ??= { shared: new Map(), files: new Map() });
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export const shared = (key) => clone(g.shared.get(key));
export const setShared = (key, value) => { g.shared.set(key, clone(value)); return null; };
export const readTextFile = async (path) => (g.files.has(path) ? g.files.get(path) : null);
export const writeTextFile = async (path, text, expected) => {
  const current = g.files.has(path) ? g.files.get(path) : null;
  if (current !== expected) throw new Error("stale snapshot");
  g.files.set(path, text);
  return null;
};
export const appHome = () => "/herdr-test-home";
export const home = () => "/home-test";
export const exec = async () => ({ code: 127, stdout: "", stderr: "" });
export const hc = async () => ({ code: 1, stdout: "", stderr: "" });
export const checking = () => false;
export const machines = () => [];
export const spaces = () => [];
export const panes = () => [];
export const agents = () => [];
export const knownAgents = async () => [];
export const focused = () => null;
export const layout = () => ({});
export const layouts = () => [];
export const notify = () => null;
export const playSound = () => null;
export const setBadge = () => null;
export const setWindowTitle = () => null;
export const theme = () => ({});
export const props = () => ({});
export const run = () => null;
export const closeOverlay = () => null;
export const nextCommand = () => new Promise(() => {});
export const window = () => ({ visible: true });
export const watchFolder = () => Object.assign(new Promise(() => {}), { cancel() {} });
export const keys = () => [];
export const pickFolder = async () => null;
