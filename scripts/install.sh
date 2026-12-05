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

# A layout name is one file-name component: it is used as layouts/<name>.json
# and as a keys.json section, so separators, leading dots and quotes are refused.
if [[ ! "$LAYOUT_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ || "$LAYOUT_NAME" == *..* ]]; then
  echo "Invalid --layout name '$LAYOUT_NAME': use letters, digits, '.', '_' or '-' (no '/' or '..')." >&2
  exit 2
fi
if [[ "$LAYOUT_NAME" == "main" ]]; then
  echo "--layout=main would edit Herdr's own layout; pick another name (default: main-usage)." >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MOD_SRC="$REPO_DIR/mods/ai-usage-monitor"
HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
MOD_DST="$HERDR_HOME/mods/ai-usage-monitor"
# An explicit HERDR_APP (even one that doesn't exist) is used as is: only when
# it's unset do we look for the app in ~/.local/bin and then on PATH.
if [[ -z "${HERDR_APP+x}" ]]; then
  HERDR_APP="$HOME/.local/bin/herdr-app"
  if [[ ! -x "$HERDR_APP" ]] && command -v herdr-app >/dev/null 2>&1; then
    HERDR_APP="$(command -v herdr-app)"
  fi
fi

# Shared by the Python steps below: refuse to write through symlinks or into
# non-regular files, and replace files atomically (temp file in the same
# folder + rename) only if they still hold what was read.
read -r -d '' PY_SAFE_IO <<'PY' || true
import json, os, stat, sys, tempfile

class Refused(Exception):
    pass

def read_regular(path):
    """Text of a regular file that is not a symlink, or None if absent."""
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(st.st_mode):
        raise Refused(f"{path} is a symlink; left unchanged")
    if not stat.S_ISREG(st.st_mode):
        raise Refused(f"{path} is not a regular file; left unchanged")
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "r", encoding="utf-8") as f:
        return f.read()

def atomic_replace(path, text, expected):
    """Write text to path via a temp file + rename. expected=None means path must not exist yet."""
    folder = os.path.dirname(path) or "."
    try:
        mode = stat.S_IMODE(os.lstat(path).st_mode)
    except FileNotFoundError:
        um = os.umask(0)
        os.umask(um)
        mode = 0o666 & ~um
    fd, tmp = tempfile.mkstemp(dir=folder, prefix="." + os.path.basename(path) + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, mode)
        if expected is None:
            if os.path.lexists(path):
                raise Refused(f"{path} appeared while writing; left unchanged")
        elif read_regular(path) != expected:
            raise Refused(f"{path} changed while writing; left unchanged")
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise
PY

mkdir -p "$HERDR_HOME/mods"
if [[ -e "$MOD_DST" && ! -L "$MOD_DST" ]]; then
  # A real folder here is someone's install (e.g. from herdr.dev); never write into it.
  echo "$MOD_DST exists and is not a symlink; leaving it alone. Move it away to link this checkout instead." >&2
  exit 1
fi
ln -sfn "$MOD_SRC" "$MOD_DST"
echo "Linked $MOD_DST -> $MOD_SRC"

if [[ "$WITH_KEYBIND" -eq 1 ]]; then
  KEYS_FILE="$HERDR_HOME/keys.json"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    SHORTCUT="cmd-shift-u"
  else
    SHORTCUT="ctrl-shift-u"
  fi
  if [[ -e "$KEYS_FILE" || -L "$KEYS_FILE" ]]; then
    read -r -d '' PY_STEP_1 <<'PY' || true
path, shortcut, layout_name = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    original = read_regular(path)
    data = json.loads(original)
except Refused as e:
    print(f"Note: {e}", file=sys.stderr)
    sys.exit(0)
except ValueError as e:
    print(f"Note: {path} is not valid JSON ({e}); left unchanged", file=sys.stderr)
    sys.exit(0)
if not isinstance(data, dict):
    print(f"Note: {path} is not a JSON object; left unchanged", file=sys.stderr)
    sys.exit(0)

def is_ours(val):
    if val == "mod.open:ai-usage-monitor":
        return True
    if not isinstance(val, dict):
        return False
    cmd, args = val.get("command"), val.get("args") or {}
    return (
        (cmd == "pane.split" and args.get("mod") == "ai-usage-monitor")
        or (cmd == "mod.open" and args.get("name") == "ai-usage-monitor")
        or (cmd == "layout.toggle" and args.get("id") == "ai-usage-panel")
    )

# Same shape as the repo's keys.json: the floating window everywhere, and the
# cross-tab side panel while the usage layout is shown.
wanted = {
    "global": "mod.open:ai-usage-monitor",
    f"layout:{layout_name}": {"command": "layout.toggle", "args": {"id": "ai-usage-panel"}},
}
changed = False
for section, desired in wanted.items():
    sec = data.setdefault(section, {})
    if not isinstance(sec, dict):
        print(f"{section} in {path} is not an object; left unchanged")
        continue
    existing = sec.get(shortcut)
    if existing is None or (is_ours(existing) and existing != desired):
        sec[shortcut] = desired
        changed = True
        print(f"{'Updated' if existing is not None else 'Added'} {section}.{shortcut} in {path}")
    elif existing == desired:
        print(f"{section}.{shortcut} already set")
    else:
        print(f"{section}.{shortcut} is bound to something else; left unchanged")
if changed:
    try:
        atomic_replace(path, json.dumps(data, indent=2) + "\n", original)
    except Refused as e:
        print(f"Note: {e}", file=sys.stderr)
PY
    python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_STEP_1" "$KEYS_FILE" "$SHORTCUT" "$LAYOUT_NAME"
  else
    echo "Note: $KEYS_FILE not found yet; open Herdr once or add $SHORTCUT manually."
  fi
fi

if [[ "$WITH_BAR" -eq 1 ]]; then
  LAYOUTS_DIR="$HERDR_HOME/layouts"
  MAIN_LAYOUT="$LAYOUTS_DIR/main.json"
  TARGET_LAYOUT="$LAYOUTS_DIR/$LAYOUT_NAME.json"
  mkdir -p "$LAYOUTS_DIR"

  if [[ ! -e "$TARGET_LAYOUT" && ! -L "$TARGET_LAYOUT" ]]; then
    CLONE_ARGS="$(python3 -I -c 'import json, sys; print(json.dumps({"name": "main", "as": sys.argv[1]}))' "$LAYOUT_NAME")"
    if [[ -x "$HERDR_APP" ]] && "$HERDR_APP" do layout.clone "$CLONE_ARGS" >/dev/null 2>&1; then
      echo "Cloned 'main' layout to '$LAYOUT_NAME' via herdr-app."
    elif [[ -f "$MAIN_LAYOUT" ]]; then
      read -r -d '' PY_STEP_2 <<'PY' || true
src, dst = sys.argv[1], sys.argv[2]
with open(src, "r", encoding="utf-8") as f:
    text = f.read()
try:
    atomic_replace(dst, text, None)
except Refused as e:
    print(f"Note: {e}", file=sys.stderr)
    sys.exit(1)
print(f"Copied {src} -> {dst}")
PY
      python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_STEP_2" "$MAIN_LAYOUT" "$TARGET_LAYOUT"
    else
      echo "Note: $MAIN_LAYOUT not found yet; open Herdr once, then re-run with --with-bar." >&2
    fi
  fi

  if [[ -L "$TARGET_LAYOUT" ]]; then
    echo "Note: $TARGET_LAYOUT is a symlink; left unchanged." >&2
  elif [[ -f "$TARGET_LAYOUT" ]]; then
    read -r -d '' PY_STEP_3 <<'PY' || true
path = sys.argv[1]
try:
    original = read_regular(path)
except Refused as e:
    print(f"Note: {e}", file=sys.stderr)
    sys.exit(1)
doc = json.loads(original)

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

def find_slot(node, node_id):
    """(list, index) holding the node with this id anywhere in the tree, or None."""
    if not isinstance(node, dict):
        return None
    children = node.get("children")
    if isinstance(children, list):
        for i, child in enumerate(children):
            if isinstance(child, dict) and child.get("id") == node_id:
                return children, i
            hit = find_slot(child, node_id)
            if hit:
                return hit
    return None

def patch_status(node, anchor):
    if not isinstance(node, dict):
        return False
    children = node.get("children")
    if isinstance(children, list):
        for i, child in enumerate(children):
            if anchor == "status" and isinstance(child, dict) and child.get("id") == "status":
                if child.get("type") == "row":
                    child.setdefault("children", []).append(bar_block)
                    return True
                children[i] = {
                    "id": "status",
                    "type": "row",
                    "size": bar_row_size(child),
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
            if anchor == "work-bottom" and isinstance(child, dict) and child.get("id") == "work-bottom":
                # Keep the person's work-bottom content as the row's flexible first cell.
                kept = dict(child)
                kept["size"] = {"weight": 1}
                children[i] = {
                    "id": "status",
                    "type": "row",
                    "size": bar_row_size(child),
                    "resizable": False,
                    "divider": {"width": 0, "color": "border"},
                    "background": "chrome",
                    "children": [kept, bar_block],
                }
                return True
            if patch_status(child, anchor):
                return True
    return False

def bar_row_size(child):
    # Herdr's sheet layout ships work-bottom as an empty 8px spacer: the bar row
    # is never shorter than the 28px bar, and keeps a taller fixed height.
    size = child.get("size")
    px = size.get("px") if isinstance(size, dict) else None
    if isinstance(px, (int, float)) and not isinstance(px, bool) and px > 28:
        return {"px": px}
    return {"px": 28}

def patch_work_body(node):
    if not isinstance(node, dict):
        return False
    if node.get("id") == "work-body" and isinstance(node.get("children"), list):
        children = node["children"]
        target = children
        for c in children:
            if isinstance(c, dict) and c.get("id") == "sheet" and isinstance(c.get("children"), list):
                target = c["children"]
                break
        target.append(panel_block)
        return True
    for child in node.get("children") or []:
        if patch_work_body(child):
            return True
    return False

def refresh_existing(node_id, block, keep):
    """Update our block where it already is (anywhere in the tree) instead of adding a second one."""
    slot = find_slot(doc, node_id)
    if not slot:
        return None
    parent, i = slot
    merged = dict(block)
    for k in keep:
        if k in parent[i]:
            merged[k] = parent[i][k]
    parent[i] = merged
    return True

did_status = refresh_existing("ai-usage-bar", bar_block, ("size",)) or patch_status(doc, "status") or patch_status(doc, "work-bottom")
did_panel = refresh_existing("ai-usage-panel", panel_block, ("hidden", "size")) or patch_work_body(doc)

if (did_status or did_panel) and doc == json.loads(original):
    print(f"{path} already has the usage bar and side panel")
elif did_status or did_panel:
    try:
        atomic_replace(path, json.dumps(doc, indent=2) + "\n", original)
    except Refused as e:
        print(f"Note: {e}", file=sys.stderr)
        sys.exit(1)
    parts = []
    if did_status:
        parts.append("bottom usage bar")
    if did_panel:
        parts.append("persistent cross-tab side panel")
    print(f"Configured {' + '.join(parts)} in {path}")
else:
    print(f"Note: could not find 'status' or 'work-body' in {path} (left unchanged)")
PY
    python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_STEP_3" "$TARGET_LAYOUT"

    if [[ -x "$HERDR_APP" ]]; then
      SWITCH_ARGS="$(python3 -I -c 'import json, sys; print(json.dumps({"name": sys.argv[1]}))' "$LAYOUT_NAME")"
      "$HERDR_APP" do layout.switch "$SWITCH_ARGS" >/dev/null 2>&1 || true
    fi
  fi
fi

if [[ -x "$HERDR_APP" ]]; then
  "$HERDR_APP" check "$MOD_DST"
  echo "herdr-app check passed."
else
  echo "Note: herdr-app binary not found; skipped check."
fi
