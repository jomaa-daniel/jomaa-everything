#!/usr/bin/env python3
"""Discover USB Picos and prepare, flash and verify selected image functions."""
import argparse
from contextlib import closing
from enum import Enum
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

import pinout
from image_settings import load_config
from pico_bundle import (DEVICE_CONFIG_FILE, FIRMWARE, IMAGE_FILE, ROOT, WIFI_CONFIG_FILE,
                         helpers, image_wiring, installed_state, installed_wifi, prepare, stream_settings,
                         validate_request)
from pico_catalog import CONFIG_FILE, FEATURE_DEPENDENCIES, ImageError
from pico_install import Flash, execute_selected
import pico_usb
from pico_usb import discover
from pico_verify import MARKER, Startup, reports

INSPECTION_MARKER = b"JOMAA_INSPECT:"


class Host:
    """The USB host's concrete imaging operations."""
    def __init__(self, config):
        self.config = config
        self.wifi, self.setup = helpers(config)
        self.env = None
        self.client = None
        self.root = None
        self.console_uid = None

    def bootstrap(self, directory):
        self.env = self.wifi.install_tools(directory / "tools")

    def usb(self, port, *args):
        result = subprocess.run([sys.executable, "-m", "mpremote", "connect", port, *args],
                                env=self.env, capture_output=True, timeout=self.config["usbTimeoutSeconds"])
        if result.returncode:
            raise ImageError("USB operation failed; check board access and console responsiveness")
        return result.stdout

    def inspect(self, port, uid):
        command = f"""import machine,binascii,json,os
files=os.listdir()
config_file={DEVICE_CONFIG_FILE!r} if {DEVICE_CONFIG_FILE!r} in files else {WIFI_CONFIG_FILE!r} if {WIFI_CONFIG_FILE!r} in files else None
c=json.load(open(config_file)) if config_file else {{}}
features=json.load(open({IMAGE_FILE!r}))['features'] if {IMAGE_FILE!r} in files else None
print()
print({INSPECTION_MARKER.decode()!r}+json.dumps({{'uniqueId':binascii.hexlify(machine.unique_id()).decode(),'config':c,'configFile':config_file,'features':features,'files':files,'wiring':json.load(open('wiring.json')) if 'wiring.json' in files else None}}))
"""
        for attempt in range(self.config["inspectionAttempts"]):
            if attempt:
                time.sleep(self.config["pollMilliseconds"] / 1000)
                connected = self.wifi.ports().get(uid)
                if connected is None or Path(port).resolve() != Path(connected).resolve():
                    raise ImageError("The selected Pico disconnected or changed USB ports during inspection")
            output = self.usb(port, "resume", "exec", command)
            for line in output.splitlines():
                if not line.startswith(INSPECTION_MARKER):
                    continue
                try:
                    value = json.loads(line[len(INSPECTION_MARKER):])
                except ValueError:
                    continue
                if isinstance(value, dict) and isinstance(value.get("config"), dict) and isinstance(value.get("uniqueId"), str):
                    return value
        raise ImageError("The selected board did not return its USB identity after retrying")

    def authenticate(self):
        declaration = json.loads((ROOT / self.config["hubDeploy"]).read_text())
        self.origin = "https://" + declaration["routes"][0]["hostname"]
        password = os.environ.get("HUB_PASSWORD")
        if not password:
            raise ImageError("HUB_PASSWORD is not available to the imaging process")
        trusted = self.config["trustedCaFile"]
        if trusted:
            self.root = self.setup.provisioner().certificate(Path(trusted))
        else:
            try:
                self.root = self.setup.trusted_root(self.origin)
            except AttributeError:
                raise ImageError("Set trustedCaFile to a trusted root CA, or run imaging with Python 3.13 or newer") from None
        self.client = self.setup.Hub(self.origin, self.root, password)

    def mount(self, device, mounted):
        if not mounted:
            try:
                subprocess.run([*self.config["discovery"]["mountCommand"], device],
                               capture_output=True, check=True, timeout=self.config["commandTimeoutSeconds"])
            except (OSError, subprocess.SubprocessError):
                raise ImageError("The hub could not mount the selected BOOTSEL volume. Check the Pico USB access setup on the hub server, then retry") from None
            mounted = next((target["mount"] for target in discover(self.config, private=True)
                            if target["device"] == device), None)
        if not mounted or not os.access(mounted, os.W_OK | os.X_OK):
            raise ImageError("Mount the selected BOOTSEL volume with write access for the hub user, then retry")
        return Path(mounted)

    def reimage(self, target, request, directory, emit):
        Flash(self, discover, emit).run(target, request, directory)

    def credential(self, uid, installed):
        origin = self.setup.provisioner().hub_origin(self.origin)
        device_id = installed.get("id") or "pico-" + uid
        if not isinstance(device_id, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,63}", device_id):
            raise ImageError("The installed device ID is invalid; restore a valid configuration before imaging")
        existing = next((d for d in self.client.request("/api/devices")["devices"] if d["id"] == device_id), None)
        if existing is not None:
            if (installed.get("id") != device_id or installed.get("hub_host") != origin.hostname
                    or installed.get("hub_port") != (origin.port or 443)
                    or not isinstance(installed.get("token"), str) or not re.fullmatch(r"[a-f0-9]{64}", installed["token"])
                    or existing["status"] == "revoked"):
                raise ImageError("This Pico's hub credential cannot be reused. Replace its credential explicitly before imaging")
            token = installed["token"]
        else:
            issued = self.client.request("/api/devices/enroll", {"id": device_id, "name": "Pico " + uid,
                                          "intervalSeconds": self.config["healthIntervalSeconds"]})
            token = issued["token"]
            installed.update({"id": device_id, "token": token,
                              "hub_host": origin.hostname, "hub_port": origin.port or 443})
        self.client.request("/api/devices/" + device_id, {"name": existing["name"] if existing else "Pico " + uid,
                            "intervalSeconds": self.config["healthIntervalSeconds"]}, method="PATCH")
        return {"id": device_id, "token": token, "hub_host": origin.hostname, "hub_port": origin.port or 443,
                "interval_seconds": self.config["healthIntervalSeconds"], "ca_file": "health_ca.der"}

    def verify(self, port, uid, image, emit):
        with closing(reports(self.config, port)) as startup:
            Startup(uid, image).verify(startup, emit)


def usb_lock(config):
    return pico_usb.usb_lock(ROOT, config)


def inspect_state(target_id, config, host=None):
    with usb_lock(config):
        target = pico_usb.select(discover(config, private=True), target_id)
        if not pico_usb.accessible(target):
            return {"features": [], "wifi": None}
        with pico_usb.runtime(ROOT, config, host or Host(config), target) as board:
            return board.state


def configure(target_id, value, config, host=None):
    with usb_lock(config):
        target = pico_usb.select(discover(config, private=True), target_id)
        with pico_usb.runtime(ROOT, config, host or Host(config), target) as board:
            return board.configure(value)


def execute(target_id, request, config, emit, host=None):
    request = validate_request(request, config)
    with usb_lock(config):
        execute_selected(discover(config, private=True), target_id, request, ROOT / config["runDirectory"],
                         host or Host(config), emit)


def emit(value):
    print(json.dumps(value, allow_nan=False), flush=True)


def target_id(args):
    if not args.target:
        raise ImageError("Select a Pico target")
    return args.target


def request_body(config):
    raw = sys.stdin.buffer.read(config["maxRequestBytes"] + 1)
    if len(raw) > config["maxRequestBytes"]:
        raise ImageError("Image request exceeded its configured size limit")
    return json.loads(raw)


class Action(Enum):
    HARDWARE = "hardware"
    PINOUT = "pinout"
    CATALOG = "catalog"
    DISCOVER = "discover"
    STATE = "state"
    CONFIGURE = "configure"
    PREPARE = "prepare"
    FLASH = "flash"

    def run(self, args):
        if self is Action.HARDWARE:
            print(pinout.render())
            return
        config = load_config(args.config)
        if self is Action.PINOUT:
            print(pinout.render(config, stream_settings(config)))
        elif self is Action.CATALOG:
            emit({"features": config["features"], "defaultWifiTransport": config["defaultWifiTransport"]})
        elif self is Action.DISCOVER:
            emit({"targets": discover(config)})
        elif self is Action.STATE:
            emit(inspect_state(target_id(args), config))
        elif self is Action.CONFIGURE:
            emit(configure(target_id(args), request_body(config), config))
        elif self is Action.PREPARE:
            if args.output is None or args.output.exists():
                raise ImageError("Select a new output directory")
            emit({"features": prepare(args.output, request_body(config), config)["features"]})
        elif self is Action.FLASH:
            execute(target_id(args), request_body(config), config, emit)
            emit({"type": "result", "status": "passed", "message": "The Pico started with all selected software"})


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=[action.value for action in Action])
    parser.add_argument("--config", type=Path, default=CONFIG_FILE)
    parser.add_argument("--target")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args(argv)
    action = Action(args.action)
    try:
        action.run(args)
        return 0
    except Exception as error:
        message = str(error) if isinstance(error, ImageError) else "Imaging failed; check USB access, trusted firmware, TLS, and host dependencies"
        if action is Action.FLASH:
            emit({"type": "result", "status": "failed", "message": message})
        else:
            print(json.dumps({"error": message}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
