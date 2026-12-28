"""Validate repository declarations before they can become deployable modules."""
from __future__ import annotations

import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

import settings

DECLARATION = "deploy.json"
VERIFY_JOB = "verify"
HOSTNAME = re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
NAME = re.compile(r"[a-z0-9][a-z0-9.-]*")
PLACEHOLDER = re.compile(r"\{(release|python|home)\}")


def relative_path(value: object) -> str:
    if (not isinstance(value, str) or not value or Path(value).is_absolute()
            or any(part in ("", ".", "..") or part.startswith(".") for part in value.split("/"))):
        raise ValueError(f"expected a repository-relative path: {value!r}")
    return value


def hostname(value: object) -> str:
    if not isinstance(value, str) or not HOSTNAME.fullmatch(value):
        raise ValueError(f"invalid hostname: {value!r}")
    return value


def local_url(value: object, schemes: tuple[str, ...]) -> str:
    if not isinstance(value, str):
        raise ValueError("origins must be strings")
    parsed = urlsplit(value)
    if (parsed.scheme not in schemes or parsed.hostname not in ("localhost", "127.0.0.1")
            or parsed.username or parsed.password or parsed.fragment or not parsed.port
            or parsed.path or parsed.query):
        raise ValueError(f"expected a loopback origin with a port: {value!r}")
    return value


def command(value: object) -> list[str]:
    if not isinstance(value, list) or not value or any(not isinstance(x, str) or not x or "\n" in x for x in value):
        raise ValueError("commands must be nonempty arrays of arguments")
    for argument in value:
        if re.search(r"\{(?!release\}|python\}|home\})", argument):
            raise ValueError(f"unknown command placeholder: {argument}")
    return value


def commands(value: object, what: str) -> list[list[str]]:
    if not isinstance(value, list):
        raise ValueError(f"{what} must be an array of commands")
    return [command(item) for item in value]


def expand(arguments: list[str], release: Path) -> list[str]:
    values = {"release": str(release), "python": sys.executable, "home": str(Path.home())}
    return [PLACEHOLDER.sub(lambda m: values[m[1]], arg) for arg in arguments]


def routes(value: object) -> list[dict]:
    """Validate route declarations: a hostname, an optional anchored path and probe paths."""
    if not isinstance(value, list):
        raise ValueError("routes must be an array")
    seen = set()
    for route in value:
        if not isinstance(route, dict) or "hostname" not in route or set(route) - {"hostname", "path", "probes"}:
            raise ValueError("routes declare a hostname and optionally a path and probes")
        host = hostname(route["hostname"])
        pattern = route.get("path")
        if pattern is not None:
            if not isinstance(pattern, str) or not pattern.startswith("^") or not pattern.endswith("$"):
                raise ValueError("route paths must be anchored regular expressions")
            re.compile(pattern)
        if (host, pattern) in seen:
            raise ValueError(f"duplicate route: {host} {pattern}")
        seen.add((host, pattern))
        probes = route.get("probes", ["/"] if pattern is None else [])
        if not isinstance(probes, list) or not probes or any(
                not isinstance(p, str) or not p.startswith("/") or "?" in p or "#" in p
                or (pattern is not None and re.search(pattern, p) is None) for p in probes):
            raise ValueError(f"route needs matching probe paths: {host}")
        if host == settings.CONFIG["webhook"]["hostname"] and settings.WEBHOOK_PATH in probes:
            raise ValueError(f"{settings.WEBHOOK_PATH} is reserved for the deployment receiver")
    return value


def declared_routes(declaration: dict, origin: str) -> list[dict]:
    return [{"hostname": r["hostname"], **({"path": r["path"]} if "path" in r else {}),
             "probes": r.get("probes"), "origin": origin} for r in declaration["routes"]]
