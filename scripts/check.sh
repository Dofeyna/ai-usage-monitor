#!/usr/bin/env bash
# Checks the mod the way Herdr loads it, in every place it can be shown, and
# runs the unit tests (tests/unit, and tests/node when Node is installed). Needs the Herdr desktop app (`herdr-app`) on PATH.
#
#   ./scripts/check.sh            all modes + unit tests
#   ./scripts/check.sh --canary   also prove a failing test is reported
set -euo pipefail

ROOT="$(CDPATH= cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MOD="$ROOT/mods/ai-usage-monitor"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ai-usage-check.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
command -v herdr-app >/dev/null || { echo "herdr-app not found on PATH" >&2; exit 1; }

check_mod() {
  python3 -I - "$1" <<'PY'
import os, signal, subprocess, sys
process = subprocess.Popen(["herdr-app", "check", sys.argv[1]], start_new_session=True)
try:
    sys.exit(process.wait(timeout=30))
except subprocess.TimeoutExpired:
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()
    sys.exit("Herdr check timed out after 30 seconds")
PY
}

fail=0

# `herdr-app check` can't pass props, so each mode gets a copy of the mod whose
# `props` import is replaced by a constant.
MODES=(
  'window|{}'
  'overlay|{"overlay":"check"}'
  'bar|{"mode":"bar"}'
  'sidebar|{"mode":"sidebar"}'
  'panel|{"mode":"panel"}'
  'settings|{"settings":true,"settingsTab":"general"}'
  'settings-alerts|{"settings":true,"settingsTab":"alerts"}'
  'settings-profiles|{"settings":true,"settingsTab":"profiles"}'
  'provider|{"provider":"claude"}'
)
for spec in "${MODES[@]}"; do
  name="${spec%%|*}"; props="${spec#*|}"
  dir="$WORK/mode-$name/ai-usage-monitor"
  mkdir -p "$(dirname "$dir")" && cp -R "$MOD" "$dir"
  python3 -I - "$dir/main.js" "$props" <<'PY'
import sys
path, props = sys.argv[1], sys.argv[2]
s = open(path).read()
assert s.count("\n  props,\n") == 1, "props import not found"
s = s.replace("\n  props,\n", "\n", 1)
s = s.replace('} from "herdr";\n', '} from "herdr";\nconst props = () => (' + props + ');\n', 1)
open(path, "w").write(s)
PY
  if out="$(check_mod "$dir" 2>&1)"; then
    echo "ok    $name"
  else
    echo "FAIL  $name"; echo "$out" | sed 's/^/      /'; fail=1
  fi
done

run_unit() {
  local canary="$1" dir="$WORK/unit-$1"
  mkdir -p "$dir"
  cp "$ROOT/tests/unit/main.js" "$ROOT/tests/unit/mod.json" "$MOD/format.js" "$MOD/layoutSetup.js" "$dir/"
  cp -R "$MOD/providers" "$dir/providers"
  local result="$dir/result.txt"
  python3 -I - "$dir/main.js" "$result" "$canary" <<'PY'
import sys
p, result, canary = sys.argv[1:]
s = open(p).read().replace("__RESULT_PATH__", result).replace("__CANARY__", canary)
open(p, "w").write(s)
PY
  local diagnostics status=0
  diagnostics="$(check_mod "$dir" 2>&1)" || status=$?
  if [[ -f "$result" ]]; then
    cat "$result"
    if [[ "$status" -ne 0 ]]; then
      printf '%s\n' "$diagnostics" "Herdr unit checker exited with status $status"
    fi
  else
    printf '%s\n' "$diagnostics" "no result file"
  fi
}

unit="$(run_unit 0)"
if [[ "$(tail -1 <<<"$unit")" == "ALL PASSED" ]]; then
  echo "ok    unit tests ($(grep -c '^ok' <<<"$unit") assertions)"
else
  echo "FAIL  unit tests"; grep -v '^ok' <<<"$unit" | sed 's/^/      /'; fail=1
fi

# Multi-copy logic in main.js (leases, external edits, profile saves) under Node
# with stubbed Herdr modules. Skipped when Node isn't installed.
if command -v node >/dev/null; then
  if out="$(cd "$ROOT" && node --no-deprecation --import ./tests/node/register.mjs --test tests/node/*.test.mjs 2>&1)"; then
    echo "ok    node tests ($(grep -cE '^(ok|✔) ' <<<"$out") passed, node $(node --version))"
  else
    echo "FAIL  node tests"; echo "$out" | sed 's/^/      /'; fail=1
  fi
else
  echo "skip  node tests (node not found)"
fi

if [[ "${1:-}" == "--canary" ]]; then
  if grep -q "FAIL \[layout\] CANARY" <<<"$(run_unit 1)"; then
    echo "ok    canary failure was reported"
  else
    echo "FAIL  canary failure was NOT reported: test results can't be trusted"; fail=1
  fi
fi

exit $fail
