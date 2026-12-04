// Optional opt-in HTTPS webhook alert delivery (ntfy, Slack, Discord, generic JSON).
// URL comes from ~/.config/herdr-app/ai-usage-accounts.json ("webhook": { "url": ..., "format": "auto" })
// and may be a plain https:// URL or a credential reference ({ file }, { fromEnv }, { keychain }).
// Enforces HTTPS-only, refuses redirects, and scrubs emails/IPs/home paths before sending.
import { runPython, parseJsonPayload } from "./runtime.js";
import { envRef } from "./accounts.js";

const WEBHOOK_SCRIPT = `
import json, os, re, subprocess, sys
import urllib.error, urllib.parse, urllib.request

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "refused redirect", headers, fp)

opener = urllib.request.build_opener(_NoRedirect)

def scrub(text):
    s = str(text or "")
    s = re.sub(r"[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+", "<email>", s)
    s = re.sub(r"\\b\\d{1,3}(?:\\.\\d{1,3}){3}\\b", "<ip>", s)
    s = re.sub(r"/(?:Users|home)/[^/\\s\"']+", "~", s)
    return s

def resolve_url(raw):
    if isinstance(raw, str):
        return raw.strip()
    if isinstance(raw, dict):
        if "file" in raw:
            with open(os.path.expanduser(str(raw["file"])), encoding="utf-8") as fh:
                return fh.read().strip()
        if "fromEnv" in raw:
            return os.environ.get(str(raw["fromEnv"]), "").strip()
        if "keychain" in raw:
            return subprocess.run(
                ["security", "find-generic-password", "-w", "-s", str(raw["keychain"])],
                capture_output=True, text=True, timeout=10, check=True,
            ).stdout.strip()
    return ""

req_data = json.loads(sys.argv[1])
url = resolve_url(req_data.get("url"))
u = urllib.parse.urlsplit(url)
if u.scheme != "https" or not u.hostname:
    print(json.dumps({"ok": False, "error": "Webhook URL must be HTTPS."}))
    sys.exit(0)

fmt = str(req_data.get("format") or "auto").lower()
host = u.hostname.lower()
if fmt == "auto":
    if host.endswith("discord.com") or host.endswith("discordapp.com"):
        fmt = "discord"
    elif host.endswith("hooks.slack.com"):
        fmt = "slack"
    elif host == "ntfy.sh" or "ntfy" in host:
        fmt = "ntfy"
    else:
        fmt = "json"

title = scrub(req_data.get("title") or "AI Usage Monitor")
body = scrub(req_data.get("body") or "")
level = str(req_data.get("level") or "info")
event = str(req_data.get("event") or "alert")
text_block = (title + "\\n" + body).strip() if body else title

headers = {"User-Agent": "ai-usage-monitor/1.0"}
if fmt == "discord":
    payload = json.dumps({"content": ("**" + title + "**\\n" + body).strip() if body else ("**" + title + "**")}).encode("utf-8")
    headers["Content-Type"] = "application/json"
elif fmt == "slack":
    payload = json.dumps({"text": ("*" + title + "*\\n" + body).strip() if body else ("*" + title + "*")}).encode("utf-8")
    headers["Content-Type"] = "application/json"
elif fmt == "ntfy":
    payload = (body or title).encode("utf-8")
    headers["Title"] = title[:120]
    headers["Priority"] = "high" if level in ("error", "warning") else "default"
    headers["Content-Type"] = "text/plain; charset=utf-8"
else:
    payload = json.dumps({
        "source": "ai-usage-monitor",
        "event": event,
        "level": level,
        "title": title,
        "body": body,
    }).encode("utf-8")
    headers["Content-Type"] = "application/json"

try:
    http_req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    with opener.open(http_req, timeout=8) as resp:
        code = getattr(resp, "status", 200)
        print(json.dumps({"ok": 200 <= code < 300, "status": code, "format": fmt}))
except urllib.error.HTTPError as e:
    print(json.dumps({"ok": False, "error": f"HTTP {e.code}"}))
except Exception:
    print(json.dumps({"ok": False, "error": "Webhook request failed."}))
`;

/** Safe label describing a configured webhook without leaking secret URL paths. */
export function describeWebhookTarget(webhook) {
  if (!webhook || !webhook.url) return null;
  const ref = envRef(webhook.url);
  if (ref) return `${ref.kind} ref (${webhook.format || "auto"})`;
  try {
    const host = new URL(webhook.url).hostname;
    return `${host} (${webhook.format || "auto"})`;
  } catch {
    return "configured";
  }
}

export async function sendWebhookAlert({ exec, webhook, event, title, body = "", level = "info" }) {
  if (!webhook || !webhook.url) return { ok: false, error: "No webhook configured." };
  const res = await runPython(
    exec,
    null,
    WEBHOOK_SCRIPT,
    [JSON.stringify({ url: webhook.url, format: webhook.format || "auto", event, title, body, level })],
    10000,
  );
  if (res.code !== 0) {
    return { ok: false, error: "Webhook helper failed." };
  }
  return parseJsonPayload(res.stdout, "webhook");
}
