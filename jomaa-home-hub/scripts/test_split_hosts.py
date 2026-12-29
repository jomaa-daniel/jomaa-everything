"""Exercise the deployed listener with both site names on one local socket."""
import http.client
from concurrent.futures import ThreadPoolExecutor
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
        self.exercise_hosts(in_memory=False)

    def test_in_memory_hosts_share_health_state(self):
        self.exercise_hosts(in_memory=True)

    def exercise_hosts(self, in_memory):
        with tempfile.TemporaryDirectory() as folder:
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            config = Path(folder) / "config.json"
            config.write_text(json.dumps({"listen": f"127.0.0.1:{port}", "devices": [], "rooms": []}))
            password = secrets.token_hex(16)
            health = ":memory:" if in_memory else str(Path(folder) / "health.sqlite")
            env = dict(os.environ, HUB_PASSWORD=password, HEALTH_DB_PATH=health)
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
                    cookies = {}
                    for host in ("jomaa.org", "test.jomaa.org"):
                        self.assertEqual(call(host, "/")[0].headers["Location"], "/home")
                        res, _ = call(host, "/api/login", json.dumps({"password": password}))
                        self.assertEqual(res.status, 200)
                        self.assertNotIn("domain=", res.headers["Set-Cookie"].lower())
                        cookies[host] = res.headers["Set-Cookie"].split(";")[0]

                    def manage(host, change=None, expected=200, path="/api/manage"):
                        client = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                        try:
                            headers = {"Host": host, "Cookie": cookies[host], "Content-Type": "application/json"}
                            client.request("GET" if change is None else "POST", path,
                                           json.dumps(change) if change else None, headers)
                            reply = client.getresponse()
                            data = json.loads(reply.read())
                            self.assertEqual(reply.status, expected, data)
                            return data
                        finally:
                            client.close()

                    reporter = {"id": "desk-pico", "name": "Desk"}
                    issued = manage("jomaa.org", reporter, 201, "/api/devices/enroll")
                    key = manage("jomaa.org")["devices"][0]["key"]
                    manage("jomaa.org", {"action": "type.create", "name": "Sensor"})
                    type_id = manage("jomaa.org")["types"][0]["id"]
                    manage("jomaa.org", {"action": "device.assign", "key": key, "typeId": type_id})
                    for host in cookies:
                        device, = manage(host)["devices"]
                        self.assertEqual((device["key"], device["typeId"]), (key, type_id))
                    self.check_report_rotation(port, manage, issued["token"])

                    with ThreadPoolExecutor(max_workers=2) as pool:
                        writes = [pool.submit(manage, host, {"action": "group.create", "name": name})
                                  for host, name in zip(cookies, ("Office", "Study"))]
                        for task in writes:
                            self.assertTrue(task.result()["ok"])
                    saved = json.loads(config.read_text())
                    self.assertEqual({room["name"] for room in saved["rooms"]}, {"Office", "Study"})
                    for host in cookies:
                        self.assertEqual({room["name"] for room in manage(host)["groups"]}, {"Office", "Study"})
                        manage(host, {"action": "device.assign", "key": "matter:unknown", "groupIds": []}, 400)
                        manage(host, {"action": "group.create", "name": " "}, 400)
                    self.assertEqual(json.loads(config.read_text()), saved)
                    manage("test.jomaa.org", {"action": "group.delete", "id": saved["rooms"][0]["id"]})
                    self.assertEqual(len(manage("jomaa.org")["groups"]), 1)
                finally:
                    proc.terminate()
                    proc.wait(timeout=10)

    def check_report_rotation(self, port, manage, token):
        path = "/api/devices/desk-pico"
        report = json.dumps({"bootId": "a" * 16, "sequence": 0, "firmware": "test/1",
                             "uptimeSeconds": 0, "freeHeapBytes": 10000, "status": "healthy"})
        for host, other in [("jomaa.org", "test.jomaa.org"), ("test.jomaa.org", "jomaa.org")]:
            with self.subTest(upload=host):
                client = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                try:
                    client.putrequest("POST", path + "/health", skip_host=True)
                    client.putheader("Host", host)
                    client.putheader("CF-Visitor", '{"scheme":"https"}')
                    client.putheader("Authorization", "Bearer " + token)
                    client.putheader("Content-Type", "application/json")
                    client.putheader("Content-Length", str(len(report)))
                    client.endheaders(report[:-1].encode())
                    token = manage(other, {}, 200, path + "/credential")["token"]
                    client.send(report[-1:].encode())
                    reply = client.getresponse()
                    self.assertEqual(reply.status, 401, reply.read())
                    self.assertEqual(manage(other, path=path + "/logs")["logs"], [])
                finally:
                    client.close()
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            headers = {"Host": "jomaa.org", "Authorization": "Bearer " + token,
                       "Content-Type": "application/json", "CF-Visitor": '{"scheme":"https"}'}
            client.request("POST", path + "/health", report, headers)
            reply = client.getresponse()
            self.assertEqual(reply.status, 201, reply.read())
            self.assertEqual(len(manage("test.jomaa.org", path=path + "/logs")["logs"]), 1)
        finally:
            client.close()
