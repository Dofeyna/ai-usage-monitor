#!/usr/bin/env bash
set -euo pipefail

REMOVE_KEYBIND=0
REMOVE_LAYOUT=0
LAYOUT_NAME="main-usage"

for arg in "$@"; do
  case "$arg" in
    --remove-keybind) REMOVE_KEYBIND=1 ;;
    --remove-layout) REMOVE_LAYOUT=1 ;;
    --all)
      REMOVE_KEYBIND=1
      REMOVE_LAYOUT=1
      ;;
    --layout=*) LAYOUT_NAME="${arg#*=}" ;;
    *)
      echo "Usage: $0 [--remove-keybind] [--remove-layout] [--all] [--layout=main-usage]" >&2
      exit 2
      ;;
  esac
done

HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
MOD_DST="$HERDR_HOME/mods/ai-usage-monitor"
HERDR_APP="${HERDR_APP:-$HOME/.local/bin/herdr-app}"
if [[ ! -x "$HERDR_APP" ]] && command -v herdr-app >/dev/null 2>&1; then
  HERDR_APP="$(command -v herdr-app)"
fi

if [[ -L "$MOD_DST" || -e "$MOD_DST" ]]; then
  rm -rf "$MOD_DST"
  echo "Removed $MOD_DST"
else
  echo "Mod link not found at $MOD_DST (already removed)"
fi

if [[ "$REMOVE_KEYBIND" -eq 1 ]]; then
  KEYS_FILE="$HERDR_HOME/keys.json"
  if [[ -f "$KEYS_FILE" ]]; then
    python3 - "$KEYS_FILE" <<'PY'
import json, sys
path = sys.argv[1]
with open(path, "r", encoding="utf-8") as f:
    data = json.load(f)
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
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    print(f"Removed keybind(s) {', '.join(removed)} from {path}")
else:
    print(f"No ai-usage-monitor keybinds found in {path}")
PY
  fi
fi

if [[ "$REMOVE_LAYOUT" -eq 1 ]]; then
  TARGET_LAYOUT="$HERDR_HOME/layouts/$LAYOUT_NAME.json"
  if [[ -x "$HERDR_APP" ]]; then
    "$HERDR_APP" do layout.switch '{"name":"main"}' >/dev/null 2>&1 || true
  fi
  if [[ -f "$TARGET_LAYOUT" ]]; then
    rm -f "$TARGET_LAYOUT"
    echo "Removed layout $TARGET_LAYOUT (switched to 'main')"
  else
    echo "Layout $TARGET_LAYOUT not found"
  fi
fi

echo "Note: ~/.config/herdr-app/ai-usage-accounts.json (if created) was left untouched."
