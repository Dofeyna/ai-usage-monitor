import { clampFraction, formatPercent } from "../format.js";
import { parseJsonPayload, runPython } from "./runtime.js";

// Queries local Ollama daemon (/api/ps and /api/tags) on the target machine
// to report loaded local models, VRAM footprint, and remaining memory headroom.
const OLLAMA_FETCH_SCRIPT = `
import json, os, subprocess, sys, urllib.request

host = (os.environ.get("OLLAMA_HOST") or "http://127.0.0.1:11434").strip().rstrip("/")
if not host.startswith("http://") and not host.startswith("https://"):
    host = "http://" + host

def get_json(path):
    req = urllib.request.Request(f"{host}{path}", headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=2.5) as resp:
        return json.loads(resp.read().decode("utf-8"))

def total_mem_bytes():
    try:
        if sys.platform == "darwin":
            return int(subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=2).strip())
        with open("/proc/meminfo", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    return int(line.split()[1]) * 1024
    except Exception:
        return None
    return None

try:
    ps = get_json("/api/ps")
except Exception:
    print(json.dumps({"ok": False, "error": "Ollama server not found or not running on " + host}))
    sys.exit(0)

tags = None
try:
    tags = get_json("/api/tags")
except Exception:
    tags = {"models": []}

print(json.dumps({
    "ok": True,
    "host": host,
    "running": ps.get("models") or [],
    "installedCount": len(tags.get("models") or []),
    "totalMemBytes": total_mem_bytes(),
}))
`;

function fmtGb(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0 GB";
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

function normalizeOllama(payload, machine) {
  const now = Date.now();
  const running = Array.isArray(payload.running) ? payload.running : [];
  const installedCount = Number(payload.installedCount || 0);
  const totalBytes = Number(payload.totalMemBytes || 0);

  let usedVramBytes = 0;
  for (const m of running) {
    usedVramBytes += Number(m.size_vram || m.size || 0);
  }

  const headroomFrac =
    totalBytes > 0 ? clampFraction(1 - usedVramBytes / totalBytes) : 1;

  const buckets = [];
  if (totalBytes > 0) {
    buckets.push({
      id: "ollama-vram",
      name: "Memory Headroom",
      window: "plan",
      remainingFraction: headroomFrac,
      resetMs: null,
      description: `${fmtGb(usedVramBytes)} loaded / ${fmtGb(totalBytes)} unified RAM`,
    });
  }

  for (let i = 0; i < running.length; i++) {
    const m = running[i];
    const sizeBytes = Number(m.size_vram || m.size || 0);
    const share = totalBytes > 0 ? clampFraction(1 - sizeBytes / totalBytes) : 1;
    buckets.push({
      id: `loaded-${i}`,
      name: m.name || m.model || `Model ${i + 1}`,
      window: fmtGb(sizeBytes),
      remainingFraction: share,
      resetMs: null,
      description: `Loaded in memory (${fmtGb(sizeBytes)})`,
    });
  }

  if (buckets.length === 0) {
    buckets.push({
      id: "ollama-idle",
      name: "Local Daemon Ready",
      window: "plan",
      remainingFraction: 1,
      resetMs: null,
      description: `${installedCount} local models installed · 0 loaded`,
    });
  }

  const runningNames = running.map((m) => m.name || m.model).filter(Boolean);

  return {
    providerId: "ollama",
    machine: machine || null,
    account: {
      label: running.length > 0 ? `${running.length} loaded` : "Idle",
      email: null,
      plan: `${installedCount} models`,
    },
    fetchedAt: now,
    lowestRemaining: headroomFrac,
    nextResetMs: null,
    summary: running.length > 0 ? `${running.length} run` : formatPercent(headroomFrac),
    note: `Local Ollama runtime at ${payload.host}. Shows active models in memory and remaining system RAM headroom.`,
    credits: {
      label: "VRAM USED",
      display: running.length > 0 ? fmtGb(usedVramBytes) : "0 GB",
      sub: `${installedCount} installed · ${running.length} loaded`,
    },
    groups: [
      {
        id: "ollama-runtime",
        name: "Local Ollama Models",
        description:
          runningNames.length > 0
            ? `Loaded: ${runningNames.join(", ")}`
            : `${installedCount} local models ready on ${machine || "this computer"}`,
        lowestRemaining: headroomFrac,
        buckets,
      },
    ],
  };
}

export const ollamaProvider = {
  id: "ollama",
  code: "OLM",
  name: "Ollama",
  shortName: "Ollama",
  subtitle: "Local Models & VRAM",
  optional: true,
  implemented: true,
  commandHint: "Ollama /api/ps & /api/tags",
  launchCmd: ["ollama", "list"],
  async fetch({ exec, machine, profile }) {
    const env = { ...(profile?.env || {}) };
    if (profile?.configDir && !env.OLLAMA_HOST && /^https?:\/\//i.test(profile.configDir)) {
      env.OLLAMA_HOST = profile.configDir;
    }

    const res = await runPython(exec, machine, OLLAMA_FETCH_SCRIPT, [], 8000, env);
    if (res.code !== 0) {
      const msg = (res.stderr || res.stdout || "").trim();
      throw new Error(msg || `Ollama helper exited with code ${res.code}`);
    }
    const payload = parseJsonPayload(res.stdout, "ollama status");
    if (!payload.ok) {
      throw new Error(payload.error || "Ollama server not found");
    }
    const snap = normalizeOllama(payload, machine);
    snap.profileId = profile?.id || "default";
    if (profile?.label) snap.profileLabel = profile.label;
    return snap;
  },
};
