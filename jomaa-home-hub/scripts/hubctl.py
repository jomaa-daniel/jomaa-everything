#!/usr/bin/env python3
"""Check, develop and control the home hub.

    hubctl.py check                 validate local config and secrets
    hubctl.py dev                   build and run the hub from source
    hubctl.py status                show health, devices, rooms and Matter nodes
    hubctl.py commission CODE       pair a Matter device (QR "MT:..." or manual code)
    hubctl.py wifi SSID             give the hub Wi-Fi credentials for pairing Matter devices
    hubctl.py thread DATASET        give the hub a Thread dataset for pairing Matter devices
    hubctl.py on|off TARGET         switch a device or room

Standard library only, so it runs without pip.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import light_api
from hub_client import CLIENT, DOMAIN, HUB_DIR, Driver, Hub, HubError, hub_from_env, load_env


def check_setup(hub_dir: Path, env: dict[str, str]) -> list[str]:
    """Return a list of problems that would stop the hub from starting."""
    problems = []
    config_path = hub_dir / "config.json"
    if not config_path.exists():
        problems.append("config.json is missing: copy config.example.json and edit it")
        config = {}
    else:
        try:
            config = json.loads(config_path.read_text())
        except json.JSONDecodeError as e:
            problems.append(f"config.json is not valid JSON: {e}")
            config = {}
    password = env.get("HUB_PASSWORD", "")
    if not password:
        problems.append("HUB_PASSWORD is not set: copy .env.example to .env and set it")
    elif password == "change-me":
        problems.append("HUB_PASSWORD is still the placeholder from .env.example")
    devices = config.get("devices") if isinstance(config, dict) else config
    if not isinstance(config, dict) or (devices is not None and not isinstance(devices, list)):
        problems.append("config.json must contain an object with a list of devices")
        return problems
    try:
        drivers = {Driver(device["driver"]) for device in devices or ()}
    except (KeyError, TypeError, ValueError):
        problems.append("config.json contains a device with a missing or unknown driver")
        return problems
    if Driver.GOVEE in drivers and not env.get("GOVEE_API_KEY"):
        problems.append("config.json has Govee devices but GOVEE_API_KEY is not set")
    return problems


def require_setup(env):
    problems = check_setup(HUB_DIR, env)
    if problems:
        raise HubError("not ready:\n  - " + "\n  - ".join(problems))


def cmd_check(env, args):
    require_setup(env)
    print("ready")


def cmd_dev(env: dict[str, str], args) -> None:
    require_setup(env)
    if not shutil.which("npm"):
        raise HubError("node and npm are not installed")
    (HUB_DIR / CLIENT["developmentMatter"]).mkdir(parents=True, exist_ok=True)
    for step in (["npm", "ci", "--no-audit", "--no-fund"], ["npm", "run", "build"]):
        if subprocess.run(step, cwd=HUB_DIR).returncode != 0:
            raise HubError(f"{' '.join(step)} failed")
    print("running the hub from source (Ctrl-C to stop)")
    try:
        subprocess.run(["node", CLIENT["entry"], "--config", "config.json", "--matter-storage", CLIENT["developmentMatter"]],
                       cwd=HUB_DIR, env={**os.environ, **env})
    except KeyboardInterrupt:
        pass


def cmd_status(env: dict[str, str], args) -> None:
    hub = hub_from_env(env)
    status, health = light_api.health(hub)
    if status != 200:
        raise HubError(f"hub is unhealthy (HTTP {status})")
    print(f"hub: up at {hub.url}  matter: {'ready' if health.get('matterConnected') else 'NOT ready'}")
    for t in light_api.targets(hub):
        members = f"  [{', '.join(t['members'])}]" if t.get("members") else ""
        print(f"  {t['kind']:<7} {t['id']:<24} {t['name']}{members}")
    if health.get("matterConnected"):
        nodes = light_api.nodes(hub)
        print(f"matter nodes: {len(nodes)}")
        for n in nodes:
            name = " ".join(x for x in (n.get("vendor"), n.get("product"), n.get("label")) if x)
            print(f"  node {n['nodeId']:<4} {'online ' if n['available'] else 'offline'} {name}")


def cmd_commission(env: dict[str, str], args) -> None:
    hub = hub_from_env(env)
    print("pairing (this can take a couple of minutes)...")
    node_id = light_api.commission(hub, args.code, args.network_only)
    print(f"paired as node {node_id}. Add it to config.json:")
    print(json.dumps({"id": "new-device", "name": "New device", "driver": Driver.MATTER.value, "nodeId": node_id, "endpoint": DOMAIN["matter"]["endpoint"]}))


def cmd_wifi(env: dict[str, str], args) -> None:
    password = getpass.getpass(f"Wi-Fi password for {args.ssid}: ")
    light_api.configure_wifi(hub_from_env(env), args.ssid, password)
    print("saved")


def cmd_thread(env: dict[str, str], args) -> None:
    light_api.configure_thread(hub_from_env(env), args.dataset)
    print("saved")


def cmd_power(env: dict[str, str], args) -> None:
    out = light_api.power(hub_from_env(env), args.target, args.power)
    if out["failed"]:
        raise HubError(f"{args.target}: {args.command} failed for {out['failed']}")
    print(f"{args.target}: {args.command}")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="hubctl.py", description="Check, develop and control the home hub.")
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("check").set_defaults(fn=cmd_check)
    sub.add_parser("dev").set_defaults(fn=cmd_dev)
    sub.add_parser("status").set_defaults(fn=cmd_status)
    com = sub.add_parser("commission")
    com.add_argument("code")
    com.add_argument("--network-only", action="store_true", help="device is already on the network; skip Bluetooth")
    com.set_defaults(fn=cmd_commission)
    wifi = sub.add_parser("wifi")
    wifi.add_argument("ssid")
    wifi.set_defaults(fn=cmd_wifi)
    thread = sub.add_parser("thread")
    thread.add_argument("dataset", help="hex dataset from your Thread border router")
    thread.set_defaults(fn=cmd_thread)
    for name, value in (("on", True), ("off", False)):
        power = sub.add_parser(name)
        power.add_argument("target")
        power.set_defaults(fn=cmd_power, power=value)
    return p


def main(argv: list[str] | None = None) -> int:
    options = build_parser().parse_args(argv)
    try:
        options.fn(load_env(HUB_DIR / ".env"), options)
        return 0
    except HubError as problem:
        print("error:", problem, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
