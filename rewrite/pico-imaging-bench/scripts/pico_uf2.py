"""Validate the digest and UF2 structure, then copy only the bytes that passed."""
from enum import Enum
import hashlib
import os
from pathlib import Path
import re
import struct


class InvalidFirmware(ValueError):
    pass


class Chip(Enum):
    RP2040 = ("rp2040", 0xE48BFF56)
    RP2350 = ("rp2350", 0xE48BFF59)

    def __init__(self, code, family):
        self.code, self.family = code, family

    def validate_volume(self, volume):
        info = volume / "INFO_UF2.TXT"
        if not volume.is_dir() or not info.is_file() or info.is_symlink():
            raise InvalidFirmware("selected directory is not a BOOTSEL volume with INFO_UF2.TXT")
        text = info.read_text().upper()
        expected = "RPI-RP2" in text and "RP2350" not in text if self is Chip.RP2040 else "RP2350" in text
        if not expected:
            raise InvalidFirmware("BOOTSEL volume does not match the selected chip")


def validate_blocks(payload, chip):
    if not payload or len(payload) % 512:
        raise InvalidFirmware("invalid UF2 length")
    count = len(payload) // 512
    addresses = []
    blocks = set()
    for offset in range(0, len(payload), 512):
        magic0, magic1, flags, address, size, number, total, family = struct.unpack_from("<8I", payload, offset)
        end = struct.unpack_from("<I", payload, offset + 508)[0]
        if (magic0, magic1, end) != (0x0A324655, 0x9E5D5157, 0x0AB16F30):
            raise InvalidFirmware("invalid UF2 magic")
        if flags != 0x2000 or family != chip.family:
            raise InvalidFirmware("UF2 is not ordinary flash firmware for the selected chip")
        if not 0 < size <= 476 or total != count or number >= count or number in blocks:
            raise InvalidFirmware("invalid UF2 block layout")
        if address < 0x10000000 or address + size > 0x11000000:
            raise InvalidFirmware("UF2 flash address is outside the supported Pico flash range")
        blocks.add(number)
        addresses.append((address, address + size))
    addresses.sort()
    if any(a[1] > b[0] for a, b in zip(addresses, addresses[1:])):
        raise InvalidFirmware("overlapping UF2 flash blocks")
    return count


class Firmware:
    def __init__(self, payload, digest, chip):
        if not re.fullmatch(r"[0-9a-fA-F]{64}", digest):
            raise InvalidFirmware("provide the trusted firmware SHA-256 digest")
        self._payload = bytes(payload)
        self._digest = hashlib.sha256(self._payload).hexdigest()
        if self._digest != digest.lower():
            raise InvalidFirmware("firmware SHA-256 does not match")
        self._chip = chip
        self._count = validate_blocks(self._payload, chip)

    def metadata(self):
        return {"sha256": self._digest, "chip": self._chip.code, "bytes": len(self._payload), "blocks": self._count}

    def copy(self, volume: Path):
        self._chip.validate_volume(volume)
        destination = volume / "firmware.uf2"
        if destination.is_symlink():
            raise InvalidFirmware("UF2 destination must not be a symlink")
        with destination.open("wb") as output:
            output.write(self._payload)
            output.flush()
            os.fsync(output.fileno())
