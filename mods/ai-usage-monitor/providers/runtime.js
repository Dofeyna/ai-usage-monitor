// Shared local/remote command execution helpers for Herdr mods.

/**
 * Python prelude for provider scripts that send a credential. Each script sets
 * ALLOWED_HOSTS; safe_urlopen() refuses anything that isn't HTTPS to one of
 * them and never follows a redirect (urllib would forward the Authorization
 * header to the new host). pick_region() chooses one regional endpoint from
 * *_REGION (or a *_BASE_URL that must be one of the known ones), so a key is
 * never retried against a second origin.
 */
export const SAFE_HTTP_PY = `
import json as _json, os as _os, sys as _sys
import urllib.error as _ue, urllib.parse as _up, urllib.request as _ur

class _NoRedirect(_ur.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise _ue.HTTPError(req.full_url, code, "refused redirect to " + (_up.urlsplit(newurl).hostname or "?"), headers, fp)

_opener = _ur.build_opener(_NoRedirect)

def safe_urlopen(req, timeout=12):
    u = _up.urlsplit(req.full_url)
    host = (u.hostname or "").lower()
    if u.scheme != "https" or host not in ALLOWED_HOSTS or u.port not in (None, 443):
        raise ValueError("refused request to " + u.scheme + "://" + host + ": not an approved HTTPS endpoint")
    return _opener.open(req, timeout=timeout)

def pick_region(prefix, regions, path):
    region = (_os.environ.get(prefix + "_REGION") or "").strip().lower()
    base = (_os.environ.get(prefix + "_BASE_URL") or "").strip().rstrip("/")
    if base:
        match = [k for k, v in regions.items() if v == base]
        if not match:
            print(_json.dumps({"ok": False, "error": prefix + "_BASE_URL must be one of " + ", ".join(regions.values()) + " (or set " + prefix + "_REGION)."}))
            _sys.exit(0)
        region = match[0]
    region = region or "global"
    if region not in regions:
        print(_json.dumps({"ok": False, "error": prefix + "_REGION must be one of: " + ", ".join(regions)}))
        _sys.exit(0)
    return regions[region] + path
`;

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

// Mirrors providers/accounts.js (imported there would be circular).
const ENV_REF_PREFIX = "@@ai-usage-ref:";
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION|AUTH)/i;

/**
 * Env pairs for the runners. A `{ file | fromEnv | keychain }` reference
 * travels as a marker naming where the value is, and is resolved by the
 * process on the target machine, so a secret never appears in a command
 * line. A secret-looking name with a plain value is dropped.
 */
function cleanEnvPairs(env) {
  if (!env || typeof env !== "object") return [];
  const pairs = [];
  for (const [k, v] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const kinds = ["file", "fromEnv", "keychain"].filter((x) => typeof v[x] === "string" && v[x].trim());
      if (kinds.length === 1) pairs.push([k, `${ENV_REF_PREFIX}${kinds[0]}:${v[kinds[0]].trim()}`]);
      continue;
    }
    if (v === null || v === undefined || v === "") continue;
    if (SECRET_NAME.test(k)) continue;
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
    `  case "$V" in "~") V="$REAL_HOME" ;; "~/"*) V="$REAL_HOME/\${V#~/}" ;; ` +
    `    "${ENV_REF_PREFIX}file:"*) P="\${V#${ENV_REF_PREFIX}file:}"; case "$P" in "~/"*) P="$REAL_HOME/\${P#~/}" ;; esac; V="$(cat "$P")" ;; ` +
    `    "${ENV_REF_PREFIX}fromEnv:"*) V="$(printenv "\${V#${ENV_REF_PREFIX}fromEnv:}")" ;; ` +
    `    "${ENV_REF_PREFIX}keychain:"*) V="$(security find-generic-password -w -s "\${V#${ENV_REF_PREFIX}keychain:}")" ;; ` +
    `  esac; ` +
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
    `    elif v.startswith("${ENV_REF_PREFIX}"):\n` +
    `        kind, _, target = v[len("${ENV_REF_PREFIX}"):].partition(":")\n` +
    `        try:\n` +
    `            if kind == "file":\n` +
    `                with open(os.path.expanduser(target), encoding="utf-8") as fh: v = fh.read().strip()\n` +
    `            elif kind == "fromEnv": v = os.environ.get(target, "")\n` +
    `            elif kind == "keychain":\n` +
    `                import subprocess\n` +
    `                v = subprocess.run(["security", "find-generic-password", "-w", "-s", target], capture_output=True, text=True, timeout=10).stdout.strip()\n` +
    `            else: v = ""\n` +
    `        except Exception: v = ""\n` +
    `        if not v: continue\n` +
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
