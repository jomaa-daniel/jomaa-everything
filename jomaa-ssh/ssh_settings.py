"""SSH configuration shared by the client and server setup commands."""
from __future__ import annotations

import json
from ipaddress import ip_address
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
CONFIG = json.loads((HERE / "config.json").read_text())
DEPLOY = json.loads((HERE / "deploy.json").read_text())
PLATFORM = json.loads((HERE.parent / "jomaa-deploy/config.json").read_text())
HOSTNAME = next(route["hostname"] for route in DEPLOY["routes"] if "path" not in route)


class SetupError(Exception):
    pass


def listen_address(origin: str) -> tuple[str, int]:
    endpoint = urlsplit(origin)
    if endpoint.scheme != "ssh" or not endpoint.hostname or not endpoint.port:
        raise SetupError("SSH origin must specify a host and port")
    if not ip_address(endpoint.hostname).is_loopback:
        raise SetupError("SSH daemon must listen on loopback")
    return endpoint.hostname, endpoint.port
