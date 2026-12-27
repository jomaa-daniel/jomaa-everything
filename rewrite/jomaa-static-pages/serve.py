#!/usr/bin/env python3
"""Serve each deployed static site at its own hostname, on loopback only.

The deployment writes a site map from hostname to directory and this server
re-reads it when it changes. The Cloudflare tunnel keeps the original Host
header, so one server answers for every site. Site requests for other hosts
and hidden files get 404. Tunnel requests over plain HTTP are redirected to
HTTPS, and HTTPS tunnel responses carry Strict-Transport-Security.
"""
from __future__ import annotations

import argparse
import json
import sys
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from site_request import Sites, Visitor, redirect

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "jomaa-deploy"))
import settings

ROOT = Path(__file__).resolve().parent
PORT = urlsplit(json.loads((ROOT / "deploy.json").read_text())["origin"]).port
CACHE = json.loads((ROOT / "cache.json").read_text())
HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self'; "
    "frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "Cache-Control": f"public, max-age={CACHE['maxAgeSeconds']}",
}

HSTS = f"max-age={int(settings.CONFIG['hstsMaxAgeSeconds'])}"


class Handler(SimpleHTTPRequestHandler):
    server_version = "jomaa-static"
    sys_version = ""

    def __init__(self, *args: object, sites: Sites, **kwargs: object) -> None:
        self.sites = sites
        super().__init__(*args, **kwargs)  # type: ignore[arg-type]

    def visitor(self) -> Visitor | None:
        return Visitor.from_tunnel(self.client_address[0], getattr(self, "headers", None))

    def parse_request(self) -> bool:
        if not super().parse_request():
            return False
        if self.visitor() is not Visitor.HTTP:
            return True
        target = redirect(self.command, self.headers.get("Host") or "", self.path)
        if isinstance(target, HTTPStatus):
            self.send_error(target)
        else:
            self.send_response(HTTPStatus.PERMANENT_REDIRECT)
            self.send_header("Location", target)
            self.send_header("Content-Length", "0")
            self.end_headers()
        return False

    def do_GET(self) -> None:
        if self.path == "/healthz":
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def send_head(self):  # type: ignore[no-untyped-def]
        site = self.sites.directory(self.headers.get("Host") or "", self.path)
        if site is None:
            self.send_error(HTTPStatus.NOT_FOUND)
            return None
        self.directory = str(site)
        return super().send_head()

    def list_directory(self, path):  # type: ignore[no-untyped-def]
        self.send_error(404)
        return None

    def end_headers(self) -> None:
        for name, value in HEADERS.items():
            self.send_header(name, value)
        if self.visitor() is Visitor.HTTPS:
            self.send_header("Strict-Transport-Security", HSTS)
        super().end_headers()


def make_server(site_map: Path, port: int) -> ThreadingHTTPServer:
    return ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, sites=Sites(site_map)))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--sites", type=Path, default=settings.site_map(settings.deploy_dir()),
                        help="site map written by the deployment")
    args = parser.parse_args()
    server = make_server(args.sites, args.port)
    print(f"serving the sites in {args.sites} on 127.0.0.1:{args.port}", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
