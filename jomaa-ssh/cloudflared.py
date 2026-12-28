"""Resolve the tunnel client or install its verified Linux release."""
from __future__ import annotations

import hashlib
import json
import platform
import shutil
import subprocess
import tempfile
import urllib.request
from pathlib import Path

from ssh_settings import CONFIG, PLATFORM, SetupError

TUNNEL = PLATFORM["tunnel"]
CLIENT = CONFIG["client"]
CLOUDFLARED_VERSION = TUNNEL["cloudflaredVersion"]
LINUX_ARCH = {"x86_64": "amd64", "aarch64": "arm64", "arm64": "arm64", "armv7l": "arm"}


def linux_release(machine: str) -> tuple[str, str, str]:
    if machine not in LINUX_ARCH:
        raise SetupError(f"no cloudflared download for {machine}; install it yourself")
    name = f"cloudflared-linux-{LINUX_ARCH[machine]}"
    api = PLATFORM["github"]["api"]
    repository = TUNNEL["cloudflaredRepository"]
    url = f"{api}/repos/{repository}/releases/tags/{CLOUDFLARED_VERSION}"
    request = urllib.request.Request(url, headers={"User-Agent": "jomaa-ssh-setup"})
    with urllib.request.urlopen(request, timeout=CLIENT["releaseTimeoutSeconds"]) as response:
        asset = next((a for a in json.load(response)["assets"] if a["name"] == name), None)
    if asset is None or not str(asset.get("digest", "")).startswith("sha256:"):
        raise SetupError(f"cloudflared {CLOUDFLARED_VERSION} has no verified {name} download")
    return name, asset["browser_download_url"], asset["digest"].removeprefix("sha256:")


def download_linux_cloudflared(dest: Path) -> None:
    name, url, expected = linux_release(platform.machine())
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as directory:
        tmp = Path(directory) / name
        with urllib.request.urlopen(url, timeout=TUNNEL["downloadTimeoutSeconds"]) as source, tmp.open("xb") as out:
            shutil.copyfileobj(source, out)
        with tmp.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != expected:
                raise SetupError(f"checksum mismatch for {name}")
        tmp.chmod(0o755)
        tmp.replace(dest)


def homebrew_install() -> str:
    brew = shutil.which("brew")
    if not brew:
        raise SetupError("cloudflared is not installed; install Homebrew, or cloudflared from "
                         + CLIENT["instructions"])
    subprocess.run([brew, "install", "cloudflared"], check=True)
    prefix = subprocess.run([brew, "--prefix"], check=True, text=True, capture_output=True).stdout.strip()
    return str(Path(prefix) / "bin/cloudflared")


def find_cloudflared() -> str:
    found = shutil.which("cloudflared")
    if found:
        return found
    if platform.system() != "Linux":
        return homebrew_install()
    destination = Path(CLIENT["binary"]).expanduser()
    if not destination.is_file():
        download_linux_cloudflared(destination)
    return str(destination)
