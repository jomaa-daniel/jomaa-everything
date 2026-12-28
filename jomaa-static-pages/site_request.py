"""Trusted visitor metadata, redirects and lookup of published content."""
from __future__ import annotations

import ipaddress
import json
import re
import threading
from enum import Enum
from http import HTTPStatus
from pathlib import Path
from urllib.parse import unquote, urlsplit

TUNNEL_CLIENT_HEADER = "Cf-Connecting-Ip"
VISITOR_HEADER = "Cf-Visitor"
REDIRECT_METHODS = ("GET", "HEAD")
HOST_PATTERN = re.compile(r"[A-Za-z0-9.-]+(:[0-9]+)?")


class Visitor(Enum):
    HTTP = "http"
    HTTPS = "https"

    @classmethod
    def from_tunnel(cls, address: str, headers) -> Visitor | None:
        if headers is None or headers.get(TUNNEL_CLIENT_HEADER) is None or not ipaddress.ip_address(address).is_loopback:
            return None
        try:
            return cls(json.loads(headers.get(VISITOR_HEADER) or "").get("scheme"))
        except (ValueError, AttributeError):
            return None


def redirect(method: str, host: str, path: str) -> HTTPStatus | str:
    if method not in REDIRECT_METHODS:
        return HTTPStatus.FORBIDDEN
    if not HOST_PATTERN.fullmatch(host):
        return HTTPStatus.BAD_REQUEST
    target = urlsplit(path)
    absolute = target.path if target.path.startswith("/") else "/" + target.path
    return f"https://{host}{absolute}" + (f"?{target.query}" if target.query else "")


class Sites:
    """The site map file, read again whenever it is replaced or modified."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.lock = threading.Lock()
        self.stamp: tuple[int, int, int] | None = None
        self.sites: dict[str, Path] = {}

    def get(self, host: str) -> Path | None:
        with self.lock:
            try:
                info = self.path.stat()
                stamp = (info.st_ino, info.st_mtime_ns, info.st_size)
            except FileNotFoundError:
                stamp = None
            if stamp != self.stamp:
                self.sites = ({h: Path(d) for h, d in json.loads(self.path.read_text()).items()}
                              if stamp is not None else {})
                self.stamp = stamp
            return self.sites.get(host)

    def directory(self, host: str, url: str) -> Path | None:
        site = self.get(host.split(":")[0].lower())
        path = unquote(urlsplit(url).path)
        if site is None or any(part.startswith(".") for part in path.split("/") if part):
            return None
        if not (site / path.lstrip("/")).resolve().is_relative_to(site.resolve()):
            return None
        return site
