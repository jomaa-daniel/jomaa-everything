"""Resolve configured camera inputs and keep source values out of public models."""
from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

SOURCE_SCHEMES = frozenset(("rtsp", "rtsps", "http", "https", "rtmp", "srt"))


@dataclass(frozen=True)
class CameraSource:
    camera: dict = field(repr=False)
    value: str = field(repr=False)

    @property
    def id(self) -> str:
        return self.camera["id"]

    def __post_init__(self):
        try:
            origin = urlsplit(self.value)
            valid = (origin.scheme in SOURCE_SCHEMES and origin.hostname and not origin.fragment
                     and not any(ch in self.value for ch in "\r\n\x00"))
            _ = origin.port
        except ValueError:
            valid = False
        if not valid:
            raise ValueError(f"Invalid source URL for {self.id}")


def configured_sources(config, environment, *, monitoring=False):
    for camera in config["cameras"]:
        if monitoring and not camera["monitoring"]["enabled"]:
            continue
        value = environment.get(camera["sourceEnv"])
        if value:
            yield CameraSource(camera, value)


def private_write(path: Path, value: str) -> None:
    """Publish a complete document in a private runtime directory."""
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    path.parent.chmod(0o700)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(value)
            file.flush()
            os.fsync(file.fileno())
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
    try:
        temporary.chmod(0o600)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
