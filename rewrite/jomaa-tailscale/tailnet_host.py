"""The node declaration and root-owned files used by setup and deployment."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent
CONFIG = json.loads((HERE / "config.json").read_text())
LAN = CONFIG["lan"]
TAG = CONFIG["tag"]
HOSTNAME = CONFIG["hostname"]
KEYRING = Path(CONFIG["apt"]["keyring"])
SOURCES = Path(CONFIG["apt"]["sourceList"])
SYSCTL = Path(CONFIG["sysctlFile"])
DISPATCHER = Path(CONFIG["gro"]["dispatcher"])
ETHTOOL = CONFIG["gro"]["ethtool"]
SYSCTL_TEXT = "net.ipv4.ip_forward = 1\nnet.ipv6.conf.all.forwarding = 1\n"
GRO_ARGS = ("rx-udp-gro-forwarding", "on", "rx-gro-list", "off")
EXIT_ROUTES = {"0.0.0.0/0", "::/0"}


def query(*args: str, check: bool = True) -> str:
    return subprocess.run(args, check=check, text=True, capture_output=True,
                          timeout=CONFIG["queryTimeoutSeconds"]).stdout


def dispatcher_script() -> str:
    return f"""#!/bin/sh
# Written by jomaa-tailscale/setup_server.py. Turns on UDP GRO forwarding for
# Tailscale's forwarded traffic whenever a physical interface comes up.
[ "$2" = up ] || exit 0
case "$1" in {"|".join(CONFIG["gro"]["skipInterfaces"])}) exit 0 ;; esac
{ETHTOOL} -K "$1" {" ".join(GRO_ARGS)} 2>/dev/null || true
"""


def node_args() -> list[str]:
    return [f"--hostname={HOSTNAME}", f"--advertise-routes={LAN}", "--advertise-exit-node"]


def join_args(key_file: Path) -> list[str]:
    return ["sudo", "tailscale", "up", "--reset", "--force-reauth", f"--auth-key=file:{key_file}",
            f"--advertise-tags={TAG}", *node_args()]


def set_args(operator: str) -> list[str]:
    return ["sudo", "tailscale", "set", *node_args(), f"--operator={operator}", "--auto-update"]


def joined(status: dict) -> bool:
    return status.get("BackendState") == "Running" and TAG in (status.get("Self") or {}).get("Tags", [])


def node_current(prefs: dict) -> bool:
    return (prefs.get("Hostname") == HOSTNAME
            and set(prefs.get("AdvertiseRoutes") or []) == {LAN, *EXIT_ROUTES})


def host_problems(read: Callable[[Path], str | None], prefs: dict, status: dict, user: str) -> list[str]:
    problems = []
    if read(SYSCTL) != SYSCTL_TEXT:
        problems.append(f"{SYSCTL} is missing or outdated")
    if read(DISPATCHER) != dispatcher_script():
        problems.append(f"{DISPATCHER} is missing or outdated")
    if not joined(status):
        problems.append(f"jerry is not joined with {TAG}")
    if prefs.get("OperatorUser") != user:
        problems.append(f"{user} is not the tailscaled operator")
    if not (prefs.get("AutoUpdate") or {}).get("Apply"):
        problems.append("Tailscale auto-updates are off")
    return problems
