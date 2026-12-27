#!/usr/bin/env python3
"""Validate and copy a trusted UF2 onto an explicitly selected BOOTSEL volume."""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

from common import BenchError
from pico_uf2 import Chip, Firmware, InvalidFirmware

CHIPS = {chip.code: chip for chip in Chip}
FAMILIES = {chip.code: chip.family for chip in Chip}


def load(source, digest, chip):
    try:
        return Firmware(source.read_bytes(), digest, CHIPS[chip])
    except InvalidFirmware as error:
        raise BenchError(str(error)) from None


def validate_uf2(source: Path, digest: str, chip: str):
    return load(source, digest, chip).metadata()


def validate_volume(volume: Path, chip: str):
    try:
        CHIPS[chip].validate_volume(volume)
    except InvalidFirmware as error:
        raise BenchError(str(error)) from None


def flash(source: Path, digest: str, volume: Path, chip: str):
    firmware = load(source, digest, chip)
    try:
        firmware.copy(volume)
    except InvalidFirmware as error:
        raise BenchError(str(error)) from None
    return firmware.metadata()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uf2", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--bootsel-volume", type=Path, required=True)
    parser.add_argument("--chip", choices=FAMILIES, default="rp2040")
    parser.add_argument("--execute", action="store_true", help="copy UF2 and restart the board")
    args = parser.parse_args(argv)
    try:
        result = validate_uf2(args.uf2, args.sha256, args.chip)
        validate_volume(args.bootsel_volume, args.chip)
        if args.execute:
            flash(args.uf2, args.sha256, args.bootsel_volume, args.chip)
            print("UF2 copied; verify the returning serial port before provisioning.")
        else:
            print("Validated %d firmware blocks. Add --execute to flash the selected volume." % result["blocks"])
        return 0
    except (BenchError, OSError) as error:
        print("Flash failed: " + (str(error) if isinstance(error, BenchError) else type(error).__name__), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
