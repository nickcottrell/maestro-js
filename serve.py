#!/usr/bin/env python3
"""Dev server for spectra-demo with no-cache headers on every response.

Run: python3 serve.py [port]   (default 8765)

Plain python3 -m http.server sends ETag + caches aggressively, so JS/CSS
edits don't surface without a hard refresh. This wrapper sends
Cache-Control: no-store on every response so the browser always pulls fresh.
"""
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
    server = HTTPServer(("", port), NoCacheHandler)
    print(f"spectra-demo dev server · http://localhost:{port}/ · no-store cache headers")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
