import { parseJsonPayload, runPython } from "./runtime.js";

const HEALTH_SCRIPT = `
import json, os, re, shutil, subprocess, sys

def get_cpu():
    try:
        cpus = os.cpu_count() or 1
        load1 = os.getloadavg()[0]
        pct = min(100, max(0, round((load1 / cpus) * 100)))
        return {"load1": round(load1, 2), "cpus": cpus, "pct": pct}
    except Exception:
        return None

def get_mem():
    try:
        if sys.platform == "darwin":
            total_s = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=3).strip()
            total = int(total_s)
            vm = subprocess.check_output(["vm_stat"], text=True, timeout=3)
            m_page = re.search(r"page size of (\\d+) bytes", vm)
            page = int(m_page.group(1)) if m_page else 16384
            pages = {}
            for line in vm.splitlines():
                m = re.match(r"^([^:]+):\\s+(\\d+)\\.", line.strip())
                if m:
                    pages[m.group(1).strip()] = int(m.group(2))
            active = pages.get("Pages active", 0)
            wired = pages.get("Pages wired down", 0)
            compressed = pages.get("Pages occupied by compressor", 0)
            used = (active + wired + compressed) * page
            pct = min(100, max(0, round((used / total) * 100))) if total > 0 else 0
            return {
                "usedGb": round(used / (1024 ** 3), 1),
                "totalGb": round(total / (1024 ** 3), 0),
                "pct": pct,
            }
        else:
            info = {}
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    parts = line.split(":")
                    if len(parts) == 2:
                        k = parts[0].strip()
                        v = int(parts[1].strip().split()[0]) * 1024
                        info[k] = v
            total = info.get("MemTotal", 0)
            avail = info.get("MemAvailable", info.get("MemFree", 0))
            used = max(0, total - avail)
            pct = min(100, max(0, round((used / total) * 100))) if total > 0 else 0
            return {
                "usedGb": round(used / (1024 ** 3), 1),
                "totalGb": round(total / (1024 ** 3), 0),
                "pct": pct,
            }
    except Exception:
        return None

def get_tailscale(include_ip):
    bins = []
    found = shutil.which("tailscale")
    if found:
        bins.append(found)
    if sys.platform == "darwin":
        app_bin = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
        if os.path.isfile(app_bin):
            bins.append(app_bin)
    for b in bins:
        try:
            r = subprocess.run([b, "ip", "-4"], capture_output=True, text=True, timeout=2)
            if r.returncode == 0:
                ip = (r.stdout.strip().splitlines() or [""])[0].strip()
                if re.fullmatch(r"\\d+\\.\\d+\\.\\d+\\.\\d+", ip):
                    return {"connected": True, "ip": ip if include_ip else None}
        except Exception:
            pass
    # Fallback: detect utun Tailscale CGNAT address (100.64.0.0/10) via ifconfig
    try:
        r = subprocess.run(["ifconfig"], capture_output=True, text=True, timeout=2)
        if r.returncode == 0:
            for m in re.finditer(r"inet\\s+(100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d+\\.\\d+)", r.stdout):
                return {"connected": True, "ip": m.group(1) if include_ip else None}
    except Exception:
        pass
    return None

include_ip = len(sys.argv) > 1 and sys.argv[1] == "1"

print(json.dumps({
    "ok": True,
    "cpu": get_cpu(),
    "mem": get_mem(),
    "tailscale": get_tailscale(include_ip),
}))
`;

export async function fetchMachineHealth({ exec, machine, includeIp = false }) {
  const res = await runPython(exec, machine, HEALTH_SCRIPT, [includeIp ? "1" : "0"], 10000);
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || "").trim() || `health check exited ${res.code}`);
  }
  const payload = parseJsonPayload(res.stdout, "machine health");
  return {
    machine: machine || null,
    fetchedAt: Date.now(),
    cpu: payload.cpu || null,
    mem: payload.mem || null,
    tailscale: payload.tailscale || null,
  };
}
