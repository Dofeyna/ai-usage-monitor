// In-app equivalent of `scripts/install.sh --with-bar`.
//
// People who add this mod from herdr.dev/mods get only `mods/ai-usage-monitor/`
// and `keys.json`; the shell installer never runs. This module lets the mod set
// up its own bottom bar + cross-tab side panel from the Settings view:
// copy the shown layout (or `main`) to `main-usage`, insert our two blocks,
// and switch to it. Undo: switch back, then delete `main-usage.json` from a
// copy outside that layout (a layout switch restarts the copies inside it).

export const USAGE_LAYOUT = "main-usage";
export const BAR_BLOCK_ID = "ai-usage-bar";
export const PANEL_BLOCK_ID = "ai-usage-panel";
const MOD_NAME = "ai-usage-monitor";

/** Layout we came from before setup, so Undo can switch back. */
export const PREV_LAYOUT_STORAGE_KEY = "ai-usage-monitor:layout:previous";

function barBlock() {
  return {
    id: BAR_BLOCK_ID,
    type: "block",
    size: { px: 328 },
    content: { mod: MOD_NAME, props: { mode: "bar" } },
  };
}

function panelBlock(hidden) {
  return {
    id: PANEL_BLOCK_ID,
    type: "block",
    hidden,
    size: { px: 390 },
    min: 300,
    max: 640,
    content: { mod: MOD_NAME, props: { mode: "panel" } },
  };
}

/** Depth-first search for a node by id in a layout tree. */
export function findLayoutNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  const children = Array.isArray(node.children) ? node.children : [];
  for (const child of children) {
    const hit = findLayoutNode(child, id);
    if (hit) return hit;
  }
  return null;
}

/** Which of our blocks the given layout tree already contains. */
export function usageBlocksIn(tree) {
  return {
    bar: !!findLayoutNode(tree, BAR_BLOCK_ID),
    panel: !!findLayoutNode(tree, PANEL_BLOCK_ID),
  };
}

/** True when a layout has anchors we can attach the bar and side panel to (classic `status` or new `sheet`/`work-bottom`). */
export function layoutHasAnchors(tree) {
  const hasBody = !!findLayoutNode(tree, "work-body");
  const hasBarAnchor = !!findLayoutNode(tree, "status") || !!findLayoutNode(tree, "work-bottom");
  return hasBody && hasBarAnchor;
}

// The bar row is at least as tall as Herdr's status bar (work-bottom is often an 8px spacer).
const BAR_ROW_MIN_PX = 28;
function barRowSize(size) {
  const px = size && typeof size.px === "number" ? size.px : 0;
  return px >= BAR_ROW_MIN_PX ? size : { px: BAR_ROW_MIN_PX };
}

/** Docks the bar at `anchorId` ("status" or "work-bottom"), searching the whole tree. */
function patchStatus(node, anchorId) {
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) return false;
  const children = node.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (anchorId === "status" && child && typeof child === "object" && child.id === "status") {
      if (child.type === "row") {
        const sub = Array.isArray(child.children) ? child.children : (child.children = []);
        const j = sub.findIndex((sc) => sc && sc.id === BAR_BLOCK_ID);
        if (j >= 0) return false; // already present: keep the user's size/state
        sub.push(barBlock());
        return true;
      }
      children[i] = {
        id: "status",
        type: "row",
        size: barRowSize(child.size),
        resizable: false,
        divider: { width: 0, color: "border" },
        background: "chrome",
        children: [
          {
            id: "status-main",
            type: "block",
            size: { weight: 1 },
            content: child.content ?? { mod: "workspace-status" },
          },
          barBlock(),
        ],
      };
      return true;
    }
    if (anchorId === "work-bottom" && child && typeof child === "object" && child.id === "work-bottom") {
      // Keep whatever the person put in work-bottom: it becomes the row's
      // flexible first cell, with the bar docked to its right.
      children[i] = {
        id: "status",
        type: "row",
        size: barRowSize(child.size),
        resizable: false,
        divider: { width: 0, color: "border" },
        background: "chrome",
        children: [{ ...child, size: { weight: 1 } }, barBlock()],
      };
      return true;
    }
    if (patchStatus(child, anchorId)) return true;
  }
  return false;
}

function patchWorkBody(node, panelHidden) {
  if (!node || typeof node !== "object") return false;
  // New Herdr sheet layout: dock inside `sheet` so the panel shares the sheet's divider and corners.
  if (node.id === "sheet" && Array.isArray(node.children)) {
    if (node.children.some((c) => c && c.id === PANEL_BLOCK_ID)) return false;
    node.children.push(panelBlock(panelHidden));
    return true;
  }
  if (node.id === "work-body" && Array.isArray(node.children)) {
    const sheet = node.children.find((c) => c && c.id === "sheet" && Array.isArray(c.children));
    if (sheet) {
      if (sheet.children.some((c) => c && c.id === PANEL_BLOCK_ID)) return false;
      sheet.children.push(panelBlock(panelHidden));
      return true;
    }
    if (node.children.some((c) => c && c.id === PANEL_BLOCK_ID)) return false;
    node.children.push(panelBlock(panelHidden));
    return true;
  }
  for (const child of Array.isArray(node.children) ? node.children : []) {
    if (patchWorkBody(child, panelHidden)) return true;
  }
  return false;
}

/**
 * Adds the bar and panel blocks to a layout document (mutates and returns it).
 * Existing blocks are left as they are, so re-running is a no-op.
 */
export function patchUsageLayout(doc, { panelHidden = false } = {}) {
  // Look across the whole tree first: an older migration may have put a block
  // somewhere the anchor search below wouldn't revisit (e.g. the panel directly
  // under work-body when a `sheet` now exists). Never add a second copy.
  const present = usageBlocksIn(doc);
  // Prefer an existing `status` node anywhere in the tree; only use work-bottom
  // when there is none, so the result never holds two nodes with id "status".
  const addedBar = present.bar ? false : patchStatus(doc, "status") || patchStatus(doc, "work-bottom");
  const addedPanel = present.panel ? false : patchWorkBody(doc, panelHidden);
  return { doc, addedBar, addedPanel, changed: addedBar || addedPanel };
}

/** A layout name is a single file-name component: no separators, dots-only names or control characters. */
export function isSafeLayoutName(name) {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) && !name.includes("..");
}

export function usageLayoutPath(appHomeDir) {
  return `${appHomeDir}/layouts/${USAGE_LAYOUT}.json`;
}

/**
 * Pure planning step: given main-usage.json's current text (null if absent)
 * and the source layout's text, returns what to write.
 * Re-running keeps the person's edits; a new file shows the panel so the
 * person sees setup worked. Returns { ok, created, changed, text, error }.
 */
export function planUsageLayout(existingText, sourceText, sourceName) {
  const created = existingText == null;
  const text = created ? sourceText : existingText;
  const label = created ? `${sourceName}.json` : `${USAGE_LAYOUT}.json`;
  if (text == null) return { ok: false, error: `layouts/${sourceName}.json not found` };
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `${label} is not valid JSON: ${err?.message || err}` };
  }
  if (!layoutHasAnchors(doc)) {
    return { ok: false, error: `${label} has no "status" and "work-body" nodes to attach to` };
  }
  const result = patchUsageLayout(doc, { panelHidden: !created });
  const changed = created || result.changed;
  return {
    ok: true,
    created,
    changed,
    text: changed ? JSON.stringify(result.doc, null, 2) + "\n" : existingText,
  };
}

/**
 * Writes `main-usage.json` atomically (only if it still matches what was read).
 * Never switches layouts: the caller switches last, because a layout switch
 * closes floating windows and restarts this copy.
 */
export async function writeUsageLayout({ readTextFile, writeTextFile, appHomeDir, sourceName }) {
  if (!isSafeLayoutName(sourceName)) {
    return { ok: false, error: `"${String(sourceName).slice(0, 64)}" is not a plain layout name` };
  }
  const path = usageLayoutPath(appHomeDir);
  const existing = await readTextFile(path);
  const source = existing == null ? await readTextFile(`${appHomeDir}/layouts/${sourceName}.json`) : null;
  const plan = planUsageLayout(existing, source, sourceName);
  if (plan.ok && plan.changed) await writeTextFile(path, plan.text, existing);
  return plan;
}
