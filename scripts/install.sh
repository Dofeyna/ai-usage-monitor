#!/usr/bin/env bash
set -euo pipefail

WITH_KEYBIND=0
for arg in "$@"; do
  case "$arg" in
    --with-keybind) WITH_KEYBIND=1 ;;
    *)
      echo "Usage: $0 [--with-keybind]" >&2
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

  if [[ -f "$KEYS_FILE" ]]; then
    python3 - "$KEYS_FILE" "$SHORTCUT" <<'PY'
import json, sys
path, shortcut = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    data = json.load(f)
global_map = data.setdefault("global", {})
if shortcut not in global_map:
    global_map[shortcut] = {
        "command": "pane.split",
        "args": {"direction": "right", "mod": "ai-usage-monitor"},
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    print(f"Added {shortcut} to {path}")
else:
    print(f"{shortcut} already set in {path} (left unchanged)")
PY
  else
    echo "Note: $KEYS_FILE not found yet; open Herdr once or add $SHORTCUT manually."
  fi
fi

if [[ -x "$HERDR_APP" ]]; then
  "$HERDR_APP" check "$MOD_DST"
  echo "herdr-app check passed."
else
  echo "Note: herdr-app binary not found; skipped check."
fi
