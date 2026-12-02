// Shared local/remote command execution helpers for Herdr mods.

export function parseJsonPayload(stdout, label = "command") {
  const trimmed = (stdout ?? "").trim();
  if (!trimmed) throw new Error(`Empty output from ${label}`);
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error(`Could not parse JSON response from ${label}`);
  }
}

/**
 * Runs a CLI binary on the local or remote Herdr machine, with a login-shell
 * fallback checking ~/.local/bin and Homebrew paths when remote PATH is minimal.
 */
export async function runCli(exec, machine, binary, args, timeout = 30000) {
  const opts = { timeout };
  if (machine) opts.on = machine;

  try {
    const direct = await exec(binary, args, opts);
    if (direct.code === 0) return direct;
    if (direct.code !== 127) return direct;
  } catch {
    // Fall through to shell lookup below.
  }

  const shellCmd =
    `BIN="$1"; shift; ` +
    `if command -v "$BIN" >/dev/null 2>&1; then exec "$BIN" "$@"; ` +
    `elif [ -x "$HOME/.local/bin/$BIN" ]; then exec "$HOME/.local/bin/$BIN" "$@"; ` +
    `elif [ -x "/opt/homebrew/bin/$BIN" ]; then exec "/opt/homebrew/bin/$BIN" "$@"; ` +
    `elif [ -x "/usr/local/bin/$BIN" ]; then exec "/usr/local/bin/$BIN" "$@"; ` +
    `else echo "$BIN: command not found" >&2; exit 127; fi`;

  return exec("/bin/sh", ["-lc", shellCmd, "--", binary, ...args], opts);
}

/**
 * Runs an inline Python 3 script on the target machine.
 */
export async function runPython(exec, machine, script, args = [], timeout = 25000) {
  const opts = { timeout };
  if (machine) opts.on = machine;

  try {
    return await exec("python3", ["-c", script, ...args], opts);
  } catch {
    return exec("/usr/bin/python3", ["-c", script, ...args], opts);
  }
}
