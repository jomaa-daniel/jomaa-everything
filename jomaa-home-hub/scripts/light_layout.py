"""Exclusive layout access, validation and atomic publication shared by all light writers."""
from __future__ import annotations

import copy
import fcntl
import json
from itertools import count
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
    normalized = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    prefix = "-".join(re.findall(r"[a-z0-9]+", normalized.lower())) or "light"
    used = set(reserved)
    for section in ("devices", "rooms"):
        used.update(target["id"] for target in layout.get(section, ()))
    if prefix not in used:
        return prefix
    return next(candidate for number in count(2) if (candidate := f"{prefix}-{number}") not in used)


def validate_layout(root: Path, layout: dict) -> None:
    """The CLI and running service use the same device and room parser."""
    parser = root / "dist" / "config.js"
    if not parser.is_file():
        raise HubError("hub build is missing: run npm run build in the hub directory")
    try:
        subprocess.run(["node", "--input-type=module", "-e", VALIDATE_JS], input=json.dumps(layout),
                       cwd=root, capture_output=True, text=True, check=True)
    except subprocess.CalledProcessError as error:
        raise HubError(error.stderr.strip() or "config validation failed") from None


@contextmanager
def locked_layout(path: Path):
    """Hold the containing directory across reads, validation and atomic replacement."""
    target = path.resolve(strict=True)
    directory = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        try:
            fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise HubError("another onboarding command is using this config directory") from None
        snapshot = target.read_bytes()
        yield target, snapshot, json.loads(snapshot)
    finally:
        os.close(directory)


def save_layout(path: Path, previous: bytes | None, layout: dict) -> None:
    """Publish private JSON without overwriting a newer revision."""
    draft = tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", mode="w",
                                        encoding="utf-8", delete=False)
    temporary = Path(draft.name)
    try:
        with draft:
            json.dump(layout, draft, indent=2)
            draft.write("\n")
            draft.flush()
            os.fsync(draft.fileno())
        try:
            current = path.read_bytes()
        except FileNotFoundError:
            current = None
        if current != previous:
            raise HubError("config.json changed during onboarding; run the command again")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def check_room_name(rooms, name, current=None):
    if any(room is not current and room["name"].casefold() == name.casefold() for room in rooms):
        raise HubError("Group name already exists")


def register(layout: dict, device: dict, room_id: str | None, room_name: str | None) -> dict:
    """Add a light and its room membership without replacing existing targets."""
    result = copy.deepcopy(layout)
    devices = result.setdefault("devices", [])
    rooms = result.setdefault("rooms", [])
    if any(t["id"] == device["id"] for t in devices + rooms):
        raise HubError(f"target {device['id']} already exists; choose a different --id")
    driver = Driver(device["driver"])
    address = driver.address(device)
    for other in driver.devices(result):
        if driver.address(other) == address:
            raise HubError(f"this light is already registered as {other['id']}")
    devices.append(device)
    if room_id:
        if room_id == device["id"] or any(d["id"] == room_id for d in layout.get("devices", [])):
            raise HubError(f"room {room_id} conflicts with a device ID")
        room = next((r for r in rooms if r["id"] == room_id), None)
        if room is None:
            if not room_name or not room_name.strip():
                raise HubError(f"new room {room_id} needs --room-name")
            check_room_name(rooms, room_name.strip())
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
