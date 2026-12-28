"""Local receiver identity, credential creation, and user service definition."""
from __future__ import annotations

import json
import os
import secrets
import sys
from pathlib import Path

import nodes
from modules import DeployError, Module
from modules.runtime import atomic_write, quote
from releases import is_ancestor
from settings import CONFIG


def initialize_identity(deploy_dir: Path, node: dict) -> Path:
    identity = deploy_dir / nodes.catalog(CONFIG)["identityFile"]
    atomic_write(identity, json.dumps({"node": node["id"]}) + "\n")
    secret = deploy_dir / "webhook-secret"
    if not secret.exists():
        fd = os.open(secret, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w") as file:
            file.write(secrets.token_hex(32))
    return secret


def check_state(current: Path, source: Path, sha: str, modules: list[Module]) -> None:
    if current.exists():
        deployed = (current / ".revision").read_text().strip()
        if not is_ancestor(source, deployed, sha):
            raise DeployError("checkout does not descend from the deployed revision")
        for name in (path for module in modules for path in module.state):
            link = current / name
            if (link.exists() or link.is_symlink()) and link.resolve() != (source / name).resolve():
                raise DeployError("existing deployment points to another server's runtime state")


def install_unit(source: Path, deploy_dir: Path, repo: str, unit_dir: Path) -> str:
    current = deploy_dir / "current"
    unit = CONFIG["receiverUnit"] + ".service"
    receiver = ("[Unit]\nDescription=Jomaa signed deployment receiver\nAfter=network-online.target\n"
                "[Service]\nType=simple\n"
                f"Environment={quote('JOMAA_DEPLOY_SOURCE=' + str(source))}\n"
                f"Environment={quote('JOMAA_DEPLOY_REPO=' + repo)}\n"
                f"Environment={quote('JOMAA_DEPLOY_HOME=' + str(deploy_dir))}\n"
                f"ExecStart={quote(sys.executable)} {quote(str(current / 'jomaa-deploy/deploy.py'))} serve\n"
                "Restart=always\nRestartSec=2\n[Install]\nWantedBy=default.target\n")
    unit_dir.mkdir(parents=True, exist_ok=True)
    (unit_dir / unit).write_text(receiver)
    return unit
