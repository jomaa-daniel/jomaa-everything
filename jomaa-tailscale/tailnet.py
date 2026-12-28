#!/usr/bin/env python3
"""Verify the host, then apply changed node preferences and tailnet policy."""
from __future__ import annotations

import getpass
import json
import shutil
import subprocess
import sys
import urllib.error
from pathlib import Path

from tailnet_host import CONFIG, HERE, host_problems, node_args, node_current, query
from tailnet_service import ENV, TailnetError, Tailscale, api, load_env

PLACEHOLDERS = ("lan", "tag", "router")


def family(env: dict[str, str]) -> list[str]:
    return [email.strip() for email in env.get("TAILSCALE_FAMILY", "").split(",") if email.strip()]


def fill(value: object, config: dict) -> object:
    if isinstance(value, str):
        for name in PLACEHOLDERS:
            value = value.replace("{" + name + "}", config[name])
        return value
    if isinstance(value, list):
        return [fill(item, config) for item in value]
    if isinstance(value, dict):
        return {fill(key, config): fill(item, config) for key, item in value.items()}
    return value


def render_policy(template: dict, config: dict, members: list[str]) -> dict:
    base = fill(template, config)
    return {**base, "groups": {**base["groups"], "group:family": members},
            "tests": base["tests"] if members else []}


def desired_policy(env: dict[str, str]) -> dict:
    return render_policy(json.loads((HERE / "policy.json").read_text()), CONFIG, family(env))


def read_file(path: Path) -> str | None:
    return path.read_text() if path.is_file() else None


def tailscale_json(*args: str) -> dict:
    return json.loads(query("tailscale", *args))


def checked_preferences() -> dict:
    if shutil.which("tailscale") is None:
        raise TailnetError("Tailscale is not installed; run jomaa-tailscale/setup_server.py on jerry")
    prefs = tailscale_json("debug", "prefs")
    problems = host_problems(read_file, prefs, tailscale_json("status", "--json"), getpass.getuser())
    if problems:
        raise TailnetError("run jomaa-tailscale/setup_server.py on jerry with sudo: " + "; ".join(problems))
    return prefs


def apply_node(prefs: dict) -> None:
    if node_current(prefs):
        return
    subprocess.run(["tailscale", "set", *node_args()], check=True, timeout=CONFIG["queryTimeoutSeconds"])
    print("Applied jerry's Tailscale node settings.")


def apply_policy(client: Tailscale, desired: dict) -> None:
    if client.policy() == desired:
        print("Tailnet policy is current.")
        return
    client.set_policy(desired)
    print("Updated the tailnet policy.")


def deploy() -> None:
    apply_node(checked_preferences())
    env = load_env(ENV)
    desired = desired_policy(env)
    apply_policy(api(env), desired)


def main(argv: list[str]) -> int:
    if argv != ["deploy"]:
        print("usage: tailnet.py deploy", file=sys.stderr)
        return 2
    try:
        deploy()
        return 0
    except (TailnetError, OSError, ValueError, KeyError, subprocess.SubprocessError, urllib.error.URLError) as e:
        print(f"tailnet deploy failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
