#!/usr/bin/env python3
"""Call the home hub HTTPS API without printing the password or login token."""

import argparse
import getpass
import ipaddress
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

DEFAULT_URL = "https://hub.jomaa.org"
NORMAL_TIMEOUT = 30
PAIRING_TIMEOUT = 360
HEALTH = "/healthz"
LOGIN = "/api/login"
LOGOUT = "/api/logout"
PAIRING = frozenset(("/api/matter/commission", "/api/matter/register"))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Don't send the password or bearer token to a redirect target.
        return None


def password_from_file(path: Path) -> str:
    content = path.read_text().strip()
    for line in content.splitlines():
        key, sep, value = line.partition("=")
        if sep and key.strip() == "HUB_PASSWORD":
            return value.strip().strip("'\"")
    if "\n" not in content and "=" not in content:
        return content
    raise ValueError("password file must contain HUB_PASSWORD=... or a single password")


def base_url(value: str) -> str:
    u = urllib.parse.urlsplit(value)
    if not u.hostname or u.username or u.password or u.path not in ("", "/") or u.query or u.fragment:
        raise ValueError("base URL must be an origin without credentials, path, query or fragment")
    loopback = u.hostname == "localhost"
    try:
        loopback = loopback or ipaddress.ip_address(u.hostname).is_loopback
    except ValueError:
        pass
    if u.scheme != "https" and not (u.scheme == "http" and loopback):
        raise ValueError("hub URL must use HTTPS, except for localhost")
    return value.rstrip("/")


@dataclass(frozen=True)
class Endpoint:
    url: str
    timeout: int

    @classmethod
    def authenticated(cls, origin: str, path: str):
        if "#" in path or "\r" in path or "\n" in path:
            raise ValueError("invalid path")
        route, _, _ = path.partition("?")
        if not path.startswith("/api/") or route in (LOGIN, LOGOUT):
            raise ValueError("path must be /healthz or an authenticated /api/ path")
        timeout = PAIRING_TIMEOUT if route in PAIRING else NORMAL_TIMEOUT
        return cls(origin + path, timeout)


def credentials(path: Path | None) -> str:
    password = os.getenv("JOMAA_HUB_PASSWORD") or os.getenv("HUB_PASSWORD")
    if not password and path:
        password = password_from_file(path)
    if password:
        return password
    if not sys.stdin.isatty():
        raise ValueError("set JOMAA_HUB_PASSWORD or provide --password-file")
    return getpass.getpass("Hub password: ")


def request(url: str, method: str, token: str | None = None, body=None, timeout: int = NORMAL_TIMEOUT):
    headers = {"User-Agent": "jomaa-home-hub-agent/1.0", "Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    opener = urllib.request.build_opener(NoRedirect())
    with opener.open(req, timeout=timeout) as response:
        return json.load(response)


def logout(url: str, token: str) -> None:
    """End the session that the login created, reporting a failure on stderr."""
    try:
        request(url + LOGOUT, "POST", token=token)
    except urllib.error.HTTPError as e:
        print(f"Hub logout failed: HTTP {e.code}", file=sys.stderr)
    except (ValueError, OSError, urllib.error.URLError) as e:
        print(f"Hub logout failed: {e}", file=sys.stderr)


@contextmanager
def session(origin: str, password_file: Path | None):
    login = request(origin + LOGIN, "POST", body={"password": credentials(password_file)})
    token = login["token"]
    try:
        yield token
    finally:
        if token:
            logout(origin, token)


def call(args):
    origin = base_url(args.url)
    if args.path == HEALTH:
        body = json.load(sys.stdin) if args.json_stdin else None
        return request(origin + HEALTH, args.method, body=body)
    endpoint = Endpoint.authenticated(origin, args.path)
    body = json.load(sys.stdin) if args.json_stdin else None
    with session(origin, args.password_file) as token:
        return request(endpoint.url, args.method, token=token, body=body, timeout=endpoint.timeout)


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("method", choices=("GET", "POST", "PATCH", "DELETE"))
    p.add_argument("path", help="/healthz or an /api/ path")
    p.add_argument("--url", default=os.getenv("JOMAA_HUB_URL", DEFAULT_URL), help="HTTPS hub origin")
    p.add_argument("--password-file", type=Path, help="private file containing HUB_PASSWORD or a password")
    p.add_argument("--json-stdin", action="store_true", help="read JSON request body from stdin")
    return p


def main() -> int:
    args = parser().parse_args()
    try:
        print(json.dumps(call(args), indent=2))
        return 0
    except urllib.error.HTTPError as error:
        print(f"HTTP {error.code}", file=sys.stderr)
    except (ValueError, KeyError, OSError, urllib.error.URLError) as error:
        print(f"Hub request failed: {error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
