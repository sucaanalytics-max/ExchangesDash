#!/usr/bin/env python3
"""Local dev server for the CDSL model views (not used on Vercel).

One command, from the repo root:

    python3 scripts/serve_cdsl_local.py [port]        # default 8790, then open http://127.0.0.1:8790/

Serves dashboard/ statically and answers /api/cdsl?view=run|lines|evidence|inputs|valuation from the engine's run folder
(env CDSL_RUN_DIR; default the engine worktree's out/cdsl/run_2026-12-04): run.json, model_lines.json,
evidence.json, inputs.json, valuation.json. /api/cdsl-defaults keeps the target price "Save as default" in memory for this
process (GET answers {} until a POST; no checks here: the database function makes them). Every other /api/* answers an empty
200 JSON ({}), so the other views load without a database. Binds 127.0.0.1 only."""

import http.server
import json
import os
import sys
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RUN = str(Path(__file__).resolve().parents[2] / "brokersdashboard-cdsl" / "out" / "cdsl" / "run_2026-12-04")
RUN_DIR = Path(os.environ.get("CDSL_RUN_DIR", DEFAULT_RUN))
SITE_DIR = Path(os.environ.get("CDSL_SITE_DIR", ROOT / "dashboard"))   # e.g. deploy/depository-tracking
SAVED_DEFAULTS = {}   # /api/cdsl-defaults, in memory
VIEW_FILES = {"run": "run.json", "lines": "model_lines.json", "evidence": "evidence.json", "inputs": "inputs.json", "valuation": "valuation.json"}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(SITE_DIR), **kw)

    def _json(self, body: bytes, status=200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if url.path == "/api/cdsl":
            view = (urllib.parse.parse_qs(url.query).get("view") or ["lines"])[0]
            f = VIEW_FILES.get(view)
            if not f:
                return self._json(b'{"error": "Invalid view"}', 400)
            path = RUN_DIR / f
            if not path.is_file():
                return self._json(json.dumps({"error": f"{path} not found (set CDSL_RUN_DIR)"}).encode(), 404)
            return self._json(path.read_bytes())
        if url.path == "/api/cdsl-defaults":
            return self._json(json.dumps(SAVED_DEFAULTS).encode())
        if url.path.startswith("/api/"):
            return self._json(b"{}")
        return super().do_GET()

    def do_POST(self):
        if urllib.parse.urlparse(self.path).path != "/api/cdsl-defaults":
            return self._json(b'{"error": "Not found"}', 404)
        import datetime
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        SAVED_DEFAULTS.clear()
        SAVED_DEFAULTS.update({k: body.get(k) for k in ("weights", "sd_levels", "pe_disc", "period")},
                              saved_at=datetime.datetime.now(datetime.timezone.utc).isoformat())
        return self._json(json.dumps({"ok": True, "saved": SAVED_DEFAULTS}).encode())

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8790
    print(f"CDSL local server on http://127.0.0.1:{port}/  (run folder: {RUN_DIR})", flush=True)
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
