"""Exercise the deployed listener with both site names on one local socket."""
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
import unittest

HUB = Path(__file__).resolve().parents[1]


class SplitHosts(unittest.TestCase):
    def test_ui_and_api_follow_host(self):
        with tempfile.TemporaryDirectory() as folder:
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            config = Path(folder) / "config.json"
            config.write_text(json.dumps({"listen": f"127.0.0.1:{port}", "devices": [], "rooms": []}))
            password = secrets.token_hex(16)
            env = dict(os.environ, HUB_PASSWORD=password, HEALTH_DB_PATH=str(Path(folder) / "health.sqlite"))
            with subprocess.Popen(["node", "dist/main.js", "--split-hosts", "--no-matter", "--config", str(config)],
                                  cwd=HUB, env=env) as proc:
                try:
                    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    self.addCleanup(conn.close)
                    def call(host, path, body=None):
                        headers = {"Host": host, "X-Forwarded-Host": "test.jomaa.org", "Content-Type": "application/json"}
                        conn.request("GET" if body is None else "POST", path, body, headers)
                        res = conn.getresponse()
                        return res, res.read()

                    deadline = time.monotonic() + 10
                    while True:
                        try:
                            conn.connect()
                            break
                        except ConnectionRefusedError:
                            if time.monotonic() >= deadline or proc.poll() is not None:
                                raise
                            time.sleep(0.05)
                    assets = {}
                    for host, version in [("jomaa.org", "production"), ("test.jomaa.org", "preview"),
                                          ("TEST.JOMAA.ORG:443", "preview"), ("hub.jomaa.org", "production"),
                                          ("test.jomaa.org.invalid", "production")]:
                        res, data = call(host, "/manage/app.js")
                        self.assertEqual(res.status, 200)
                        self.assertEqual(res.headers["X-Hub-Version"], version)
                        self.assertEqual(assets.setdefault(version, data), data)
                        res, _ = call(host, "/api/manage")
                        self.assertEqual(res.status, 401)
                        self.assertEqual(res.headers["X-Hub-Version"], version)
                    self.assertNotEqual(assets["production"], assets["preview"])
                    for host in ("jomaa.org", "test.jomaa.org"):
                        self.assertEqual(call(host, "/")[0].headers["Location"], "/home")
                        res, _ = call(host, "/api/login", json.dumps({"password": password}))
                        self.assertEqual(res.status, 200)
                        self.assertNotIn("domain=", res.headers["Set-Cookie"].lower())
                finally:
                    proc.terminate()
                    proc.wait(timeout=10)
