#!/usr/bin/env python3
"""Dev server for maestro-js with no-cache headers on every response.

Run: python3 serve.py [port]   (default 8765)

Plain python3 -m http.server sends ETag + caches aggressively, so JS/CSS
edits don't surface without a hard refresh. This wrapper sends
Cache-Control: no-store on every response so the browser always pulls fresh.

CUEVAULT LOCAL BROKER + BOUNCER
-------------------------------
This server brokers the static chassis's `deep_infer` tool to a bigger local
model -- but only for a PAIRED caller. The bouncer is the gate:

  1. On startup the broker prints a PAIRING CODE to this console (out of band --
     the human reads it here and types it into the web face). In real CueVault
     this is the SD Reader displaying it; here it is stdout.
  2. The page POSTs the code to /api/pair. On match the broker mints a
     capability token, BINDS it to the page's Origin, and returns it. The page
     stores it and presents it on every /api/infer call.
  3. /api/infer requires a valid, unexpired, origin-matched capability. No
     token -> 401. Wrong origin -> 401. This is what stops a random local page
     (or a DNS-rebinding tab) from driving your machine.

The pairing code is the disposable that travels; the model/vault never do. On
public Pages there is no broker at all, so the tool degrades to "not connected."

deep: routes through Jeff's readiness cascade -- it serves the BEST runnable
engine (gemma2:27b when the Touchstone card is plugged in and active), gated by
provenance, and degrades down the ladder (14b -> bedrock 7b -> baseline) as
cards come and go. CUEVAULT_MODEL is the floor it falls back to if the cascade
is unreachable.

Config via env (local dev only; intentionally absent by default):
    CUEVAULT_MODEL    ollama fallback tag (default: qwen2.5:7b-instruct-q4_K_M)
    CUEVAULT_MAESTRO  maestro repo root, for the cascade (default: vault parent)
    CUEVAULT_OLLAMA   ollama base url   (default: http://localhost:11434)
    CUEVAULT_VAULT    path to a Jeff vault dir; each exchange saved there as a
                      take. Absent -> inference still works, no save.
    CUEVAULT_CAP_TTL  capability lifetime in seconds (default: 43200 = 12h)
"""
import hmac
import json
import os
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request
from http.server import HTTPServer, SimpleHTTPRequestHandler

_MODEL = os.environ.get("CUEVAULT_MODEL", "qwen2.5:7b-instruct-q4_K_M")
_OLLAMA = os.environ.get("CUEVAULT_OLLAMA", "http://localhost:11434").rstrip("/")
_VAULT = os.environ.get("CUEVAULT_VAULT", "").strip()
# Maestro repo root, so the broker can reach Jeff's model_host (the cascade).
# Default: the vault's parent (vault-cuevault lives inside the maestro repo).
_MAESTRO_ROOT = os.environ.get("CUEVAULT_MAESTRO", "").strip() or (
    os.path.dirname(_VAULT) if _VAULT else os.path.expanduser("~/maestro"))
_VAULT_PY = os.environ.get("CUEVAULT_VAULT_PY", sys.executable)
_CAP_TTL = int(os.environ.get("CUEVAULT_CAP_TTL", "43200"))
# Origins allowed to reach /api cross-origin. The public github.io face is the
# whole point of this lane; localhost stays for same-machine dev. Anything else
# is refused at the CORS layer (belt) and the origin-bound capability
# (suspenders). Override with CUEVAULT_ALLOWED_ORIGINS (comma-separated).
_ALLOWED_ORIGINS = set(
    o.strip() for o in os.environ.get(
        "CUEVAULT_ALLOWED_ORIGINS",
        "https://nickcottrell.github.io,http://localhost:8765,http://127.0.0.1:8765",
    ).split(",") if o.strip()
)

# --- bouncer state (in-memory; broker restart -> re-pair) ---------------------
# Unambiguous alphabet (no 0/O/1/I/L) so the code is easy to read off a console
# and type into a field without transcription errors.
_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
_PAIRING_CODE = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(8))
# The pairing code is ONE-TIME and time-limited: it pairs exactly one caller,
# within the TTL, then it is spent. An unused code also expires on its own.
# Re-pairing requires minting a fresh code (run pairing again). Default 5
# minutes; override with CUEVAULT_PAIR_TTL.
_PAIR_TTL = int(os.environ.get("CUEVAULT_PAIR_TTL", "300"))
_PAIR_STATE = {"born": time.time(), "used": False}
# token -> {"origin": str|None, "expires": float}
_CAPS = {}


def _norm_code(s):
    """Normalize a typed code: drop punctuation/space, uppercase. So 'abcd-efgh',
    'ABCDEFGH', and 'abcd efgh' all compare equal to the printed code."""
    return re.sub(r"[^A-Za-z0-9]", "", s or "").upper()


def _pretty_code(code):
    return code[:4] + "-" + code[4:]


def _mint_capability(origin):
    token = secrets.token_hex(24)
    _CAPS[token] = {"origin": origin or None, "expires": time.time() + _CAP_TTL}
    return token


def _check_capability(token, origin):
    """Return (ok, reason). A capability is good only if it exists, has not
    expired, and -- if it was bound to an origin at pair time -- the request's
    Origin matches exactly. An origin-bound cap with a missing/mismatched Origin
    is rejected, so a stolen browser token cannot be replayed from a CLI."""
    cap = _CAPS.get(token or "")
    if not cap:
        return False, "not paired"
    if time.time() > cap["expires"]:
        _CAPS.pop(token, None)
        return False, "capability expired -- re-pair"
    if cap["origin"]:
        if origin != cap["origin"]:
            return False, "origin mismatch"
    return True, ""


def _ollama_generate(prompt, timeout=120):
    """Run the prompt against the local Ollama model. Returns the reply text.
    Raises on failure so the caller reports honestly rather than fabricating."""
    payload = json.dumps({"model": _MODEL, "prompt": prompt, "stream": False}).encode()
    req = urllib.request.Request(
        _OLLAMA + "/api/generate",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8", "replace"))
    return (data.get("response") or "").strip()


# --- the cascade: serve the best runnable engine, gate-enforced ---------------
# The broker is a bouncer, not a model picker. It delegates "which engine?" to
# maestro's model_host (Jeff's readiness cascade) so deep: always rides the best
# rung currently reachable -- gemma2:27b on the Touchstone card when it's up,
# degrading down the ladder when it's not. Import is lazy + cached: the public
# Pages face never has this, and a missing maestro tree must not crash the door.
_MH = None
_MH_TRIED = False


def _model_host():
    global _MH, _MH_TRIED
    if _MH_TRIED:
        return _MH
    _MH_TRIED = True
    try:
        # Pin cue-mem's token store to the repo root. The broker runs out of
        # tree, so without this cue-mem would resolve .claude/ relative to CWD
        # and read an empty store -- the cascade would collapse to the baseline.
        os.environ.setdefault("CUE_MEM_HOME", _MAESTRO_ROOT)
        lib = os.path.join(_MAESTRO_ROOT, "cue-mem", "lib")
        if lib not in sys.path:
            sys.path.insert(0, lib)
        import model_host as mh
        _MH = mh
    except Exception as e:
        print("  [cascade] model_host unavailable (%s) -- deep: floors on %s" % (e, _MODEL))
        _MH = None
    return _MH


def _resolve_engine(want=None):
    """Resolve which engine deep: should run. With `want` (an alias like
    'gemma' / '14b'), pick the matching runnable engine or None if it isn't
    available. Without it, take the configured default (set via the Jeff TUI),
    falling back to the best runnable. Returns {ref, ollama_id, name} or None
    to signal 'fall back to CUEVAULT_MODEL'.

    The default is deliberately NOT 'best' (params): the biggest model may not
    fit comfortably in RAM. The TUI default is the machine-appropriate pick;
    the heavy model stays one explicit alias away (deep:gemma ...)."""
    mh = _model_host()
    if not mh:
        return None
    try:
        r = mh.readiness()
    except Exception as e:
        print("  [cascade] readiness failed (%s) -- floor on %s" % (e, _MODEL))
        return None
    runnable = [e for e in r.get("cascade", []) if e.get("runnable")]
    if not runnable:
        return None

    def _entry(e):
        return {"ref": e["ref"], "ollama_id": e.get("ollama_id") or e["ref"],
                "name": e.get("name") or e["ref"]}

    if want:
        w = want.strip().lower()
        for e in runnable:
            hay = (e.get("ref", "") + " " + (e.get("ollama_id") or "") + " "
                   + (e.get("name") or "")).lower()
            if w in hay:
                return _entry(e)
        return None  # asked-for engine isn't runnable -> caller decides

    # Default path: configured default first, then best runnable, then anything.
    for target in (r.get("default"), r.get("best_runnable")):
        if target:
            for e in runnable:
                if e["ref"] == target:
                    return _entry(e)
    return _entry(runnable[0])


def _cascade_generate(prompt):
    """Run the prompt on the chosen engine via the gate. Returns
    (reply, served_model_tag).

    An optional leading engine directive picks a specific engine on demand:
    'deep:gemma write X' arrives here as 'gemma write X', so we peel the first
    token and, IF it names a runnable engine, route there; otherwise the whole
    text is the prompt and the default engine serves it. Falls back to the floor
    model on any miss so the door never goes dark (no cascade, no runnable
    engine, or a gate refusal -- e.g. the card was ejected mid-request)."""
    eng = None
    parts = prompt.split(None, 1)
    if len(parts) == 2:
        cand = _resolve_engine(want=parts[0])
        if cand:
            eng, prompt = cand, parts[1]  # explicit engine directive
    if eng is None:
        eng = _resolve_engine()  # default engine
    if not eng:
        return _ollama_generate(prompt), _MODEL
    res = _model_host().run(eng["ref"], prompt, max_tokens=1024, timeout=300)
    if res.get("ok"):
        return (res.get("text") or "").strip(), eng["ollama_id"]
    print("  [cascade] %s refused (%s) -- degrading to %s"
          % (eng["ref"], res.get("reason"), _MODEL))
    return _ollama_generate(prompt), _MODEL


def _vault_save(prompt, reply, model=None):
    """Land one exchange in the local Jeff vault as a take. Best-effort; a save
    failure NEVER blocks the reply -- the conversation is the deliverable, the
    take is the durable record.

    Prefer the vault's OWN declared tool (tools-in-vaults): shell to
    cuevault_land so the landing capability travels with the vault. If the
    target has no tool surface, or the call fails, fall back to a dumb flat-file
    take so a record still lands. Returns the take slug/filename, or None.
    """
    if not _VAULT or not os.path.isdir(_VAULT):
        return None
    model = model or _MODEL

    # 1. Through the vault's own tool, if it declares one.
    server = os.path.join(_VAULT, "app", "mcp", "server.py")
    if os.path.isfile(server):
        try:
            args = {"prompt": prompt, "reply": reply, "model": model, "channel": "web"}
            proc = subprocess.run(
                [_VAULT_PY, server, "--call", "cuevault_land", "--json", json.dumps(args)],
                capture_output=True, text=True, timeout=20,
                cwd=os.path.dirname(server),
            )
            if proc.returncode == 0 and proc.stdout.strip():
                rec = json.loads(proc.stdout.strip())
                if rec.get("landed"):
                    return rec.get("slug")
        except Exception:
            pass  # fall through to the dumb drop

    # 2. Fallback: a flat take in the vault's takes/ dir (or its root).
    try:
        stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
        takes_dir = os.path.join(_VAULT, "takes")
        dest = takes_dir if os.path.isdir(takes_dir) else _VAULT
        take = {"kind": "deep_infer", "minted_at": stamp, "model": model,
                "prompt": prompt, "reply": reply}
        name = "take-deepinfer-%s.json" % stamp
        with open(os.path.join(dest, name), "w") as fh:
            json.dump(take, fh, indent=2)
        return name
    except Exception:
        return None


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def _send_cors(self):
        """Echo an allowlisted Origin so the browser will read cross-origin /api
        responses. Same-origin local dev needs none of this; it is the public
        github.io face reaching the local broker that does."""
        origin = self.headers.get("Origin", "")
        if origin in _ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

    def _send_json(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self._send_cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        # CORS + Private Network Access preflight. A public https page reaching
        # http://localhost is a public->private request; Chrome only allows it
        # if we grant it here. We answer only for allowlisted origins.
        origin = self.headers.get("Origin", "")
        self.send_response(204)
        if origin in _ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
            if self.headers.get("Access-Control-Request-Private-Network") == "true":
                self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()

    def _read_body(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        raw = self.rfile.read(length).decode("utf-8", "replace") if length else ""
        try:
            return json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            return None

    def _bearer(self):
        auth = self.headers.get("Authorization", "")
        return auth[7:].strip() if auth.startswith("Bearer ") else ""

    def do_POST(self):
        if self.path == "/api/pair":
            self._handle_pair()
        elif self.path == "/api/infer":
            self._handle_infer()
        else:
            self._send_json(404, {"error": "no route"})

    def _handle_pair(self):
        data = self._read_body()
        if data is None:
            self._send_json(400, {"error": "invalid json"})
            return
        supplied = _norm_code(data.get("code", ""))
        # One-time + time-limited. A spent or expired code never pairs again,
        # whatever is supplied (so probing leaks nothing) — a fresh code must be
        # minted to pair again. State checks come before the code compare.
        if _PAIR_STATE["used"]:
            self._send_json(401, {"error": "pairing code already used -- generate a new one"})
            return
        if time.time() - _PAIR_STATE["born"] > _PAIR_TTL:
            self._send_json(401, {"error": "pairing code expired -- generate a new one"})
            return
        # Constant-time compare so a wrong code leaks no timing signal.
        if not supplied or not hmac.compare_digest(supplied, _PAIRING_CODE):
            self._send_json(401, {"error": "bad pairing code"})
            return
        origin = self.headers.get("Origin")
        token = _mint_capability(origin)
        _PAIR_STATE["used"] = True  # consume: the code is a one-time connection
        print("  cuevault · paired %s · cap minted (ttl %ds) · code consumed" % (origin or "(cli)", _CAP_TTL))
        self._send_json(200, {"token": token, "origin": origin, "ttl": _CAP_TTL})

    def _handle_infer(self):
        ok, reason = _check_capability(self._bearer(), self.headers.get("Origin"))
        if not ok:
            self._send_json(401, {"error": reason})
            return

        data = self._read_body()
        if data is None:
            self._send_json(400, {"error": "invalid json"})
            return
        prompt = (data.get("prompt") or "").strip()
        if not prompt:
            self._send_json(400, {"error": "empty prompt"})
            return
        if len(prompt) > 8000:
            self._send_json(413, {"error": "prompt too long"})
            return

        try:
            reply, served = _cascade_generate(prompt)
        except urllib.error.URLError as e:
            self._send_json(503, {"error": "model unreachable: %s" % e.reason})
            return
        except Exception as e:
            self._send_json(500, {"error": "inference failed: %s" % e})
            return

        saved = _vault_save(prompt, reply, model=served)
        self._send_json(200, {"reply": reply, "model": served, "saved": saved})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    # Bind loopback-only by default: this broker fronts a local model, so it must
    # not be reachable from the LAN. Presence is the moat -- you reach it by being
    # ON this machine, not on this network. Override with CUEVAULT_HOST only if
    # you deliberately want a wider bind.
    host = os.environ.get("CUEVAULT_HOST", "127.0.0.1")
    server = HTTPServer((host, port), NoCacheHandler)
    print(f"maestro-js dev server · http://localhost:{port}/ · bind {host} · no-store cache headers")
    _eng = _resolve_engine()
    _serving = ("cascade · %s (%s)" % (_eng["ollama_id"], _eng["name"])) if _eng \
        else ("floor · %s (cascade unreachable)" % _MODEL)
    print(f"  cuevault broker · deep: serves {_serving} · ollama {_OLLAMA} · vault {_VAULT or '(none)'}")
    print("  ┌─────────────────────────────────────────────┐")
    print("  │  PAIRING CODE:  %-29s│" % _pretty_code(_PAIRING_CODE))
    print("  │  type  pair: %-32s│" % _pretty_code(_PAIRING_CODE))
    print("  │  in the web drawer to unlock the big model.   │")
    print("  └─────────────────────────────────────────────┘")
    print("  one-time code · expires in %d min · run pairing again to reconnect"
          % (_PAIR_TTL // 60))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
