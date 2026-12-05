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
MOD_DST="$HERDR_HOME/mods/ai-usage-monitor"
# An explicit HERDR_APP (even one that doesn't exist) is used as is: only when
# it's unset do we look for the app in ~/.local/bin and then on PATH.
if [[ -z "${HERDR_APP+x}" ]]; then
  HERDR_APP="$HOME/.local/bin/herdr-app"
  if [[ ! -x "$HERDR_APP" ]] && command -v herdr-app >/dev/null 2>&1; then
    HERDR_APP="$(command -v herdr-app)"
  fi
fi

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

status=0
if [[ -L "$MOD_DST" ]]; then
  # The installer makes a symlink: remove the link only, never what it points to.
  rm -f "$MOD_DST"
  echo "Removed link $MOD_DST"
elif [[ -e "$MOD_DST" ]]; then
  if [[ "$FORCE_REMOVE_DIR" -eq 1 ]]; then
    rm -rf "$MOD_DST"
    echo "Removed folder $MOD_DST"
  else
    echo "$MOD_DST is a real folder, not this installer's symlink (e.g. installed from herdr.dev or edited by hand)." >&2
    echo "Left it in place. Re-run with --force-remove-dir to delete it and everything in it." >&2
    status=1
  fi
else
  echo "Mod link not found at $MOD_DST (already removed)"
fi

if [[ "$REMOVE_KEYBIND" -eq 1 ]]; then
  KEYS_FILE="$HERDR_HOME/keys.json"
  if [[ -e "$KEYS_FILE" || -L "$KEYS_FILE" ]]; then
    read -r -d '' PY_KEYS <<'PY' || true
path = sys.argv[1]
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

removed = []
for section in list(data.keys()):
    sec = data[section]
    if not (section == "global" or section.startswith("layout:")) or not isinstance(sec, dict):
        continue
    for key in list(sec.keys()):
        if is_ours(sec[key]):
            del sec[key]
            removed.append(f"{section}.{key}")
    if section.startswith("layout:") and not sec:
        del data[section]
if removed:
    try:
        atomic_replace(path, json.dumps(data, indent=2) + "\n", original)
    except Refused as e:
        print(f"Note: {e}", file=sys.stderr)
        sys.exit(0)
    print(f"Removed keybind(s) {', '.join(removed)} from {path}")
else:
    print(f"No ai-usage-monitor keybinds found in {path}")
PY
    python3 -I -c "$PY_SAFE_IO"$'\n'"$PY_KEYS" "$KEYS_FILE"
  fi
fi

if [[ "$REMOVE_LAYOUT" -eq 1 ]]; then
  TARGET_LAYOUT="$HERDR_HOME/layouts/$LAYOUT_NAME.json"
  SWITCHED=""
  if [[ -x "$HERDR_APP" ]] && "$HERDR_APP" do layout.switch '{"name":"main"}' >/dev/null 2>&1; then
    SWITCHED="; switched to 'main'"
  fi
  if [[ -L "$TARGET_LAYOUT" ]]; then
    rm -f "$TARGET_LAYOUT"
    echo "Removed layout link $TARGET_LAYOUT (its target was left alone$SWITCHED)"
  elif [[ -f "$TARGET_LAYOUT" ]]; then
    rm -f "$TARGET_LAYOUT"
    echo "Removed layout $TARGET_LAYOUT${SWITCHED:+ (${SWITCHED#; })}"
  else
    echo "Layout $TARGET_LAYOUT not found"
  fi
fi

echo "Note: $HERDR_HOME/ai-usage-accounts.json (if created) was left untouched."
exit "$status"
