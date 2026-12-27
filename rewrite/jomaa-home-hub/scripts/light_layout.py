"""Exclusive layout access, validation and atomic publication shared by all light writers."""
from __future__ import annotations

import copy
import fcntl
import json
import os
import re
import subprocess
import tempfile
import unicodedata
from contextlib import contextmanager
from pathlib import Path

from hub_client import Driver, HubError

VALID_ID = re.compile(r"[a-z0-9][a-z0-9-]*\Z")
MAX_INTEGER = 2**53 - 1
VALIDATE_JS = """
import { readFileSync } from 'node:fs';
import { parseConfig } from './dist/config.js';
try { parseConfig(readFileSync(0, 'utf8')); }
catch (err) { console.error(err.message); process.exit(1); }
"""


def unique_id(name: str, layout: dict, reserved: tuple[str, ...] = ()) -> str:
    """Generate a target ID from a display name that does not collide with targets."""
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9]+", "-", ascii_name).strip("-") or "light"
    used = {t["id"] for t in layout.get("devices", []) + layout.get("rooms", [])} | set(reserved)
    candidate = base
    suffix = 2
    while candidate in used:
        candidate = f"{base}-{suffix}"
        suffix += 1
    return candidate


def validate_layout(root: Path, layout: dict) -> None:
    """Validate with the same parser the hub uses at startup."""
    if not (root / "dist/config.js").is_file():
        raise HubError("hub build is missing: run npm run build in the hub directory")
    result = subprocess.run(
        ["node", "--input-type=module", "-e", VALIDATE_JS], cwd=root,
        input=json.dumps(layout), capture_output=True, text=True,
    )
    if result.returncode:
        raise HubError(result.stderr.strip() or "config validation failed")


@contextmanager
def locked_layout(path: Path):
    """Lock the config directory and read the current file through any symlink."""
    path = path.resolve(strict=True)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise HubError("another onboarding command is using this config directory") from None
    try:
        raw = path.read_bytes()
        layout = json.loads(raw)
        yield path, raw, layout
    finally:
        os.close(fd)


def save_layout(path: Path, previous: bytes | None, layout: dict) -> None:
    """Replace a JSON file atomically with a private file if it is still current."""
    fd, name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    tmp = Path(name)
    try:
        with os.fdopen(fd, "w") as stream:
            stream.write(json.dumps(layout, indent=2) + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        current = path.read_bytes() if path.exists() else None
        if current != previous:
            raise HubError("config.json changed during onboarding; run the command again")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def register(layout: dict, device: dict, room_id: str | None, room_name: str | None) -> dict:
    """Add a light and its room membership without replacing existing targets."""
    result = copy.deepcopy(layout)
    devices = result.setdefault("devices", [])
    rooms = result.setdefault("rooms", [])
    if any(t["id"] == device["id"] for t in devices + rooms):
        raise HubError(f"target {device['id']} already exists; choose a different --id")
    driver = Driver(device["driver"])
    address = driver.address(device)
    for other in devices:
        if other["driver"] == driver.value and driver.address(other) == address:
            raise HubError(f"this light is already registered as {other['id']}")
    devices.append(device)
    if room_id:
        if room_id == device["id"] or any(d["id"] == room_id for d in layout.get("devices", [])):
            raise HubError(f"room {room_id} conflicts with a device ID")
        room = next((r for r in rooms if r["id"] == room_id), None)
        if room is None:
            if not room_name or not room_name.strip():
                raise HubError(f"new room {room_id} needs --room-name")
            rooms.append({"id": room_id, "name": room_name.strip(), "members": [device["id"]]})
        else:
            if room_name and room_name.strip() != room["name"]:
                raise HubError(f"room {room_id} already has name {room['name']}")
            if device["id"] not in room["members"]:
                room["members"].append(device["id"])
    return result


class LayoutEdit:
    def __init__(self, root, path, previous, layout):
        self.root = root
        self.path = path
        self.previous = previous
        self.layout = layout

    def publish(self, draft):
        validate_layout(self.root, draft)
        save_layout(self.path, self.previous, draft)
        return draft


@contextmanager
def editing(root, config):
    with locked_layout(config) as (path, previous, layout):
        yield LayoutEdit(root, path, previous, layout)
