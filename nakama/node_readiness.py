"""Internal-only C274 readiness; no credentials or exception details in responses."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import urllib.request


def ready(verifier=False):
    import psycopg
    with psycopg.connect(host=os.environ["PGHOST"], port=int(os.environ["PGPORT"]),
                         user=os.environ["PGUSER"], password=os.environ["PGPASSWORD"],
                         dbname=os.environ["PGDATABASE"], connect_timeout=2,
                         keepalives=1, keepalives_idle=2, keepalives_interval=1,
                         keepalives_count=2, tcp_user_timeout=2000) as conn:
        conn.execute("SET LOCAL statement_timeout = 1000")
        conn.execute("SELECT 1").fetchone()
    urls = ["http://nakama:7350/healthcheck", "http://account-identity:8080/healthz"]
    if verifier:
        urls.append("http://monetization-verifier:8080/health")
    for url in urls:
        with urllib.request.urlopen(url, timeout=2) as response:
            if response.status != 200:
                return False
    return True


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path not in ["/healthcheck", "/internal-ready", "/callback-health/verifier"]:
            self.send_error(404)
            return
        try:
            healthy = ready(verifier=self.path == "/callback-health/verifier")
            if self.path != "/internal-ready" and Path("/state/maintenance").exists():
                healthy = False
        except Exception:
            healthy = False
        self.send_response(200 if healthy else 503)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.end_headers()
        self.wfile.write(b"ready\n" if healthy else b"unavailable\n")

    def log_message(self, *_args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
