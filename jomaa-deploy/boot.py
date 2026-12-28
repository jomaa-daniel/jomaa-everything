#!/usr/bin/env python3
"""Start a native service from the current repository release."""

import os
import sys
from pathlib import Path

import settings
from enum import StrEnum

ROOT = Path(__file__).resolve().parent.parent / "jomaa-home-hub"
DATA = Path(__file__).resolve().parent.parent / settings.CONFIG["tunnel"]["directory"]


class Program(StrEnum):
    HUB = "hub"
    TUNNEL = "tunnel"


def hub() -> list[str]:
    os.environ.update(settings.load_env(ROOT / ".env"))
    os.environ.setdefault("NOBLE_BINDINGS", "dbus")
    return ["node", str(ROOT / "dist/main.js"), "--split-hosts", "--node", settings.current_node()["id"],
            "--config", str(ROOT / "config.json"), "--matter-storage", str(DATA / "matter-data"),
            "--bluetooth-adapter", os.environ.get("MATTER_BLUETOOTH_ADAPTER", "0")]


def tunnel() -> list[str]:
    return [str(DATA / "cloudflared"), "--config", str(DATA / "tunnel.yml"), "tunnel", "--no-autoupdate", "run"]


def main() -> None:
    try:
        _, arg = sys.argv
        program = Program(arg)
    except ValueError:
        raise SystemExit("Usage: boot.py {hub|tunnel}") from None
    if program is Program.TUNNEL:
        settings.current_node()
        command = tunnel()
    else:
        command = hub()
    os.chdir(ROOT)
    os.execvpe(command[0], command, os.environ)


if __name__ == "__main__":
    main()
