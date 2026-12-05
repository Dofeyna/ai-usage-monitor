import { CHECK_CREDENTIAL_SH, cleanProfileEnv, envRef, ENV_REF_PREFIX } from "./accounts.js";

// Shared local/remote command execution helpers for Herdr mods.

/** Largest credential reference file that is read; the rest is ignored. */
export const CREDENTIAL_FILE_MAX_BYTES = 65536;

/**
 * Runs python3, then /usr/bin/python3 when python3 can't be found: either the
 * exec rejects (Herdr) or it reports the shell's "not found" code 127 (the CLI).
 */
async function execPython(exec, rawArgs, opts) {
  // -I (isolated): no script/current folder on sys.path, no PYTHON* variables,
  // no user site-packages, so a stray json.py in the cwd can't be imported.
  const args = ["-I", ...rawArgs];
  try {
    const res = await exec("python3", args, opts);
    if (res?.code !== 127) return res;
  } catch {
    // Fall through to the absolute path.
  }
  return exec("/usr/bin/python3", args, opts);
}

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

def safe_error(name, e):
    # Fixed text only: exception messages can quote request headers (a bad key
    # with a newline ends up in http.client's ValueError) or upstream bodies.
    if isinstance(e, _ue.HTTPError):
        return name + " returned HTTP " + str(int(e.code))
    if isinstance(e, _ue.URLError) or isinstance(e, OSError):
        return name + ": network error"
    if isinstance(e, _json.JSONDecodeError):
        return name + ": unexpected response"
    if isinstance(e, ValueError):
        return name + ": request refused (not an approved endpoint, or an invalid credential)"
    return name + ": request failed"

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

function cleanEnvPairs(env) {
  return Object.entries(cleanProfileEnv(env).env || {}).map(([key, value]) => {
    const ref = envRef(value);
    return [key, ref ? `${ENV_REF_PREFIX}${ref.kind}:${ref.target}` : value];
  });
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
    CHECK_CREDENTIAL_SH +
    // reject_ctrl (from CHECK_CREDENTIAL_SH) refuses a secret with control characters.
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
    `  case "$V" in "~") V="$REAL_HOME" ;; "~/"*) V="$REAL_HOME/\${V#"~/"}" ;; ` +
    // Only a regular file that is not a symlink is read, and at most 64 KiB of
    // it: a FIFO or device fails the -f test instead of blocking the shell.
    `    "${ENV_REF_PREFIX}file:"*) P="\${V#${ENV_REF_PREFIX}file:}"; case "$P" in "~/"*) P="$REAL_HOME/\${P#"~/"}" ;; esac; V=""; if [ -f "$P" ] && [ ! -L "$P" ]; then V="$(head -c ${CREDENTIAL_FILE_MAX_BYTES} -- "$P" 2>/dev/null)" || V=""; fi; require_credential "$K" "$V"; reject_ctrl "$K" "$V" ;; ` +
    `    "${ENV_REF_PREFIX}fromEnv:"*) V="$(printenv -- "\${V#${ENV_REF_PREFIX}fromEnv:}" 2>/dev/null)" || V=""; require_credential "$K" "$V"; reject_ctrl "$K" "$V" ;; ` +
    `    "${ENV_REF_PREFIX}keychain:"*) V="$(security find-generic-password -w -s "\${V#${ENV_REF_PREFIX}keychain:}" 2>/dev/null)" || V=""; require_credential "$K" "$V"; reject_ctrl "$K" "$V" ;; ` +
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

  if (envPairs.length === 0) return execPython(exec, ["-c", script, ...args], opts);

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
    // O_NOFOLLOW refuses a symlink, O_NONBLOCK keeps a FIFO from blocking the
    // open, and only a regular file is read, up to a fixed size.
    `                import stat\n` +
    `                fd = os.open(os.path.expanduser(target), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))\n` +
    `                try:\n` +
    `                    if not stat.S_ISREG(os.fstat(fd).st_mode): raise OSError("not a regular file")\n` +
    `                    v = os.read(fd, ${CREDENTIAL_FILE_MAX_BYTES}).decode("utf-8").strip()\n` +
    `                finally:\n` +
    `                    os.close(fd)\n` +
    `            elif kind == "fromEnv": v = os.environ.get(target, "")\n` +
    `            elif kind == "keychain":\n` +
    `                import subprocess\n` +
    `                v = subprocess.run(["security", "find-generic-password", "-w", "-s", target], capture_output=True, text=True, timeout=10, check=True).stdout.strip()\n` +
    `            else: v = ""\n` +
    `        except Exception: v = ""\n` +
    `        v = v.strip()\n` +
    `        if not v or any(ord(c) < 32 or ord(c) == 127 for c in v):\n` +
    `            print("Credential reference unavailable: " + k, file=sys.stderr)\n` +
    `            sys.exit(78)\n` +
    `    os.environ[k] = v\n` +
    `sys.argv = [sys.argv[0]] + sys.argv[2 + 2 * n:]\n` +
    `exec(compile(sys.argv.pop(1), "<provider>", "exec"), {"__name__": "__main__"})\n`;

  const envArgs = [];
  for (const [k, v] of envPairs) {
    envArgs.push(k, v);
  }
  const pyArgs = ["-c", wrapper, String(envPairs.length), ...envArgs, script, ...args];

  return execPython(exec, pyArgs, opts);
}

/** A helper exit as fixed text: never its stderr or stdout. */
export function helperExitError(res, name) {
  const line = String(res?.stderr || "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^Credential reference unavailable: [A-Za-z_][A-Za-z0-9_]*$/.test(l));
  if (res?.code === 78 && line) return new Error(line);
  if (res?.code === 127) return new Error(`${name} helper: python3 not found`);
  return new Error(`${name} helper exited with code ${res?.code}`);
}
