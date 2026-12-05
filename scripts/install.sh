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

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
MOD_SRC="$REPO_DIR/mods/ai-usage-monitor"
HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
if [[ "$HERDR_HOME" == "~" ]]; then
  HERDR_HOME="$HOME"
elif [[ "$HERDR_HOME" == "~/"* ]]; then
  HERDR_HOME="$HOME/${HERDR_HOME#\~/}"
fi
MOD_DST="$HERDR_HOME/mods/ai-usage-monitor"
# Refuse a symlinked Herdr app root or managed subdirectory before changing files.
# Ancestors above HERDR_HOME (e.g. /tmp -> /private/tmp, /home -> /var/home, or
# a dotfiles-managed ~/.config) are resolved once to their canonical path.
HERDR_HOME="$(python3 -I - "$HERDR_HOME" <<'PY_CHECK_ROOT'
import os, stat, sys
raw = os.path.abspath(sys.argv[1])
if os.path.islink(raw):
    sys.exit("Refusing a symlink at the Herdr target root: " + raw)
if os.path.lexists(raw) and not stat.S_ISDIR(os.lstat(raw).st_mode):
    sys.exit("Herdr target is not a directory: " + raw)
parent_real = os.path.realpath(os.path.dirname(raw))
root = os.path.join(parent_real, os.path.basename(raw))
for sub in ("mods", "layouts"):
    path = os.path.join(root, sub)
    if os.path.islink(path):
        sys.exit("Refusing a symlink in the Herdr target path: " + path)
    if os.path.lexists(path) and not stat.S_ISDIR(os.lstat(path).st_mode):
        sys.exit("Herdr target is not a directory: " + path)
print(root)
PY_CHECK_ROOT
)"
MOD_DST="$HERDR_HOME/mods/ai-usage-monitor"
# An explicit HERDR_APP (even one that doesn't exist) is used as is: only when
# it's unset do we look for the app in ~/.local/bin and then on PATH.
if [[ -z "${HERDR_APP+x}" ]]; then
  HERDR_APP="$HOME/.local/bin/herdr-app"
  if [[ ! -f "$HERDR_APP" || ! -x "$HERDR_APP" ]] && command -v herdr-app >/dev/null 2>&1; then
    HERDR_APP="$(command -v herdr-app)"
  fi
fi

# Shared by the Python steps below: refuse to write through symlinks or into
# non-regular files, and replace files atomically (temp file in the same
# folder + rename) only if they still hold what was read.
read -r -d '' PY_SAFE_IO <<'PY' || true
import fcntl, json, os, secrets, stat, sys

class Refused(Exception):
    pass

HERDR_ROOT = os.environ["HERDR_SAFE_ROOT"]

def open_folder(folder, create=False):
    target = os.path.abspath(folder)
    root = os.path.abspath(HERDR_ROOT)
    if target != root and not target.startswith(root + os.sep):
        raise Refused(f"{target} is outside {root}")
    if os.path.islink(root):
        raise Refused(f"{root} is a symlink")
    if create:
        os.makedirs(root, exist_ok=True)
    current = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        rel = os.path.relpath(target, root)
        if rel != ".":
            for part in rel.split(os.sep):
                if not part or part == ".":
                    continue
                if create:
                    try:
                        os.mkdir(part, dir_fd=current)
                    except FileExistsError:
                        pass
                next_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
                os.close(current)
                current = next_fd
        return current
    except BaseException:
        os.close(current)
        raise

def read_at(fd, name):
    try:
        child = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    except FileNotFoundError:
        return None
    except OSError as err:
        raise Refused(f"{name} could not be opened safely") from err
    with os.fdopen(child, "r", encoding="utf-8") as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
            raise Refused(f"{name} is not a regular file")
        return f.read()

def read_regular(path):
    fd = open_folder(os.path.dirname(path))
    try:
        return read_at(fd, os.path.basename(path))
    finally:
        os.close(fd)

def atomic_replace(path, text, expected):
    folder, name = os.path.split(path)
    parent = open_folder(folder)
    tmp = None
    try:
        # Cooperating install/uninstall writes serialize on this directory.
        fcntl.flock(parent, fcntl.LOCK_EX)
        if read_at(parent, name) != expected:
            raise Refused(f"{path} changed while writing; left unchanged")
        if expected is not None:
            mode = stat.S_IMODE(os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode)
        else:
            umask = os.umask(0)
            os.umask(umask)
            mode = 0o666 & ~umask
        temp_name = "." + name + "." + secrets.token_hex(12) + ".tmp"
        fd = os.open(temp_name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=parent)
        tmp = temp_name
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fchmod(f.fileno(), mode)
            os.fsync(f.fileno())
        if read_at(parent, name) != expected:
            raise Refused(f"{path} changed while writing; left unchanged")
        os.replace(tmp, name, src_dir_fd=parent, dst_dir_fd=parent)
        tmp = None
    finally:
        if tmp is not None:
            os.unlink(tmp, dir_fd=parent)
        os.close(parent)
PY

read -r -d '' PY_LINK <<'PY' || true
root, source, target = sys.argv[1:]
root_fd = open_folder(root, create=True)
try:
    try:
        os.mkdir("mods", dir_fd=root_fd)
    except FileExistsError:
        pass
    parent = os.open("mods", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
    try:
        fcntl.flock(parent, fcntl.LOCK_EX)
        name = "ai-usage-monitor"
        try:
            st = os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            os.symlink(source, name, dir_fd=parent)
        else:
            if not stat.S_ISLNK(st.st_mode):
                sys.exit(f"{target} exists and is not a symlink; leaving it alone.")
            tmp = "." + name + "." + secrets.token_hex(12)
            os.symlink(source, tmp, dir_fd=parent)
            try:
                current = os.stat(name, dir_fd=parent, follow_symlinks=False)
                if not os.path.samestat(current, st):
                    sys.exit(f"{target} changed during installation; leaving it alone.")
                os.replace(tmp, name, src_dir_fd=parent, dst_dir_fd=parent)
            finally:
                try:
                    os.unlink(tmp, dir_fd=parent)
                except FileNotFoundError:
                    pass
    finally:
        os.close(parent)
finally:
    os.close(root_fd)
print(f"Linked {target} -> {source}")
PY
HERDR_SAFE_ROOT="$HERDR_HOME" python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_LINK" "$HERDR_HOME" "$MOD_SRC" "$MOD_DST"

if [[ "$WITH_KEYBIND" -eq 1 ]]; then
  KEYS_FILE="$HERDR_HOME/keys.json"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    SHORTCUT="cmd-shift-u"
  else
    SHORTCUT="ctrl-shift-u"
  fi
  read -r -d '' PY_STEP_1 <<'PY' || true
path, shortcut, layout_name = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    original = read_regular(path)
    data = json.loads(original) if original is not None else {}
except Refused as e:
    print(f"Note: {e}", file=sys.stderr)
    sys.exit(1)
except ValueError as e:
    print(f"Note: {path} is not valid JSON ({e}); left unchanged", file=sys.stderr)
    sys.exit(1)
if not isinstance(data, dict):
    print(f"Note: {path} is not a JSON object; left unchanged", file=sys.stderr)
    sys.exit(1)

def is_ours(val):
    if val == "mod.open:ai-usage-monitor":
        return True
    if not isinstance(val, dict):
        return False
    cmd = val.get("command")
    args = val.get("args")
    if not isinstance(args, dict):
        args = {}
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
# keys.json has no per-platform sections, so a herdr.dev install merges both
# shortcuts. Drop this mod's binding of the other platform's one where this
# platform's is ours too (macOS Ctrl+Shift+U would only take a terminal key).
other = "ctrl-shift-u" if shortcut == "cmd-shift-u" else "cmd-shift-u"
for section, sec in data.items():
    if isinstance(sec, dict) and is_ours(sec.get(other)) and is_ours(sec.get(shortcut)):
        del sec[other]
        changed = True
        print(f"Removed {section}.{other} (not this platform's shortcut) from {path}")
if changed:
    try:
        atomic_replace(path, json.dumps(data, indent=2) + "\n", original)
    except Refused as e:
        print(f"Note: {e}", file=sys.stderr)
        sys.exit(1)
PY
  HERDR_SAFE_ROOT="$HERDR_HOME" python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_STEP_1" "$KEYS_FILE" "$SHORTCUT" "$LAYOUT_NAME"
fi

if [[ "$WITH_BAR" -eq 1 ]]; then
  LAYOUTS_DIR="$HERDR_HOME/layouts"
  MAIN_LAYOUT="$LAYOUTS_DIR/main.json"
  TARGET_LAYOUT="$LAYOUTS_DIR/$LAYOUT_NAME.json"
  HERDR_SAFE_ROOT="$HERDR_HOME" python3 -I -c "$PY_SAFE_IO"$'\n''os.close(open_folder(sys.argv[1], create=True))' "$LAYOUTS_DIR"

  if [[ ! -e "$TARGET_LAYOUT" && ! -L "$TARGET_LAYOUT" ]]; then
    CLONE_ARGS="$(python3 -I -c 'import json, sys; print(json.dumps({"name": "main", "as": sys.argv[1]}))' "$LAYOUT_NAME")"
    if [[ -f "$HERDR_APP" && -x "$HERDR_APP" ]] && "$HERDR_APP" do layout.clone "$CLONE_ARGS" >/dev/null 2>&1; then
      echo "Cloned 'main' layout to '$LAYOUT_NAME' via herdr-app."
    elif [[ -e "$MAIN_LAYOUT" || -L "$MAIN_LAYOUT" ]]; then
      read -r -d '' PY_STEP_2 <<'PY' || true
src, dst = sys.argv[1], sys.argv[2]
try:
    text = read_regular(src)
    if text is None:
        print(f"Note: {src} not found yet; open Herdr once, then re-run with --with-bar.", file=sys.stderr)
        sys.exit(0)
    atomic_replace(dst, text, None)
except Refused as e:
    print(f"Note: {e}", file=sys.stderr)
    sys.exit(1)
print(f"Copied {src} -> {dst}")
PY
      HERDR_SAFE_ROOT="$HERDR_HOME" python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_STEP_2" "$MAIN_LAYOUT" "$TARGET_LAYOUT"
    else
      echo "Note: $MAIN_LAYOUT not found yet; open Herdr once, then re-run with --with-bar." >&2
    fi
  fi

  if [[ -L "$TARGET_LAYOUT" ]]; then
    echo "Note: $TARGET_LAYOUT is a symlink; left unchanged." >&2
    exit 1
  elif [[ -f "$TARGET_LAYOUT" ]]; then
    read -r -d '' PY_STEP_3 <<'PY' || true
path = sys.argv[1]
try:
    original = read_regular(path)
    if original is None:
        print(f"Note: {path} disappeared before patching; left unchanged", file=sys.stderr)
        sys.exit(1)
    doc = json.loads(original)
except Refused as e:
    print(f"Note: {e}", file=sys.stderr)
    sys.exit(1)
except ValueError as e:
    print(f"Note: {path} is not valid JSON ({e}); left unchanged", file=sys.stderr)
    sys.exit(1)
if not isinstance(doc, dict):
    print(f"Note: {path} is not a JSON object; left unchanged", file=sys.stderr)
    sys.exit(1)

bar_block = {
    "id": "ai-usage-bar",
    "type": "block",
    "size": {"px": 328},
    "content": {
        "mod": "ai-usage-monitor",
        "props": {"mode": "bar"},
    },
}

# A column like Herdr's own `panel`: layout corners only apply to containers.
panel_block = {
    "id": "ai-usage-panel",
    "type": "column",
    "hidden": True,
    "size": {"px": 390},
    "min": 300,
    "max": 640,
    "children": [{
        "id": "ai-usage-panel-body",
        "type": "block",
        "content": {
            "mod": "ai-usage-monitor",
            "props": {"mode": "panel"},
        },
    }],
}

PANEL_LOOK_FIELDS = ("background", "corners", "padding", "radius", "border", "shadow")

def sync_panel_option_looks(doc):
    """Where an option restyles Herdr's `panel` (Pane gaps), give ours the same look."""
    options = doc.get("options")
    if not isinstance(options, dict) or not find_slot(doc, "panel") or not find_slot(doc, "ai-usage-panel"):
        return
    for option in options.values():
        sets = option.get("set") if isinstance(option, dict) else None
        if not isinstance(sets, dict):
            continue
        for patch in sets.values():
            if not isinstance(patch, dict) or "ai-usage-panel" in patch or not isinstance(patch.get("panel"), dict):
                continue
            look = {k: v for k, v in patch["panel"].items() if k in PANEL_LOOK_FIELDS}
            if look:
                patch["ai-usage-panel"] = look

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
                    child["size"] = bar_row_size(child)
                    if not isinstance(child.get("children"), list):
                        child["children"] = []
                    child["children"].append(bar_block)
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

def raise_bar_row(node):
    """Rerun repair: the fixed-height row holding the bar is at least 28px; taller sizes are kept."""
    if not isinstance(node, dict) or not isinstance(node.get("children"), list):
        return False
    if node.get("type") == "row" and any(isinstance(c, dict) and c.get("id") == "ai-usage-bar" for c in node["children"]):
        size = node.get("size")
        px = size.get("px") if isinstance(size, dict) else None
        if isinstance(px, (int, float)) and not isinstance(px, bool) and px < 28:
            node["size"] = {"px": 28}
        return True
    return any(raise_bar_row(c) for c in node["children"])

did_status = refresh_existing("ai-usage-bar", bar_block, ("size",)) or patch_status(doc, "status") or patch_status(doc, "work-bottom")
raise_bar_row(doc)
did_panel = refresh_existing("ai-usage-panel", panel_block, ("hidden", "size", "min", "max")) or patch_work_body(doc)
sync_panel_option_looks(doc)

if (did_status or did_panel) and doc == json.loads(original):
    if did_status and did_panel:
        print(f"{path} already has the usage bar and side panel")
    elif did_status:
        print(f"{path} already has the usage bar (no 'work-body' node for the side panel)")
    else:
        print(f"{path} already has the side panel (no 'status' or 'work-bottom' node for the bar)")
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
    HERDR_SAFE_ROOT="$HERDR_HOME" python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_STEP_3" "$TARGET_LAYOUT"

    if [[ -f "$HERDR_APP" && -x "$HERDR_APP" ]]; then
      SWITCH_ARGS="$(python3 -I -c 'import json, sys; print(json.dumps({"name": sys.argv[1]}))' "$LAYOUT_NAME")"
      "$HERDR_APP" do layout.switch "$SWITCH_ARGS" >/dev/null 2>&1 || true
    fi
  fi
fi

if [[ -f "$HERDR_APP" && -x "$HERDR_APP" ]]; then
  "$HERDR_APP" check "$MOD_DST"
  echo "herdr-app check passed."
else
  echo "Note: herdr-app binary not found; skipped check."
fi
