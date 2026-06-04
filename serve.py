#!/usr/bin/env python3
"""Dev server for maestro-js with no-cache headers on every response.

Run: python3 serve.py [port]   (default 8765)

Plain python3 -m http.server sends ETag + caches aggressively, so JS/CSS
edits don't surface without a hard refresh. This wrapper sends
Cache-Control: no-store on every response so the browser always pulls fresh.

LINE ONE LOCAL SEAM
-------------------
This server also bridges the Line One front door to the Jeff vault for LOCAL
development. POST /api/line-one/intake lands a message in vault-line-one by
shelling to its declared tool (server.py --call line_one_intake). In production
this hop is replaced by transport (CueSync + the bouncer); the browser never
touches the vault directly. Here, on one machine, it does -- so the loop is
visible end to end without AWS.

Config via env (set these locally; they are intentionally absent here):
    LINE_ONE_VAULT  path to the vault   (required for the local bridge)
    LINE_ONE_PY     python with mcp     (default: the interpreter running this)
"""
import json
import os
import subprocess
import sys
from http.server import HTTPServer, SimpleHTTPRequestHandler

# No machine paths baked in -- the vault lives in a separate private repo and is
# wired via env for local dev only. Absent here, the intake route reports it is
# not configured rather than leaking any layout.
_VAULT = os.environ.get("LINE_ONE_VAULT", "").strip()
_VAULT_PY = os.environ.get("LINE_ONE_PY", sys.executable)
_VAULT_SERVER = os.path.join(_VAULT, "app", "mcp", "server.py") if _VAULT else ""


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def _send_json(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/api/line-one/intake":
            self._send_json(404, {"error": "no route"})
            return

        # Read the body the browser posted.
        length = int(self.headers.get("Content-Length", 0) or 0)
        raw = self.rfile.read(length).decode("utf-8", "replace") if length else ""
        try:
            data = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            self._send_json(400, {"error": "invalid json"})
            return

        # Minimal wall-side rope: the door's client gate runs first, but a direct
        # POST still gets carded here. Empty / oversize messages never reach the vault.
        message = (data.get("message") or "").strip()
        if not message:
            self._send_json(400, {"error": "empty message"})
            return
        if len(message) > 4000:
            self._send_json(413, {"error": "message too long"})
            return

        # Not configured? Say so plainly -- never leak a path, never 500.
        if not _VAULT_SERVER or not os.path.isfile(_VAULT_SERVER):
            self._send_json(503, {"error": "intake not configured"})
            return

        # Forward to the vault's declared tool. Same path the jeff proxy uses.
        args = {"message": message, "sender": data.get("sender"), "channel": data.get("channel", "web")}
        try:
            proc = subprocess.run(
                [_VAULT_PY, _VAULT_SERVER, "--call", "line_one_intake", "--json", json.dumps(args)],
                capture_output=True, text=True, timeout=30, cwd=os.path.dirname(_VAULT_SERVER),
            )
        except Exception as e:
            self._send_json(500, {"error": "vault unreachable: %s" % e})
            return

        out = (proc.stdout or "").strip()
        try:
            receipt = json.loads(out) if out else {"error": (proc.stderr or "no output").strip()}
        except json.JSONDecodeError:
            receipt = {"error": "bad vault response", "raw": out[:200]}
        self._send_json(200 if receipt.get("landed") else 502, receipt)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    server = HTTPServer(("", port), NoCacheHandler)
    print(f"maestro-js dev server · http://localhost:{port}/ · no-store cache headers")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
