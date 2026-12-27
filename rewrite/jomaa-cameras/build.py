#!/usr/bin/env python3
"""Install the pinned streaming server and browser player from verified releases."""
import argparse
import hashlib
import io
import json
import os
import platform
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "jomaa-deploy"))
import settings

CONFIG = json.loads((HERE / "config.json").read_text())
ARCHITECTURES = {"x86_64": "amd64", "aarch64": "arm64", "arm64": "arm64"}
BINARY_MEMBER = "mediamtx"


def download(url, checksum):
    with urllib.request.urlopen(url, timeout=CONFIG["downloadTimeoutSeconds"]) as response:
        payload = response.read()
    if hashlib.sha256(payload).hexdigest() != checksum:
        raise ValueError("download checksum does not match the pinned release")
    return payload


def publish(destination, payload, mode):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as output:
        temporary = Path(output.name)
        try:
            output.write(payload)
            output.flush()
            os.fchmod(output.fileno(), mode)
            os.fsync(output.fileno())
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
    try:
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def install_player():
    for asset in CONFIG["player"]["assets"]:
        destination = ROOT / asset["file"]
        if destination.is_file() and hashlib.sha256(destination.read_bytes()).hexdigest() == asset["sha256"]:
            continue
        publish(destination, download(asset["url"], asset["sha256"]), 0o644)


def server_release(server):
    target = f"{platform.system().lower()}_{ARCHITECTURES.get(platform.machine())}"
    if target not in server["checksums"]:
        raise ValueError("MediaMTX is not configured for this platform")
    version = server["version"]
    archive = f"mediamtx_{version}_{target}.tar.gz"
    origin = settings.CONFIG["github"]["remote"]
    return f"{origin}/{server['repository']}/releases/download/{version}/{archive}", server["checksums"][target]


def install_server():
    server = CONFIG["mediaMtx"]
    with tarfile.open(fileobj=io.BytesIO(download(*server_release(server))), mode="r:gz") as archive:
        metadata = archive.getmember(BINARY_MEMBER)
        if not metadata.isfile():
            raise ValueError("MediaMTX archive has no executable")
        member = archive.extractfile(metadata)
        if member is None:
            raise ValueError("MediaMTX archive has no executable")
        publish(ROOT / server["binaryFile"], member.read(), 0o755)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", action="store_true")
    parser.add_argument("--player", action="store_true")
    args = parser.parse_args()
    if args.server:
        install_server()
    if args.player:
        install_player()


if __name__ == "__main__":
    main()
