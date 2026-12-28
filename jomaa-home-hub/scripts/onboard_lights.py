#!/usr/bin/env python3
"""Discover, pair and register lights in the hub's local config.json."""

from __future__ import annotations

import argparse
import copy
import getpass
import json
import os
import re
import subprocess
import sys
import time
import warnings
from enum import Enum
from pathlib import Path

import light_api
from hub_client import CLIENT, DEPLOY, DOMAIN, HUB_DIR, Driver, Hub, HubError, hub_from_env, load_env
from light_layout import (
    MAX_INTEGER, VALID_ID, editing, locked_layout, register, save_layout, unique_id, validate_layout
)
from govee_discovery import govee_devices, govee_light


class Restart(str, Enum):
    NATIVE = "native"
    NONE = "none"


class Cancelled(Exception):
    pass


def choose(title: str, labels: list[str]) -> int:
    """Select a numbered option, retrying invalid input and accepting q to cancel."""
    print("\n" + title)
    choices = list(enumerate(labels, 1))
    for number, label in choices:
        print(f"  {number}. {label}")
    while True:
        entry = input("Select a number (q to cancel): ").strip().casefold()
        if entry == "q":
            raise Cancelled()
        if entry.isdecimal():
            index = int(entry) - 1
            if index in range(len(choices)):
                return index
        print(f"Enter a number from 1 to {len(choices)}.")


def choose_room(args, layout: dict) -> None:
    rooms = layout.get("rooms", ())
    labels = [entry["name"] for entry in rooms]
    choice = choose("Choose a room", [*labels, "No room", "Create a room"])
    if choice == len(rooms):
        return
    if choice < len(rooms):
        args.room = rooms[choice]["id"]
        return
    while True:
        label = input("New room name: ").strip()
        if label:
            args.room_name = label
            args.room = unique_id(label, layout, (args.id,))
            return
        print("Enter a room name.")


def remember_inventory(root: Path, driver: Driver, devices: list[dict], dry_run: bool = False) -> None:
    """Persist discovered device metadata privately and atomically."""
    if dry_run:
        return
    directory = root / CLIENT["inventoryDirectory"]
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = directory / f"{driver.value}.json"
    previous = path.read_bytes() if path.exists() else None
    save_layout(path, previous, {"driver": driver.value, "devices": devices})


def matter_inventory(root: Path, hub: Hub, dry_run: bool = False) -> list[dict]:
    nodes = light_api.nodes(hub)
    remember_inventory(root, Driver.MATTER, nodes, dry_run)
    return nodes


def prompt_secret(prompt: str, secrets: list[str]) -> str:
    """Read a secret with terminal echo disabled and retain it for error redaction."""
    try:
        with warnings.catch_warnings():
            warnings.filterwarnings("error", category=getpass.GetPassWarning)
            secret = getpass.getpass(prompt)
    except getpass.GetPassWarning:
        raise HubError("secret prompts need an interactive terminal; connect with ssh -t jerry") from None
    secrets.append(secret)
    return secret


def positive_int(raw: str) -> int:
    value = int(raw)
    if not 0 < value <= MAX_INTEGER:
        raise argparse.ArgumentTypeError("must be a positive safe integer")
    return value


def select_node(nodes: list[dict], node_id: int, endpoint: int | None, interactive: bool = False) -> int:
    for device in nodes:
        if device["nodeId"] != node_id:
            continue
        if "lightEndpoints" not in device:
            raise HubError("hub API does not report light endpoints; deploy the current hub build")
        choices = device["lightEndpoints"]
        if not choices:
            raise HubError(f"Matter node {node_id} exposes no light or plug endpoints")
        if endpoint is not None:
            if endpoint in choices:
                return endpoint
            raise HubError(f"endpoint {endpoint} is not a light or plug; available endpoints: {choices}")
        if len(choices) == 1:
            return choices[0]
        if not interactive:
            raise HubError(f"node {node_id} has endpoints {choices}; select one with --endpoint")
        labels = [f"Light {value}" for value in choices]
        return choices[choose("Choose a light on this Matter device", labels)]
    raise HubError(f"Matter node {node_id} is not paired with this hub")


def service_env() -> dict[str, str]:
    env = dict(os.environ)
    env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
    return env


def check_service(root: Path, mode: str) -> None:
    if Restart(mode) is Restart.NONE:
        return
    cmd = ["systemctl", "--user", "is-active", "--quiet", DEPLOY["unit"] + ".service"]
    result = subprocess.run(cmd, cwd=root, env=service_env(), capture_output=True, text=True)
    if result.returncode:
        raise HubError("hub service is not running; start it or use --restart none")


def activate(root: Path, env: dict[str, str], mode: str, hub: Hub, device_id: str, room_id: str | None) -> None:
    """Restart the hub and verify registration and state without changing power."""
    if Restart(mode) is Restart.NONE:
        print("Restart the hub to activate this light.")
        return
    result = subprocess.run(["systemctl", "--user", "restart", DEPLOY["unit"] + ".service"],
                            cwd=root, env={**service_env(), **env},
                            capture_output=True, text=True)
    if result.returncode:
        raise HubError("config saved, but hub restart failed; inspect the hub service logs")
    deadline = time.monotonic() + CLIENT["activationSeconds"]
    while True:
        try:
            targets = light_api.targets(hub)
            if not any(t["id"] == device_id and t["kind"] != "room" for t in targets):
                raise HubError("light is missing from the running hub")
            if room_id and not any(t["id"] == room_id and device_id in t.get("members", []) for t in targets):
                raise HubError("room membership is missing from the running hub")
            state = light_api.state(hub, device_id)
            if state.get("failed"):
                raise HubError(f"state could not be read: {state['failed']}")
            break
        except HubError as err:
            if time.monotonic() >= deadline:
                raise HubError(f"config saved, but activation could not be verified: {err}") from None
            time.sleep(CLIENT["activationPollSeconds"])
    print(f"{device_id} is active in the hub.")


def discover(args, env: dict[str, str], hub: Hub, layout: dict) -> None:
    if args.driver is Driver.MATTER:
        if args.commissionable:
            print(json.dumps(light_api.discover(hub), indent=2))
            return
        nodes = matter_inventory(args.hub_dir, hub)
        for node in nodes:
            node["registered"] = [d["id"] for d in layout.get("devices", [])
                                  if d["driver"] == Driver.MATTER.value and d["nodeId"] == node["nodeId"]]
        print(json.dumps({"nodes": nodes}, indent=2))
        return
    lights = []
    devices = govee_devices(env)
    remember_inventory(args.hub_dir, Driver.GOVEE, devices)
    for raw in devices:
        if raw.get("type") != "devices.types.light":
            continue
        entry = {k: raw.get(k) for k in ("sku", "device", "deviceName")}
        try:
            device = govee_light(raw, "discovered-light", None)
            entry.update({"supported": True, "minKelvin": device["minKelvin"], "maxKelvin": device["maxKelvin"]})
        except HubError as err:
            entry.update({"supported": False, "reason": str(err)})
        entry["registered"] = [d["id"] for d in layout.get("devices", [])
                               if d["driver"] == Driver.GOVEE.value and d["device"].casefold() == str(raw.get("device", "")).casefold()]
        lights.append(entry)
    print(json.dumps({"lights": lights}, indent=2))


def select_govee(root, args, layout, interactive, env):
    inventory = govee_devices(env)
    remember_inventory(root, Driver.GOVEE, inventory, args.dry_run)
    if args.device:
        raw = next((d for d in inventory if str(d.get("device", "")).casefold() == args.device.casefold()), None)
        if raw is None:
            raise HubError("device not found in the Govee account; run discover govee")
    else:
        interactive = True
        registered = {d["device"].casefold() for d in layout.get("devices", []) if d["driver"] == Driver.GOVEE.value}
        available = []
        for raw in inventory:
            if str(raw.get("device", "")).casefold() in registered:
                continue
            try:
                govee_light(raw, "candidate", args.name)
            except HubError:
                continue
            available.append(raw)
        if not available:
            print("No new supported Govee lights found. Add the light in the Govee app, then run this command again.")
            return
        raw = available[choose("Choose a Govee light", [f"{d.get('deviceName') or args.name} ({d['sku']})" for d in available])]
        args.device = raw["device"]
    if interactive and not args.name:
        args.name = raw["deviceName"]
    args.id = args.id or unique_id(args.name or raw["deviceName"], layout)
    device = govee_light(raw, args.id, args.name)
    return device, interactive


def select_matter(root, args, layout, interactive, hub):
    nodes = None
    paired_name = False
    if not args.pair and not args.node_id:
        interactive = True
        nodes = matter_inventory(root, hub, args.dry_run)
        registered = {(d["nodeId"], d.get("endpoint", DOMAIN["matter"]["endpoint"])) for d in layout.get("devices", []) if d["driver"] == Driver.MATTER.value}
        available = []
        for node in nodes:
            if "lightEndpoints" not in node:
                raise HubError("hub API does not report light endpoints; deploy the current hub build")
            for endpoint in node["lightEndpoints"]:
                if (node["nodeId"], endpoint) not in registered:
                    available.append((node, endpoint))
        labels = [f"{node.get('label') or node.get('product') or 'Matter device'} — light {ep}" for node, ep in available]
        selection = choose("Choose a Matter light", labels + ["Pair a new Matter device"])
        if selection == len(available):
            args.pair = True
        else:
            node, args.endpoint = available[selection]
            args.node_id = node["nodeId"]
    if not args.name:
        if not args.pair:
            interactive = True
        if args.node_id:
            nodes = nodes if nodes is not None else matter_inventory(root, hub, args.dry_run)
            node = next((n for n in nodes if n["nodeId"] == args.node_id), None)
            if node is None:
                raise HubError(f"Matter node {args.node_id} is not paired with this hub")
            default = node.get("label") or node.get("product") or "Matter Light"
        else:
            default = "Matter Light"
        args.name = default
        paired_name = args.pair
    args.id = args.id or unique_id(args.name, layout)
    args.network_only = not (args.wifi or args.thread)
    device = {"id": args.id, "name": args.name.strip(), "driver": Driver.MATTER.value,
              "nodeId": args.node_id or MAX_INTEGER, "endpoint": args.endpoint or DOMAIN["matter"]["endpoint"]}
    return device, nodes, interactive, paired_name


def pair_matter(args, device, hub, secrets):
    if args.code_stdin:
        code = sys.stdin.readline().strip()
        secrets.append(code)
    else:
        code = prompt_secret("Matter setup code (MT: QR payload or manual code): ", secrets).strip()
    if not code.startswith("MT:"):
        code = re.sub(r"[\s-]", "", code)
        secrets.append(code)
    if not code:
        raise HubError("Matter setup code is required")
    if args.wifi:
        password = prompt_secret(f"Wi-Fi password for {args.wifi}: ", secrets)
        light_api.configure_wifi(hub, args.wifi, password)
    if args.thread:
        dataset = prompt_secret("Thread operational dataset (hex): ", secrets).strip()
        if not dataset or len(dataset) % 2 or not re.fullmatch(r"[0-9a-fA-F]+", dataset):
            raise HubError("Thread dataset must be non-empty, even-length hex")
        light_api.configure_thread(hub, dataset)
    print("Pairing the Matter device…", flush=True)
    device["nodeId"] = light_api.commission(hub, code, args.network_only)
    print(f"Paired node {device['nodeId']}; use --node-id {device['nodeId']} to register it again if needed.", flush=True)


def onboard(args, root: Path, env: dict[str, str], hub: Hub, secrets: list[str]) -> None:
    with editing(root, root / "config.json") as edit:
        layout = edit.layout
        validate_layout(root, layout)
        nodes = None
        generated_id = not args.id
        paired_name = False
        interactive = not args.id and not (args.driver is Driver.MATTER and args.pair)
        if args.driver is Driver.GOVEE:
            selected = select_govee(root, args, layout, interactive, env)
            if selected is None:
                return
            device, interactive = selected
        else:
            device, nodes, interactive, paired_name = select_matter(root, args, layout, interactive, hub)
        if interactive and not args.room:
            choose_room(args, layout)
        candidate = register(layout, device, args.room, args.room_name)
        validate_layout(root, candidate)
        if interactive and not args.dry_run:
            room = next((r["name"] for r in candidate.get("rooms", []) if r["id"] == args.room), "No room")
            print(f"\nLight: {device['name']}\nRoom: {room}")
            action = "Save registration" if args.restart is Restart.NONE else "Save and activate"
            if args.driver is Driver.MATTER and args.pair:
                action = "Pair and register"
            if choose("Finish onboarding", [action, "Cancel"]) == 1:
                raise Cancelled()
        if args.driver is Driver.MATTER and args.pair and args.dry_run:
            print("Preview: pair a Matter device and register it with these fields (node and endpoint are discovered):")
            preview = copy.deepcopy(candidate)
            preview["devices"][-1].update({"nodeId": "assigned after pairing", "endpoint": args.endpoint or "auto"})
            print(json.dumps(preview, indent=2))
            return
        if not args.dry_run:
            check_service(root, args.restart)
            if args.restart is not Restart.NONE:
                light_api.targets(hub)
        if args.driver is Driver.MATTER:
            if args.pair:
                pair_matter(args, device, hub, secrets)
            if args.pair or nodes is None:
                nodes = matter_inventory(root, hub, args.dry_run)
            if paired_name:
                node = next((n for n in nodes if n["nodeId"] == device["nodeId"]), None)
                if node is None:
                    raise HubError(f"Matter node {device['nodeId']} is not paired with this hub")
                args.name = node.get("label") or node.get("product") or "Matter Light"
                device["name"] = args.name
                if generated_id:
                    args.id = unique_id(args.name, layout, (args.room,) if args.room else ())
                    device["id"] = args.id
            device["endpoint"] = select_node(nodes, device["nodeId"], args.endpoint, interactive)
            candidate = register(layout, device, args.room, args.room_name)
        if args.dry_run:
            validate_layout(root, candidate)
            print(json.dumps(candidate, indent=2))
            return
        edit.publish(candidate)
        print(f"Registered {device['id']} in {edit.path}.", flush=True)
        activate(root, env, args.restart, hub, device["id"], args.room)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hub-dir", type=Path, default=HUB_DIR, help="hub installation with config.json, .env and dist/")
    parser.add_argument("--url", help="hub API URL (defaults to HUB_URL or the hub deployment origin)")
    sub = parser.add_subparsers(dest="command")
    discovery = sub.add_parser("discover", help="list account lights or paired Matter nodes")
    discovery.add_argument("driver", type=Driver, choices=list(Driver), metavar="{govee,matter}")
    discovery.add_argument("--commissionable", action="store_true", help="scan the local network for Matter devices in pairing mode")
    for driver in Driver:
        command = sub.add_parser(driver.value, help=f"register a {driver.value} light")
        command.set_defaults(driver=driver)
        command.add_argument("--id", help="target ID; generated from the selected light's name")
        command.add_argument("--name", help="display name; defaults to the discovered name")
        command.add_argument("--room", help="room ID to join")
        command.add_argument("--room-name", help="display name when creating a room")
        command.add_argument("--dry-run", action="store_true", help="preview without pairing, saving credentials, writing or restarting")
        command.add_argument("--restart", type=Restart, choices=list(Restart), default=Restart.NATIVE, metavar="{native,none}")
        if driver is Driver.GOVEE:
            command.add_argument("--device", help="device address; omit to choose a discovered light")
        else:
            source = command.add_mutually_exclusive_group()
            source.add_argument("--pair", action="store_true", help="prompt for a Matter setup code and pair")
            source.add_argument("--code-stdin", action="store_true", help="read a setup code from one stdin line and pair over the network without prompts")
            source.add_argument("--node-id", type=positive_int, help="register an already paired node")
            command.add_argument("--endpoint", type=positive_int, help="light endpoint; detected when the node has just one")
            command.add_argument("--network-only", action="store_true", help="pair a device already on the network")
            credentials = command.add_mutually_exclusive_group()
            credentials.add_argument("--wifi", metavar="SSID", help="prompt for Wi-Fi pairing credentials")
            credentials.add_argument("--thread", action="store_true", help="prompt for a Thread dataset")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command == "discover" and args.commissionable and args.driver is not Driver.MATTER:
        parser.error("--commissionable requires discover matter")
    if args.command and args.command != "discover":
        if (args.id and not VALID_ID.fullmatch(args.id)) or (args.room and not VALID_ID.fullmatch(args.room)):
            parser.error("IDs must be lowercase letters, digits and dashes")
        if args.name is not None and not args.name.strip():
            parser.error("--name must not be blank")
        if args.room_name and not args.room:
            parser.error("--room-name requires --room")
        if args.driver is Driver.MATTER:
            if args.code_stdin:
                args.pair = True
                if args.wifi or args.thread:
                    parser.error("--code-stdin pairs over the network without Wi-Fi or Thread credentials")
            if args.node_id and (args.network_only or args.wifi or args.thread):
                parser.error("pairing options require --pair")
            if args.network_only and (args.wifi or args.thread):
                parser.error("network-only pairing does not use Wi-Fi or Thread credentials")
    env = load_env(args.hub_dir / ".env")
    secrets = [env.get("HUB_PASSWORD", ""), env.get("GOVEE_API_KEY", "")]
    hub = hub_from_env(env, args.url)
    try:
        if args.command is None:
            driver = [Driver.GOVEE, Driver.MATTER][choose("Choose a light provider", ["Govee", "Matter"])]
            args = parser.parse_args([*(argv if argv is not None else sys.argv[1:]), driver.value])
        if args.command == "discover":
            layout = {}
            if not args.commissionable:
                layout = json.loads((args.hub_dir / "config.json").read_text())
                validate_layout(args.hub_dir, layout)
            discover(args, env, hub, layout)
        else:
            onboard(args, args.hub_dir, env, hub, secrets)
    except Cancelled:
        print("Onboarding cancelled.")
        return 0
    except (HubError, OSError, ValueError, KeyError, TypeError) as err:
        message = str(err)
        for secret in sorted(filter(None, secrets), key=len, reverse=True):
            message = message.replace(secret, "[redacted]")
        print(f"error: {message}", file=sys.stderr)
        return 1
    except (KeyboardInterrupt, EOFError):
        print("Onboarding interrupted. Any completed pairing or registration remains saved.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
