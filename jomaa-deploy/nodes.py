"""Resolve the local installation and bind its permitted declarations."""
from __future__ import annotations

import copy
import json
from pathlib import Path

from node_catalog import gateway, parse, remote


def catalog(config: dict) -> dict:
    root = Path(__file__).resolve().parent.parent
    return parse(json.loads((root / config["nodesFile"]).read_text()))


def get(config: dict, node_id: str | None = None, deploy_dir: Path | None = None) -> dict:
    data = catalog(config)
    if node_id is None and deploy_dir is not None:
        identity = deploy_dir / data["identityFile"]
        if identity.exists():
            stored = json.loads(identity.read_text())
            if not isinstance(stored, dict) or set(stored) != {"node"} or not isinstance(stored["node"], str):
                raise ValueError("invalid installation node identity")
            node_id = stored["node"]
    node_id = data["defaultNode"] if node_id is None else node_id
    node = next((n for n in data["nodes"] if n["id"] == node_id), None)
    if node is None:
        raise ValueError(f"unknown node: {node_id}")
    resolved = copy.deepcopy(node)
    if resolved["hostname"] is None:
        resolved["hostname"] = config["webhook"]["hostname"]
    if resolved["tunnelName"] is None:
        resolved["tunnelName"] = config["tunnel"]["name"]
    return resolved


def configuration(config: dict, node: dict) -> dict:
    result = copy.deepcopy(config)
    result["webhook"]["hostname"] = node["hostname"]
    result["tunnel"]["name"] = node["tunnelName"]
    return result


def resolve(value, node: dict):
    if isinstance(value, str):
        for key in ("hostname", "id"):
            value = value.replace("{node." + key + "}", node[key])
        if "{node." in value:
            raise ValueError("unknown node placeholder")
        return value
    if isinstance(value, list):
        return [resolve(v, node) for v in value]
    if isinstance(value, dict):
        return {k: resolve(v, node) for k, v in value.items()}
    return value


def select(modules: list, node: dict) -> list:
    """Select only permitted modules and validate every resolved declaration."""
    allowed = node["modules"]
    available = {m.name for m in modules}
    if allowed is not None and set(allowed) - available:
        raise ValueError("node selects unknown modules: " + ", ".join(sorted(set(allowed) - available)))
    if set(node["moduleOverrides"]) - available:
        raise ValueError("node overrides unknown modules")

    selected = []
    for module in modules:
        if allowed is not None and module.name not in allowed:
            continue
        override = node["moduleOverrides"].get(module.name, {})
        if set(override) & {"name", "checks", "inputs", "state"}:
            raise ValueError("node overrides cannot change module identity, checks, inputs or state")
        if override:
            declaration = {**module.declaration, **resolve(override, node)}
            module = type(module)(module.directory, declaration, module.root)
        selected.append(module)
    return selected
