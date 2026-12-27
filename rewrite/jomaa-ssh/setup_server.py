#!/usr/bin/env python3
"""Prepare a separate keys-only SSH daemon for the local tunnel."""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

from ssh_settings import CONFIG, DEPLOY, HOSTNAME, PLATFORM, SetupError, listen_address

SERVER = CONFIG["server"]
SERVICE = DEPLOY["origin"]
LISTEN, PORT = listen_address(SERVICE)
UNIT = SERVER["unit"]
SSHD = Path(SERVER["binary"])


def run(*args: str, capture: bool = False) -> str:
    r = subprocess.run(args, check=True, text=True, timeout=SERVER["commandTimeoutSeconds"],
                       stdout=subprocess.PIPE if capture else None,
                       stderr=subprocess.STDOUT if capture else None)
    return r.stdout.strip() if capture else ""


def sshd_config(state: Path, user: str) -> str:
    return f"""# Written by jomaa-ssh/setup_server.py. Reached only through the Cloudflare tunnel.
ListenAddress {LISTEN}
Port {PORT}
HostKey {state}/ssh_host_ed25519_key
PidFile {state}/sshd.pid
AuthorizedKeysFile .ssh/authorized_keys
AllowUsers {user}
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
UsePAM no
StrictModes yes
LoginGraceTime {SERVER["loginGraceSeconds"]}
MaxAuthTries {SERVER["maxAuthTries"]}
X11Forwarding no
# scp and sftp clients.
Subsystem sftp internal-sftp
"""


def unit(config: Path) -> str:
    return f"""[Unit]
Description=Jomaa SSH for the Cloudflare tunnel (keys only)
After=network-online.target
[Service]
ExecStartPre={SSHD} -t -f {config}
ExecStart={SSHD} -D -e -f {config}
Restart=always
RestartSec={SERVER["restartSeconds"]}
[Install]
WantedBy=default.target
"""


def require_keys(home: Path) -> None:
    if not SSHD.is_file():
        raise SetupError(f"{SSHD} not found; install openssh-server")
    keys = home / ".ssh/authorized_keys"
    if not keys.is_file() or not keys.read_text().strip():
        raise SetupError(f"{keys} is empty; passwords are off, so add a public key first")


def prepare_daemon(state: Path, user: str) -> Path:
    state.mkdir(parents=True, exist_ok=True)
    state.chmod(0o700)
    key = state / "ssh_host_ed25519_key"
    if not key.exists():
        run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "jomaa-ssh", "-f", str(key))
    config = state / "sshd_config"
    config.write_text(sshd_config(state, user))
    run(str(SSHD), "-t", "-f", str(config))
    return config


def activate(config: Path) -> None:
    unit_dir = Path(PLATFORM["unitDirectory"]).expanduser()
    unit_dir.mkdir(parents=True, exist_ok=True)
    (unit_dir / UNIT).write_text(unit(config))
    run("systemctl", "--user", "daemon-reload")
    run("systemctl", "--user", "enable", UNIT)
    run("systemctl", "--user", "restart", UNIT)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hostname", default=HOSTNAME)
    args = parser.parse_args(argv)
    try:
        home = Path.home()
        require_keys(home)
        state = Path(SERVER["state"]).expanduser()
        config = prepare_daemon(state, os.environ.get("USER") or home.name)
        activate(config)
        host_key = (state / "ssh_host_ed25519_key.pub").read_text().split()
        print(f"Keys-only SSH is listening on {LISTEN}:{PORT}. jomaa-deploy manages its public route.")
        print("Host key for jomaa-ssh/known_hosts")
        print(f"{args.hostname} {host_key[0]} {host_key[1]}")
        return 0
    except (SetupError, OSError, subprocess.SubprocessError) as e:
        print(f"setup failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
