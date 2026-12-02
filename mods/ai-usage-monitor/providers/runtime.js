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

function cleanEnvPairs(env) {
  if (!env || typeof env !== "object") return [];
  const pairs = [];
  for (const [k, v] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    if (v === null || v === undefined || v === "") continue;
    pairs.push([k, String(v)]);
  }
  return pairs;
}

/**
 * Runs a CLI binary on the local or remote Herdr machine, with a login-shell
 * fallback checking ~/.local/bin and Homebrew paths when remote PATH is minimal.
 * Optional `env` applies per-profile environment variables safely (expanding
 * leading `~/` against the real `$HOME` before applying overrides).
 */
export async function runCli(exec, machine, binary, args, timeout = 30000, env = null) {
  const opts = { timeout };
  if (machine) opts.on = machine;
  const envPairs = cleanEnvPairs(env);

  if (envPairs.length === 0) {
    try {
      const direct = await exec(binary, args, opts);
      if (direct.code === 0) return direct;
      if (direct.code !== 127) return direct;
    } catch {
      // Fall through to shell lookup below.
    }
  }

  // Resolve binary BEFORE applying any HOME override so ~/.local/bin stays discoverable.
  const shellCmd =
    `REAL_HOME="$HOME"; ` +
    `BIN="$1"; shift; ` +
    `RESOLVED=""; ` +
    `if command -v "$BIN" >/dev/null 2>&1; then RESOLVED="$(command -v "$BIN")"; ` +
    `elif [ -x "$REAL_HOME/.local/bin/$BIN" ]; then RESOLVED="$REAL_HOME/.local/bin/$BIN"; ` +
    `elif [ -x "/opt/homebrew/bin/$BIN" ]; then RESOLVED="/opt/homebrew/bin/$BIN"; ` +
    `elif [ -x "/usr/local/bin/$BIN" ]; then RESOLVED="/usr/local/bin/$BIN"; ` +
    `else echo "$BIN: command not found" >&2; exit 127; fi; ` +
    `ENV_COUNT="$1"; shift; ` +
    `i=0; while [ "$i" -lt "$ENV_COUNT" ]; do ` +
    `  K="$1"; V="$2"; shift 2; ` +
    `  case "$V" in "~") V="$REAL_HOME" ;; "~/"*) V="$REAL_HOME/\${V#~/}" ;; esac; ` +
    `  export "$K=$V"; ` +
    `  i=$((i + 1)); ` +
    `done; ` +
    `exec "$RESOLVED" "$@"`;

  const envArgs = [];
  for (const [k, v] of envPairs) {
    envArgs.push(k, v);
  }

  return exec(
    "/bin/sh",
    ["-lc", shellCmd, "--", binary, String(envPairs.length), ...envArgs, ...args],
    opts,
  );
}

/**
 * Runs an inline Python 3 script on the target machine, with optional per-profile env overrides.
 */
export async function runPython(exec, machine, script, args = [], timeout = 25000, env = null) {
  const opts = { timeout };
  if (machine) opts.on = machine;
  const envPairs = cleanEnvPairs(env);

  if (envPairs.length === 0) {
    try {
      return await exec("python3", ["-c", script, ...args], opts);
    } catch {
      return exec("/usr/bin/python3", ["-c", script, ...args], opts);
    }
  }

  // Pass env overrides via positional args into a tiny Python bootstrap so no shell quoting is needed.
  const wrapper =
    `import os, sys\n` +
    `real_home = os.path.expanduser("~")\n` +
    `n = int(sys.argv[1])\n` +
    `for i in range(n):\n` +
    `    k = sys.argv[2 + 2 * i]\n` +
    `    v = sys.argv[3 + 2 * i]\n` +
    `    if v == "~": v = real_home\n` +
    `    elif v.startswith("~/"): v = os.path.join(real_home, v[2:])\n` +
    `    os.environ[k] = v\n` +
    `sys.argv = [sys.argv[0]] + sys.argv[2 + 2 * n:]\n` +
    `exec(compile(sys.argv.pop(1), "<provider>", "exec"), {"__name__": "__main__"})\n`;

  const envArgs = [];
  for (const [k, v] of envPairs) {
    envArgs.push(k, v);
  }
  const pyArgs = ["-c", wrapper, String(envPairs.length), ...envArgs, script, ...args];

  try {
    return await exec("python3", pyArgs, opts);
  } catch {
    return exec("/usr/bin/python3", pyArgs, opts);
  }
}
