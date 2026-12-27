#!/usr/bin/env python3
"""Run the checks of every discovered module, or of the named modules or GitHub Actions job."""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

import engine
import nodes
import settings
from modules import Module
from modules.declarations import expand


def selected_checks(root: Path, names: list[str], job: str | None) -> tuple[list[Module], list[str]]:
    modules, failures = engine.discover(root)
    for node in nodes.catalog(settings.CONFIG)["nodes"]:
        nodes.select(modules, nodes.get(settings.CONFIG, node["id"]))
    for directory, error in failures.items():
        print(f"{directory} failed to load: {error}", file=sys.stderr)
    unknown = set(names) - {m.name for m in modules}
    if unknown:
        raise ValueError("unknown modules: " + ", ".join(sorted(unknown)))
    selected = [m for m in modules if (not names or m.name in names) and (job is None or m.check_job() == job)]
    return selected, [] if names or job else list(failures)


def check_module(root: Path, module: Module) -> bool:
    passed = True
    for check in module.checks:
        command = expand(check, root)
        print(f"Checking {module.name}: {' '.join(command)}", flush=True)
        if subprocess.run(command, cwd=root / module.directory).returncode:
            passed = False
    return passed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("names", nargs="*", help="modules to check; every module when omitted")
    parser.add_argument("--job", help="check the modules whose checks run in this GitHub Actions job")
    args = parser.parse_args(argv)
    root = Path(__file__).resolve().parent.parent
    try:
        selected, failed = selected_checks(root, args.names, args.job)
        failed.extend(m.name for m in selected if not check_module(root, m))
        if failed:
            print("Checks failed: " + ", ".join(dict.fromkeys(failed)), file=sys.stderr)
            return 1
        print("All deployment checks passed.")
        return 0
    except (OSError, ValueError) as error:
        print(f"Verification failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
