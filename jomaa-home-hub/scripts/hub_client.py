"""Local operator configuration and shared hub HTTP transport."""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from enum import Enum
from pathlib import Path

HUB_DIR = Path(__file__).resolve().parent.parent
DEPLOY = json.loads((HUB_DIR / "deploy.json").read_text())
DOMAIN = json.loads((HUB_DIR / "config/domain.json").read_text())
CLIENT = json.loads((HUB_DIR / "config/client.json").read_text())


class Driver(str, Enum):
    MATTER = "matter"
    GOVEE = "govee"

    def devices(self, layout):
        return (device for device in layout.get("devices", ()) if Driver(device["driver"]) is self)

    def address(self, device):
        if self is Driver.MATTER:
            return device["nodeId"], device.get("endpoint") or DOMAIN["matter"]["endpoint"]
        return device["device"].casefold()


class HubError(Exception):
    pass


def load_env(path: Path) -> dict[str, str]:
    values = {}
    if path.exists():
        for raw in path.read_text().splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            values[key.strip()] = value.strip().strip("'\"")
    for name in ("HUB_PASSWORD", "GOVEE_API_KEY", "HUB_URL"):
        if os.environ.get(name):
            values[name] = os.environ[name]
    return values


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Hub:
    def __init__(self, url: str, password: str):
        self.url = url.rstrip("/")
        self.password = password
        self.token: str | None = None
        self.opener = urllib.request.build_opener(NoRedirect)

    def request(self, method, path, body=None, timeout=CLIENT["requestSeconds"]):
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        payload = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.url + path, payload, headers, method=method)
        try:
            with self.opener.open(request, timeout=timeout) as response:
                return response.status, json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            with error:
                if 300 <= error.code < 400:
                    raise HubError("hub unexpectedly redirected the request") from None
                try:
                    return error.code, json.loads(error.read() or b"{}")
                except json.JSONDecodeError:
                    return error.code, {}
        except (urllib.error.URLError, OSError) as error:
            raise HubError(f"can't reach the hub at {self.url}: {error}") from error

    def login(self):
        status, reply = self.request("POST", "/api/login", {"password": self.password})
        if status != 200:
            raise HubError(f"login failed: {reply.get('error', status)}")
        self.token = reply["token"]

    def call(self, method, path, body=None, timeout=CLIENT["requestSeconds"]):
        if self.token is None:
            self.login()
        status, reply = self.request(method, path, body, timeout)
        if status >= 400:
            detail = reply.get("error") or reply.get("failed") or status
            raise HubError(f"{method} {path}: {detail}")
        return reply

    def _probe(self):
        try:
            status, health = self.request("GET", DEPLOY["health"]["path"], timeout=CLIENT["probeSeconds"])
            if status == 200:
                return health
        except HubError:
            pass
        return None

    def healthy(self):
        return self._probe() is not None

    def matter_ready(self):
        return bool((self._probe() or {}).get("matterConnected"))


def hub_from_env(env: dict[str, str], url=None) -> Hub:
    return Hub(url or env.get("HUB_URL", DEPLOY["origin"]), env.get("HUB_PASSWORD", ""))
