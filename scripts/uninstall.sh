#!/usr/bin/env bash
set -euo pipefail

REMOVE_KEYBIND=0
REMOVE_LAYOUT=0
FORCE_REMOVE_DIR=0
LAYOUT_NAME="main-usage"

for arg in "$@"; do
  case "$arg" in
    --remove-keybind) REMOVE_KEYBIND=1 ;;
    --remove-layout) REMOVE_LAYOUT=1 ;;
    --all)
      REMOVE_KEYBIND=1
      REMOVE_LAYOUT=1
      ;;
    --force-remove-dir) FORCE_REMOVE_DIR=1 ;;
    --layout=*) LAYOUT_NAME="${arg#*=}" ;;
    *)
      echo "Usage: $0 [--remove-keybind] [--remove-layout] [--all] [--layout=main-usage] [--force-remove-dir]" >&2
      exit 2
      ;;
  esac
done

if [[ ! "$LAYOUT_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ || "$LAYOUT_NAME" == *..* ]]; then
  echo "Invalid --layout name '$LAYOUT_NAME': use letters, digits, '.', '_' or '-' (no '/' or '..')." >&2
  exit 2
fi
if [[ "$LAYOUT_NAME" == "main" && "$REMOVE_LAYOUT" -eq 1 ]]; then
  echo "Refusing to delete Herdr's own 'main' layout." >&2
  exit 2
fi

HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
if [[ "$HERDR_HOME" == "~" ]]; then
  HERDR_HOME="$HOME"
elif [[ "$HERDR_HOME" == "~/"* ]]; then
  HERDR_HOME="$HOME/${HERDR_HOME#\~/}"
fi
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

read -r -d '' PY_SAFE_IO <<'PY' || true
import fcntl, json, os, secrets, stat, sys

class Refused(Exception):
    pass

HERDR_ROOT = os.environ["HERDR_SAFE_ROOT"]

def open_folder(folder):
    target = os.path.abspath(folder)
    root = os.path.abspath(HERDR_ROOT)
    if target != root and not target.startswith(root + os.sep):
        raise Refused(f"{target} is outside {root}")
    if os.path.islink(root):
        raise Refused(f"{root} is a symlink")
    current = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        rel = os.path.relpath(target, root)
        if rel != ".":
            for part in rel.split(os.sep):
                if not part or part == ".":
                    continue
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

status=0
read -r -d '' PY_REMOVE_MOD <<'PY' || true
import shutil
path, force = sys.argv[1:]
folder, name = os.path.split(path)
try:
    parent = open_folder(folder)
except FileNotFoundError:
    print(f"Mod link not found at {path} (already removed)")
    sys.exit(0)
try:
    fcntl.flock(parent, fcntl.LOCK_EX)
    try:
        entry = os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        print(f"Mod link not found at {path} (already removed)")
        sys.exit(0)
    if stat.S_ISLNK(entry.st_mode):
        os.unlink(name, dir_fd=parent)
        print(f"Removed link {path}")
    elif stat.S_ISDIR(entry.st_mode) and force == "1":
        if not shutil.rmtree.avoids_symlink_attacks:
            sys.exit("This Python cannot remove the directory safely.")
        # Python 3.9 lacks the rmtree(dir_fd=...) parameter.
        os.fchdir(parent)
        shutil.rmtree(name)
        print(f"Removed folder {path}")
    elif stat.S_ISREG(entry.st_mode) and force == "1":
        os.unlink(name, dir_fd=parent)
        print(f"Removed file {path}")
    elif force == "1":
        sys.exit(f"Refusing to remove special file {path}.")
    else:
        sys.exit(f"{path} is not this installer's link. Use --force-remove-dir to remove it.")
finally:
    os.close(parent)
PY
HERDR_SAFE_ROOT="$HERDR_HOME" python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_REMOVE_MOD" "$MOD_DST" "$FORCE_REMOVE_DIR" || status=1

if [[ "$REMOVE_KEYBIND" -eq 1 ]]; then
  KEYS_FILE="$HERDR_HOME/keys.json"
  if [[ -e "$KEYS_FILE" || -L "$KEYS_FILE" ]]; then
    read -r -d '' PY_KEYS <<'PY' || true
path = sys.argv[1]
try:
    original = read_regular(path)
    if original is None:
        print(f"Keybinds file {path} not found")
        sys.exit(0)
    data = json.loads(original)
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

removed = []
for section in list(data.keys()):
    sec = data[section]
    if not (section == "global" or section.startswith("layout:")) or not isinstance(sec, dict):
        continue
    section_removed = False
    for key in list(sec.keys()):
        if is_ours(sec[key]):
            del sec[key]
            removed.append(f"{section}.{key}")
            section_removed = True
    if section_removed and section.startswith("layout:") and not sec:
        del data[section]
if removed:
    try:
        atomic_replace(path, json.dumps(data, indent=2) + "\n", original)
    except Refused as e:
        print(f"Note: {e}", file=sys.stderr)
        sys.exit(1)
    print(f"Removed keybind(s) {', '.join(removed)} from {path}")
else:
    print(f"No ai-usage-monitor keybinds found in {path}")
PY
    HERDR_SAFE_ROOT="$HERDR_HOME" python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_KEYS" "$KEYS_FILE" || status=1
  fi
fi

if [[ "$REMOVE_LAYOUT" -eq 1 ]]; then
  TARGET_LAYOUT="$HERDR_HOME/layouts/$LAYOUT_NAME.json"
  read -r -d '' PY_REMOVE_LAYOUT <<'PY' || true
import subprocess
path, app = sys.argv[1:]
def owns(node):
    if not isinstance(node, dict):
        return False
    content = node.get("content")
    if node.get("id") in ("ai-usage-bar", "ai-usage-panel", "ai-usage-panel-body") and isinstance(content, dict):
        if content.get("mod") == "ai-usage-monitor":
            return True
    children = node.get("children")
    return isinstance(children, list) and any(map(owns, children))

folder, name = os.path.split(path)
try:
    parent = open_folder(folder)
except FileNotFoundError:
    print(f"Layout {path} not found")
    sys.exit(0)
try:
    fcntl.flock(parent, fcntl.LOCK_EX)
    try:
        before = os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        print(f"Layout {path} not found")
        sys.exit(0)
    if not stat.S_ISREG(before.st_mode):
        sys.exit(f"Refusing to remove non-regular layout file: {path}")
    text = read_at(parent, name)
    if text is None or not owns(json.loads(text)):
        sys.exit(f"Refusing to remove an unrecognized layout: {path}")
    if os.path.isfile(app) and os.access(app, os.X_OK):
        try:
            subprocess.run([app, "do", "layout.switch", '{"name":"main"}'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        except (OSError, subprocess.TimeoutExpired):
            pass
    after = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if not os.path.samestat(before, after) or before.st_mtime_ns != after.st_mtime_ns:
        sys.exit(f"Layout changed during removal: {path}")
    os.unlink(name, dir_fd=parent)
    print(f"Removed layout {path}")
except (OSError, ValueError, TypeError, Refused):
    sys.exit(f"Could not safely remove layout: {path}")
finally:
    os.close(parent)
PY
  HERDR_SAFE_ROOT="$HERDR_HOME" python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_REMOVE_LAYOUT" "$TARGET_LAYOUT" "$HERDR_APP" || status=1
fi

echo "Note: $HERDR_HOME/ai-usage-accounts.json (if created) was left untouched."
exit "$status"
