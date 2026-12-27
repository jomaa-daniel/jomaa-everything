#!/usr/bin/env python3
"""Install the Tailscale package, configure forwarding and join the configured node."""
from __future__ import annotations

import getpass
import json
import os
import shutil
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

from tailnet_host import (
    CONFIG, DISPATCHER, ETHTOOL, GRO_ARGS, HOSTNAME, KEYRING, LAN, SOURCES,
    SYSCTL, SYSCTL_TEXT, TAG, dispatcher_script, join_args, joined, node_args, query, set_args,
)
from tailnet_service import TailnetError, api


class SetupError(Exception):
    pass


def run(*args: str) -> None:
    subprocess.run(args, check=True, text=True, timeout=CONFIG["commandTimeoutSeconds"])


def write_root(path: Path, text: str, mode: str = "644") -> None:
    subprocess.run(["sudo", "tee", str(path)], check=True, text=True, input=text,
                   stdout=subprocess.DEVNULL, timeout=CONFIG["queryTimeoutSeconds"])
    run("sudo", "chmod", mode, str(path))


def default_device(route: str) -> str:
    words = route.split()
    return words[words.index("dev") + 1]


def os_release(text: str) -> dict[str, str]:
    pairs = (line.split("=", 1) for line in text.splitlines() if "=" in line)
    return {key: value.strip('"') for key, value in pairs}


def apt_source(codename: str) -> str:
    return f"deb [signed-by={KEYRING}] {CONFIG['apt']['repository']} {codename} main\n"


def install(codename: str) -> None:
    run("sudo", "curl", "-fsSLo", str(KEYRING), f"{CONFIG['apt']['repository']}/{codename}.noarmor.gpg")
    write_root(SOURCES, apt_source(codename))
    run("sudo", "apt-get", "update")
    run("sudo", "apt-get", "install", "-y", "tailscale")


def ensure_package() -> None:
    release = os_release(Path("/etc/os-release").read_text())
    if release.get("ID") != "ubuntu" or not release.get("VERSION_CODENAME"):
        raise SetupError("this script installs Tailscale's Ubuntu packages; jerry runs Ubuntu")
    if shutil.which("tailscale") is None:
        install(release["VERSION_CODENAME"])


def configure_forwarding() -> None:
    write_root(SYSCTL, SYSCTL_TEXT)
    run("sudo", "sysctl", "-p", str(SYSCTL))
    write_root(DISPATCHER, dispatcher_script(), mode="755")
    route = query("ip", "-o", "route", "get", CONFIG["routeProbeAddress"])
    run("sudo", ETHTOOL, "-K", default_device(route), *GRO_ARGS)


@contextmanager
def enrollment_file(key: str):
    fd, name = tempfile.mkstemp(prefix="tailscale-authkey-")
    path = Path(name)
    try:
        with os.fdopen(fd, "w") as file:
            file.write(key)
        yield path
    finally:
        path.unlink(missing_ok=True)


def join() -> None:
    with enrollment_file(api().create_auth_key()) as key:
        run(*join_args(key))


def configure_node(operator: str) -> None:
    run("sudo", "systemctl", "enable", "--now", "tailscaled")
    status = json.loads(query("tailscale", "status", "--json", check=False) or "{}")
    if not joined(status):
        join()
    run(*set_args(operator))
    run("tailscale", "status")


def main() -> int:
    try:
        ensure_package()
        configure_forwarding()
        configure_node(getpass.getuser())
        return 0
    except (SetupError, TailnetError, OSError, ValueError, subprocess.SubprocessError) as e:
        print(f"setup failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
