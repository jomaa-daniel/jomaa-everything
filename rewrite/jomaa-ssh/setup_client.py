#!/usr/bin/env python3
"""Set up SSH through the Cloudflare tunnel and pin the repository's public host key."""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

from cloudflared import find_cloudflared
from ssh_settings import CONFIG, HERE, HOSTNAME, SetupError

BEGIN = "# BEGIN jomaa-ssh"
END = "# END jomaa-ssh"


def host_block(alias: str, hostname: str, user: str, cloudflared: str) -> str:
    return (f"{BEGIN}\nHost {alias}\n  HostName {hostname}\n  User {user}\n"
            f"  ProxyCommand {cloudflared} access ssh --hostname %h\n{END}\n")


def with_block(config: str, block: str) -> str:
    """config with its jomaa-ssh entry replaced by block, or block added at the top."""
    start, end = config.find(BEGIN), config.find(END)
    if start != -1 and end != -1:
        return config[:start] + block + config[end + len(END):].removeprefix("\n")
    # At the top, so a later `Host *` can't override it.
    return block + ("\n" + config if config else "")


def missing_lines(existing: str, wanted: str) -> list[str]:
    have = set(existing.splitlines())
    return [line for line in wanted.splitlines() if line.strip() and line not in have]


class ClientProfile:
    def __init__(self, directory: Path):
        self.directory = directory
        self.known = directory / "known_hosts"
        self.config = directory / "config"

    def pin(self, trusted: str) -> None:
        existing = self.known.read_text() if self.known.exists() else ""
        additions = missing_lines(existing, trusted)
        if additions:
            with self.known.open("a") as file:
                if existing and not existing.endswith("\n"):
                    file.write("\n")
                file.write("\n".join(additions) + "\n")

    def configure(self, block: str, trusted: str) -> None:
        self.directory.mkdir(mode=0o700, exist_ok=True)
        self.pin(trusted)
        current = self.config.read_text() if self.config.exists() else ""
        self.config.write_text(with_block(current, block))
        self.config.chmod(0o600)


def main(argv: list[str] | None = None) -> int:
    client = CONFIG["client"]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--alias", default=client["alias"])
    parser.add_argument("--hostname", default=HOSTNAME)
    parser.add_argument("--user", default=client["user"])
    args = parser.parse_args(argv)
    try:
        block = host_block(args.alias, args.hostname, args.user, find_cloudflared())
        profile = ClientProfile(Path.home() / ".ssh")
        profile.configure(block, (HERE / "known_hosts").read_text())
        print(f"Ready: ssh {args.alias}")
        return 0
    except (SetupError, OSError, subprocess.SubprocessError, ValueError, KeyError) as e:
        print(f"setup failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
