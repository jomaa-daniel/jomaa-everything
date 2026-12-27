#!/usr/bin/env python3
"""Create isolated USB tools, including on servers without pip or ensurepip."""
from __future__ import annotations

import argparse
from pathlib import Path
import subprocess
import sys
import urllib.request
import venv

import usb_tools


def download(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return response.read()


def setup(directory: Path):
    if directory.exists():
        raise ValueError("choose a new tools directory")
    directory.mkdir(parents=True, mode=0o700)
    venv.EnvBuilder(with_pip=False).create(directory)
    python = directory / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    target = Path(subprocess.check_output([str(python), "-c",
                                          "import sysconfig; print(sysconfig.get_paths()['purelib'])"], text=True).strip())
    usb_tools.install(target, download)
    for package, version in usb_tools.PACKAGES.items():
        print("Installed %s %s" % (package, version), flush=True)
    subprocess.run([str(python), "-c", "import mpremote, serial, platformdirs"], check=True)
    print("Use:", python)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--venv", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        setup(args.venv.resolve())
        return 0
    except Exception as error:
        print("Tool setup failed (%s). Remove the incomplete tools directory before retrying." % type(error).__name__, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
