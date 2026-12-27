#!/usr/bin/env python3
"""Build a standalone source tree from a checkout, without modifying the running application."""
from __future__ import annotations

import argparse
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CANDIDATE = Path("rewrite")
HUB = Path("jomaa-home-hub")
PANEL = Path("jomaa-static-pages/device-panel")
HELPERS = {"testing.ts", "inventory.d.json.ts"}
DOCUMENTS = {"README.md", "assemble.py", "architecture.svg", "architecture.dot", "architecture.png", "coverage.csv"}


def owned(path: Path) -> bool:
    """The runtime and public asset trees must be complete, even as the reference version evolves."""
    if path.name in HELPERS or ".test." in path.name or path.is_relative_to(HUB / "src/browser"):
        return False
    if path.is_relative_to(HUB / "src") or path.is_relative_to(HUB / "web"):
        return True
    if path.is_relative_to(PANEL):
        return path.suffix in (".js", ".mjs", ".css", ".html")
    return path == HUB / "scripts/build-web.mjs" or path.is_relative_to("jomaa-health/src") and path.suffix == ".ts"


def inputs() -> dict[Path, Path]:
    tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
    entries = {Path(os.fsdecode(p)) for p in tracked.split(b"\0") if p}
    common = {p for p in entries if not p.is_relative_to(CANDIDATE)}
    implementations = {p.relative_to(CANDIDATE): p for p in entries if p.is_relative_to(CANDIDATE)
                       and p.relative_to(CANDIDATE).as_posix() not in DOCUMENTS}
    missing = sorted(str(p) for p in common if owned(p) and p not in implementations)
    if missing:
        raise ValueError("Missing replacement for " + ", ".join(missing))
    return {**{p: p for p in common if not owned(p)}, **implementations}


def assemble(destination: Path) -> None:
    files = inputs()
    if destination.is_relative_to(ROOT):
        raise ValueError("Choose a new directory outside the checkout")
    destination.mkdir(mode=0o700)
    for path, source in sorted(files.items()):
        target = destination / path
        if not target.resolve().is_relative_to(destination):
            raise ValueError(f"Path escapes the build directory: {path}")
        target.parent.mkdir(parents=True, exist_ok=True)
        src = ROOT / source
        if src.is_symlink():
            link = os.readlink(src)
            if os.path.isabs(link) or not (target.parent / link).resolve().is_relative_to(destination):
                raise ValueError(f"Invalid package link: {source}")
            target.symlink_to(link)
        else:
            with target.open("xb") as out:
                out.write(src.read_bytes())
            target.chmod(src.stat().st_mode & 0o777)
    print(f"Assembled {len(files)} files at {destination}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    assemble(args.destination.resolve())
