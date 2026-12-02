#!/usr/bin/env bash
set -euo pipefail

WITH_KEYBIND=0
WITH_BAR=0
LAYOUT_NAME="main-usage"

for arg in "$@"; do
  case "$arg" in
    --with-keybind) WITH_KEYBIND=1 ;;
    --with-bar) WITH_BAR=1 ;;
    --layout=*) LAYOUT_NAME="${arg#*=}" ;;
    *)
      echo "Usage: $0 [--with-keybind] [--with-bar] [--layout=main-usage]" >&2
      exit 2
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MOD_SRC="$REPO_DIR/mods/ai-usage-monitor"
HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
MOD_DST="$HERDR_HOME/mods/ai-usage-monitor"
HERDR_APP="${HERDR_APP:-$HOME/.local/bin/herdr-app}"
if [[ ! -x "$HERDR_APP" ]] && command -v herdr-app >/dev/null 2>&1; then
  HERDR_APP="$(command -v herdr-app)"
fi

mkdir -p "$HERDR_HOME/mods"
ln -sfn "$MOD_SRC" "$MOD_DST"
echo "Linked $MOD_DST -> $MOD_SRC"

if [[ "$WITH_KEYBIND" -eq 1 ]]; then
  KEYS_FILE="$HERDR_HOME/keys.json"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    SHORTCUT="cmd-shift-u"
  else
    SHORTCUT="ctrl-shift-u"
  fi
  USE_PANEL=0
  if [[ "$WITH_BAR" -eq 1 ]] || [[ -f "$HERDR_HOME/layouts/$LAYOUT_NAME.json" ]]; then
    USE_PANEL=1
  fi

  if [[ -f "$KEYS_FILE" ]]; then
    python3 - "$KEYS_FILE" "$SHORTCUT" "$USE_PANEL" <<'PY'
import json, sys
path, shortcut, use_panel = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
with open(path, "r", encoding="utf-8") as f:
    data = json.load(f)
global_map = data.setdefault("global", {})
desired = (
    {"command": "layout.toggle", "args": {"id": "ai-usage-panel"}}
    if use_panel
    else {"command": "pane.split", "args": {"direction": "right", "mod": "ai-usage-monitor"}}
)
existing = global_map.get(shortcut)
is_ours = (
    isinstance(existing, dict)
    and (
        (existing.get("command") == "pane.split" and (existing.get("args") or {}).get("mod") == "ai-usage-monitor")
        or (existing.get("command") == "layout.toggle" and (existing.get("args") or {}).get("id") == "ai-usage-panel")
    )
)
if existing is None or (is_ours and existing != desired):
    global_map[shortcut] = desired
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    action = "Updated" if existing is not None else "Added"
    print(f"{action} {shortcut} -> {desired['command']} in {path}")
else:
    print(f"{shortcut} already set in {path} (left unchanged)")
PY
  else
    echo "Note: $KEYS_FILE not found yet; open Herdr once or add $SHORTCUT manually."
  fi
fi

if [[ "$WITH_BAR" -eq 1 ]]; then
  LAYOUTS_DIR="$HERDR_HOME/layouts"
  MAIN_LAYOUT="$LAYOUTS_DIR/main.json"
  TARGET_LAYOUT="$LAYOUTS_DIR/$LAYOUT_NAME.json"
  mkdir -p "$LAYOUTS_DIR"

  if [[ ! -f "$TARGET_LAYOUT" ]]; then
    if [[ -x "$HERDR_APP" ]] && "$HERDR_APP" do layout.clone "{\"name\":\"main\",\"as\":\"$LAYOUT_NAME\"}" >/dev/null 2>&1; then
      echo "Cloned 'main' layout to '$LAYOUT_NAME' via herdr-app."
    elif [[ -f "$MAIN_LAYOUT" ]]; then
      cp "$MAIN_LAYOUT" "$TARGET_LAYOUT"
      echo "Copied $MAIN_LAYOUT -> $TARGET_LAYOUT"
    else
      echo "Note: $MAIN_LAYOUT not found yet; open Herdr once, then re-run with --with-bar." >&2
    fi
  fi

  if [[ -f "$TARGET_LAYOUT" ]]; then
    python3 - "$TARGET_LAYOUT" <<'PY'
import json, sys

path = sys.argv[1]
with open(path, "r", encoding="utf-8") as f:
    doc = json.load(f)

bar_block = {
    "id": "ai-usage-bar",
    "type": "block",
    "size": {"px": 328},
    "content": {
        "mod": "ai-usage-monitor",
        "props": {"mode": "bar"},
    },
}

panel_block = {
    "id": "ai-usage-panel",
    "type": "block",
    "hidden": True,
    "size": {"px": 390},
    "min": 300,
    "max": 640,
    "content": {
        "mod": "ai-usage-monitor",
        "props": {"mode": "panel"},
    },
}

def patch_status(node):
    if not isinstance(node, dict):
        return False
    children = node.get("children")
    if isinstance(children, list):
        for i, child in enumerate(children):
            if isinstance(child, dict) and child.get("id") == "status":
                if child.get("type") == "row":
                    sub = child.setdefault("children", [])
                    for j, sc in enumerate(sub):
                        if isinstance(sc, dict) and sc.get("id") == "ai-usage-bar":
                            sub[j] = bar_block
                            return True
                    sub.append(bar_block)
                    return True
                children[i] = {
                    "id": "status",
                    "type": "row",
                    "size": child.get("size", {"px": 28}),
                    "resizable": False,
                    "divider": {"width": 0, "color": "border"},
                    "background": "chrome",
                    "children": [
                        {
                            "id": "status-main",
                            "type": "block",
                            "size": {"weight": 1},
                            "content": child.get("content", {"mod": "workspace-status"}),
                        },
                        bar_block,
                    ],
                }
                return True
            if patch_status(child):
                return True
    return False

def patch_work_body(node):
    if not isinstance(node, dict):
        return False
    if node.get("id") == "work-body" and isinstance(node.get("children"), list):
        children = node["children"]
        for i, child in enumerate(children):
            if isinstance(child, dict) and child.get("id") == "ai-usage-panel":
                # Preserve current hidden/size state if user adjusted it.
                merged = dict(panel_block)
                if "hidden" in child:
                    merged["hidden"] = child["hidden"]
                if "size" in child:
                    merged["size"] = child["size"]
                children[i] = merged
                return True
        children.append(panel_block)
        return True
    for child in node.get("children") or []:
        if patch_work_body(child):
            return True
    return False

did_status = patch_status(doc)
did_panel = patch_work_body(doc)

if did_status or did_panel:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=2)
        f.write("\n")
    parts = []
    if did_status:
        parts.append("bottom usage bar")
    if did_panel:
        parts.append("persistent cross-tab side panel")
    print(f"Configured {' + '.join(parts)} in {path}")
else:
    print(f"Note: could not find 'status' or 'work-body' in {path} (left unchanged)")
PY

    if [[ -x "$HERDR_APP" ]]; then
      "$HERDR_APP" do layout.switch "{\"name\":\"$LAYOUT_NAME\"}" >/dev/null 2>&1 || true
    fi
  fi
fi

if [[ -x "$HERDR_APP" ]]; then
  "$HERDR_APP" check "$MOD_DST"
  echo "herdr-app check passed."
else
  echo "Note: herdr-app binary not found; skipped check."
fi
