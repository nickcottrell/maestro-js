#!/usr/bin/env python3
"""Dev server for maestro-js with no-cache headers on every response.

Run: python3 serve.py [port]   (default 8765)

Plain python3 -m http.server sends ETag + caches aggressively, so JS/CSS
edits don't surface without a hard refresh. This wrapper sends
Cache-Control: no-store on every response so the browser always pulls fresh.

This is a plain static file server. Line One is a self-contained showcase --
all inference runs in the browser; there is no local broker or backend.
"""
import os
import sys
from http.server import HTTPServer, SimpleHTTPRequestHandler


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    # Bind loopback-only by default; this is a local dev server. Override with
    # CUEVAULT_HOST only if you deliberately want a wider bind.
    host = os.environ.get("CUEVAULT_HOST", "127.0.0.1")
    server = HTTPServer((host, port), NoCacheHandler)
    print(f"maestro-js dev server · http://localhost:{port}/ · bind {host} · no-store cache headers")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
