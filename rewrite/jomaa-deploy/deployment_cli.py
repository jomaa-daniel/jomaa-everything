"""Decode operator arguments and render discovery reports without running services."""
from __future__ import annotations

import argparse
import json
import os
import sys
from enum import StrEnum
from pathlib import Path

import engine
import nodes
from modules import DeployError
from modules import ingress


class Command(StrEnum):
    INSTALL = "install"
    SERVE = "serve"
    PLAN = "plan"
    MODULES = "modules"
    NODES = "nodes"
    ACTIVATE = "activate"
    SELF_CHECK = "self-check"


def parse(argv: list[str] | None, description: str, config: dict) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("command", type=Command, choices=tuple(Command))
    parser.add_argument("--node", help="installation ID from the shared node catalog")
    parser.add_argument("--tunnel-name",
                        help="locally managed Cloudflare tunnel for installation")
    parser.add_argument("--repo", default=os.environ.get("JOMAA_DEPLOY_REPO", config["repo"]))
    parser.add_argument("--json", action="store_true", help="modules: print the check matrix as JSON")
    parser.add_argument("--sha", help="revision to activate")
    parser.add_argument("--run-id", type=int, help="GitHub Actions run that verified the revision")
    parser.add_argument("--attempt", type=int, help="attempt of the GitHub Actions run")
    parser.add_argument("--result", type=Path, help="file that receives the activation result as JSON")
    args = parser.parse_args(argv)
    if args.command is Command.ACTIVATE and None in (args.sha, args.run_id, args.attempt, args.result):
        parser.error("activate requires --sha, --run-id, --attempt and --result")
    return args


def matrix(modules: list) -> list[str]:
    """Modules whose checks run in their own check (<name>) job."""
    return sorted(m.name for m in modules if m.check_job() == f"check ({m.name})")


def enabled_nodes(config: dict, as_json: bool) -> None:
    entries = [node for node in nodes.catalog(config)["nodes"] if node["enabled"]]
    if as_json:
        print(json.dumps([{"id": node["id"], "secret": node["deploySecret"]} for node in entries]))
    else:
        print("\n".join(node["id"] for node in entries))


def installation(config: dict, node_id: str | None, deploy_dir: Path) -> dict:
    identity_path = deploy_dir / nodes.catalog(config)["identityFile"]
    node = nodes.get(config, node_id, deploy_dir)
    if identity_path.exists() and nodes.get(config, deploy_dir=deploy_dir)["id"] != node["id"]:
        raise DeployError("this installation belongs to another node")
    return node


def discover(source: Path) -> tuple[list, dict]:
    modules, failures = engine.discover(source)
    for directory, error in failures.items():
        print(f"{directory} failed to load: {error}", file=sys.stderr)
    return sorted(modules, key=lambda m: (m.phase, m.name)), failures


def list_modules(source: Path, as_json: bool) -> None:
    modules, _ = discover(source)
    if as_json:
        print(json.dumps(matrix(modules)))
    else:
        for module in modules:
            print(f"{module.name}\t{module.kind}\t{module.directory}\t{module.check_job() or '-'}")


def plan(source: Path, config: dict, node: dict) -> int:
    available, failures = discover(source)
    modules = nodes.select(available, node)
    node_config = nodes.configuration(config, node)
    routes, conflicts = ingress.ordered_routes(modules, node_config)
    print(json.dumps({
        "modules": {m.name: {"kind": m.kind, "directory": m.directory, "job": m.check_job()} for m in modules},
        "ingress": ingress.rules(routes, node_config)[0], "conflicts": conflicts,
        "state": sorted(p for m in modules for p in m.state)}, indent=2))
    return 1 if failures or conflicts else 0
