"""Tailscale API access for policy updates and single-use host enrollment."""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path

from tailnet_host import CONFIG, HERE, HOSTNAME, TAG

ENV = HERE / ".env"


class TailnetError(Exception):
    pass


def load_env(path: Path) -> dict[str, str]:
    values = {}
    if path.exists():
        for raw in path.read_text().splitlines():
            line = raw.strip()
            if line and not line.startswith("#") and "=" in line:
                key, _, value = line.partition("=")
                values[key.strip()] = value.strip().strip("'\"")
    return values


class Tailscale:
    def __init__(self, token: str):
        if not token.startswith("tskey-api-"):
            raise TailnetError("TAILSCALE_API_KEY in jomaa-tailscale/.env must be a tskey-api- access token")
        self.token = token

    def request(self, method: str, path: str, body: dict | None = None) -> dict:
        request = urllib.request.Request(
            CONFIG["api"] + path, method=method, data=None if body is None else json.dumps(body).encode(),
            headers={"Authorization": f"Bearer {self.token}", "Accept": "application/json",
                     "Content-Type": "application/json", "User-Agent": CONFIG["userAgent"]})
        try:
            with urllib.request.urlopen(request, timeout=CONFIG["apiTimeoutSeconds"]) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            raise TailnetError(f"Tailscale API {method} {path}: {error.code} {error.read().decode()[:300]}") from error

    def policy(self) -> dict:
        return self.request("GET", "/acl")

    def set_policy(self, policy: dict) -> None:
        self.request("POST", "/acl", policy)

    def create_auth_key(self) -> str:
        create = {"reusable": False, "ephemeral": False, "preauthorized": True, "tags": [TAG]}
        result = self.request("POST", "/keys", {"capabilities": {"devices": {"create": create}},
                                                "expirySeconds": CONFIG["authKeyExpirySeconds"],
                                                "description": HOSTNAME})
        return result["key"]


def api(env: dict[str, str] | None = None) -> Tailscale:
    return Tailscale((load_env(ENV) if env is None else env).get("TAILSCALE_API_KEY", ""))
