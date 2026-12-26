#!/usr/bin/env python3
"""Discover USB Picos and prepare, flash and verify selected image functions."""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import importlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

import pinout
import wiring

ROOT = Path(__file__).resolve().parent.parent
FIRMWARE = Path(__file__).with_name("firmware")
CONFIG_FILE = Path(__file__).with_name("config.json")
MARKER = b"JOMAA_IMAGE:"
INSPECTION_MARKER = b"JOMAA_INSPECT:"
FEATURE_DEPENDENCIES = {
    "health": ["wifi"], "wifi": [], "temperature": [], "i2c": ["health", "wifi"],
    "fan": ["health", "wifi"], "mcp9808": [], "encoder": [], "ws2815": [], "button": [],
}
MAX_PERCENT = 100
MAX_GPIO = 28
SSID_MAX_BYTES = 32
PASSWORD_MAX_BYTES = 64
DEVICE_CONFIG_FILE = "device_config.json"
WIFI_CONFIG_FILE = "wifi_config.json"
IMAGE_FILE = "image.json"


class ImageError(ValueError):
    """An error whose message is safe for the imaging panel."""


def load_config(path=CONFIG_FILE):
    config = json.loads(Path(path).read_text())
    for key in ("commandTimeoutSeconds", "inspectionTimeoutSeconds", "flashTimeoutSeconds", "verificationSeconds", "usbTimeoutSeconds",
                "returnTimeoutSeconds", "pollMilliseconds", "historyLimit", "maxOutputBytes",
                "maxRequestBytes", "healthIntervalSeconds", "inspectionAttempts", "signalActivityMilliseconds"):
        if type(config.get(key)) is not int or config[key] <= 0:
            raise ImageError("Invalid imaging setting: " + key)
    if not 15 <= config["healthIntervalSeconds"] <= 3600:
        raise ImageError("Invalid health reporting interval")
    if config["defaultWifiTransport"] not in ("native", "esp8285"):
        raise ImageError("Invalid defaultWifiTransport")
    for key in ("benchScripts", "hubDeploy", "runDirectory", "runStateFile", "lockFile"):
        value = config.get(key)
        if not isinstance(value, str) or not value or Path(value).is_absolute() or ".." in Path(value).parts:
            raise ImageError("Invalid imaging path: " + key)
    if config.get("trustedCaFile") is not None and not isinstance(config["trustedCaFile"], str):
        raise ImageError("Invalid trustedCaFile")
    discovery = config["discovery"]
    if not isinstance(discovery.get("bootselLabel"), str) or not discovery["bootselLabel"]:
        raise ImageError("Invalid discovery.bootselLabel")
    setup = config["setup"]
    if not isinstance(setup["group"], str) or not re.fullmatch(r"[a-z_][a-z0-9_-]*", setup["group"]):
        raise ImageError("Invalid setup.group")
    for key in ("udevRulesFile", "polkitRulesFile", "udevadm"):
        if not isinstance(setup[key], str) or not Path(setup[key]).is_absolute():
            raise ImageError("Invalid setup path: " + key)
    for key in ("ttyDirectory", "blockDirectory", "deviceDirectory", "serialDirectory"):
        if not isinstance(discovery.get(key), str) or not Path(discovery[key]).is_absolute():
            raise ImageError("Invalid discovery path: " + key)
    for key in ("vendorId", "runtimeProductId", "bootselProductId"):
        if not isinstance(discovery.get(key), str) or not re.fullmatch(r"[a-f0-9]{4}", discovery[key]):
            raise ImageError("Invalid USB identity: " + key)
    for command in (config["command"], discovery["blockCommand"], discovery["mountCommand"]):
        if not isinstance(command, list) or not command or any(not isinstance(x, str) or not x for x in command):
            raise ImageError("Invalid imaging command")
    telemetry_keys = {"sampleMilliseconds", "idleMilliseconds", "baud", "temperatureAdc", "referenceVolts",
                      "referenceCelsius", "referenceSensorVolts", "voltsPerCelsius"}
    if not isinstance(config.get("telemetry"), dict) or set(config["telemetry"]) != telemetry_keys:
        raise ImageError("Invalid telemetry settings")
    for key, value in config["telemetry"].items():
        if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
            raise ImageError("Invalid telemetry setting: " + key)
        if key in ("sampleMilliseconds", "idleMilliseconds", "baud", "temperatureAdc") and type(value) is not int:
            raise ImageError("Telemetry setting must be a whole number: " + key)
    debug = config["debug"]
    if (set(debug) != {"sampleMilliseconds", "reportMilliseconds", "bufferSamples", "windowSamples", "leaseMilliseconds"}
            or any(type(v) is not int or v <= 0 for v in debug.values())
            or not debug["sampleMilliseconds"] <= debug["reportMilliseconds"] < debug["leaseMilliseconds"]
            or debug["bufferSamples"] * debug["sampleMilliseconds"] < debug["reportMilliseconds"]
            or debug["windowSamples"] < debug["bufferSamples"]):
        raise ImageError("Invalid debug capture settings")
    sensor = config.get("sensor")
    if not isinstance(sensor, dict) or set(sensor) != {"bus", "address"} or type(sensor["bus"]) is not int or sensor["bus"] not in (0, 1) or type(sensor["address"]) is not int or not 0x18 <= sensor["address"] <= 0x1f:
        raise ImageError("Invalid MCP9808 defaults")
    encoder = config.get("encoder")
    if (not isinstance(encoder, dict) or set(encoder) != {"clk", "dt"}
            or any(type(gpio) is not int or gpio not in pinout.HEADER for gpio in encoder.values())
            or encoder["clk"] == encoder["dt"]):
        raise ImageError("Invalid rotary encoder defaults")
    button = config.get("button")
    if (not isinstance(button, dict) or set(button) != {"gpio", "target", "sampleMilliseconds", "debounceMilliseconds"}
            or type(button["gpio"]) is not int or button["gpio"] not in pinout.HEADER
            or button["target"] not in wiring.BUTTON_TARGETS
            or any(type(button[k]) is not int for k in ("sampleMilliseconds", "debounceMilliseconds"))
            or not 0 < button["sampleMilliseconds"] <= button["debounceMilliseconds"]):
        raise ImageError("Invalid momentary button defaults")
    max_steps = config["simulation"].get("maxEncoderSteps")
    if type(max_steps) is not int or max_steps <= 0:
        raise ImageError("Invalid virtual encoder step limit")
    strip = config["strip"]
    if (set(strip) != {"gpio", "pixels", "maxPixels", "color", "supplyVolts", "bitTimingNanoseconds", "resetMicroseconds"}
            or type(strip["gpio"]) is not int or strip["gpio"] not in pinout.HEADER
            or any(type(strip[key]) is not int or strip[key] <= 0
                   for key in ("pixels", "maxPixels", "supplyVolts", "resetMicroseconds"))
            or strip["pixels"] > strip["maxPixels"]
            or not isinstance(strip["color"], str) or not wiring.RGB_COLOR.fullmatch(strip["color"])
            or len(strip["bitTimingNanoseconds"]) != 4
            or any(type(value) is not int or value <= 0 for value in strip["bitTimingNanoseconds"])):
        raise ImageError("Invalid WS2815 strip settings")
    fan = config.get("fan")
    if not isinstance(fan, dict) or set(fan) != {"gpio", "tachGpio", "pulsesPerRevolution", "frequencyHz", "inverted", "startupPercent",
            "lowPercent", "mediumPercent", "pollMilliseconds", "staleMilliseconds"}:
        raise ImageError("Invalid fan settings")
    for key in ("gpio", "frequencyHz", "startupPercent", "lowPercent", "mediumPercent", "pollMilliseconds", "staleMilliseconds"):
        if type(fan[key]) is not int or fan[key] < 0:
            raise ImageError("Invalid fan setting: " + key)
    if (fan["gpio"] > MAX_GPIO or not fan["frequencyHz"] or type(fan["inverted"]) is not bool
            or fan["startupPercent"] > MAX_PERCENT or not 0 < fan["lowPercent"] < fan["mediumPercent"] < MAX_PERCENT
            or not 0 < fan["pollMilliseconds"] < fan["staleMilliseconds"]):
        raise ImageError("Invalid fan PWM or mode settings")
    tach, pulses = fan["tachGpio"], fan["pulsesPerRevolution"]
    if tach is not None or pulses is not None:
        if (type(tach) is not int or tach not in pinout.HEADER or tach == fan["gpio"]
                or type(pulses) is not int or pulses < 1):
            raise ImageError("Fan tach needs a separate header GPIO and a positive pulse count per revolution")
    features = config["features"]
    if not isinstance(features, list) or len(features) != len(FEATURE_DEPENDENCIES):
        raise ImageError("Invalid image feature catalog")
    ids = [feature["id"] for feature in features]
    if set(ids) != FEATURE_DEPENDENCIES.keys():
        raise ImageError("Unsupported image feature catalog")
    for feature in features:
        fields = {"id", "label", "description", "requires", "default"}
        targets = wiring.BUTTON_TARGET_FEATURES if feature["id"] == "button" else ()
        alternatives = feature.get("requiresAny", [])
        if (set(feature) != (fields | {"requiresAny"} if targets else fields)
                or not isinstance(alternatives, list) or any(not isinstance(id, str) for id in alternatives)
                or sorted(alternatives) != sorted(targets)
                or not all(isinstance(feature[k], str) and feature[k] for k in ("label", "description"))
                or type(feature["default"]) is not bool or feature["requires"] != FEATURE_DEPENDENCIES[feature["id"]]):
            raise ImageError("Invalid image feature definition")
    return config


def validate_request(value, config):
    if not isinstance(value, dict) or not {"features", "wifi"}.issubset(value) or set(value) - {"features", "wifi", "wiring"}:
        raise ImageError("Use a features list and Wi-Fi settings or null")
    features = value.get("features")
    if (not isinstance(features, list) or not features or any(not isinstance(x, str) for x in features)
            or len(set(features)) != len(features) or set(features) - FEATURE_DEPENDENCIES.keys()):
        raise ImageError("Select at least one supported feature without duplicates")
    for feature in config["features"]:
        if feature["id"] not in features:
            continue
        if not set(feature["requires"]).issubset(features):
            raise ImageError("Select the required features for " + feature["label"])
        if feature.get("requiresAny") and set(feature["requiresAny"]).isdisjoint(features):
            raise ImageError("Select an output for " + feature["label"])
    if ("wifi" in features) != (value["wifi"] is not None):
        raise ImageError("Wi-Fi settings are required only for Wi-Fi images")
    if "wifi" in features:
        wifi = value["wifi"]
        if (not isinstance(wifi, dict) or set(wifi) != {"ssid", "password", "transport"}
                or wifi["transport"] not in ("esp8285", "native")
                or not isinstance(wifi["ssid"], str) or (wifi["password"] is not None and not isinstance(wifi["password"], str))
                or not 1 <= len(wifi["ssid"].encode()) <= SSID_MAX_BYTES
                or len((wifi["password"] or "").encode()) > PASSWORD_MAX_BYTES
                or any(c in wifi["ssid"] + (wifi["password"] or "") for c in ("\r", "\n", "\x00"))):
            raise ImageError("Invalid Wi-Fi settings")
    _, setup = helpers(config)
    runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
    image_wiring(value, config, runtime)
    return {**value, "features": [x["id"] for x in config["features"] if x["id"] in features]}


def image_wiring(request, config, runtime, installed=None):
    features = request["features"]
    transport = request["wifi"]["transport"] if request["wifi"] else config["defaultWifiTransport"]
    max_pixels = config["strip"]["maxPixels"]
    try:
        if "wiring" in request:
            connections = wiring.validate(request["wiring"], transport, runtime, max_pixels, features)
        else:
            connections = wiring.defaults(config, runtime)
            for group, feature in wiring.MODULE_FEATURES.items():
                enabled = feature in features
                previous = (installed or {}).get(group)
                if enabled and previous and previous["enabled"]:
                    connections[group] = previous.copy()
                connections[group]["enabled"] = enabled
            if "button" in features:
                connections["button"] = wiring.button_defaults(config, connections, (installed or {}).get("button"))
            connections = wiring.validate(connections, transport, runtime, max_pixels, features)
    except ValueError as error:
        raise ImageError(str(error)) from None
    if (any(connections[group]["enabled"] != (feature in features) for group, feature in wiring.MODULE_FEATURES.items())
            or ("button" in connections) != ("button" in features)):
        raise ImageError("Wiring must match the selected functions")
    return connections


def private_json(path, value):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as output:
        json.dump(value, output)
        output.write("\n")


def usb_parent(path):
    resolved = path.resolve()
    for parent in (resolved, *resolved.parents):
        if (parent / "idVendor").is_file() and (parent / "idProduct").is_file():
            return parent
    return None


def discover(config, private=False):
    if not sys.platform.startswith("linux"):
        raise ImageError("USB imaging discovery runs on the Linux hub server")
    settings = config["discovery"]
    targets = {}
    mounts = {}
    result = subprocess.run(settings["blockCommand"], capture_output=True, check=True,
                            timeout=config["commandTimeoutSeconds"])
    def volumes(items):
        for item in items:
            if item.get("label") == settings["bootselLabel"]:
                mounts[item["path"]] = next((x for x in item.get("mountpoints", []) if x), None)
            volumes(item.get("children", []))
    volumes(json.loads(result.stdout)["blockdevices"])
    for mode, directory, product in (("runtime", "ttyDirectory", "runtimeProductId"),
                                      ("bootsel", "blockDirectory", "bootselProductId")):
        for entry in Path(settings[directory]).iterdir():
            parent = usb_parent(entry / "device")
            if parent is None or (parent / "idVendor").read_text().strip().lower() != settings["vendorId"] \
                    or (parent / "idProduct").read_text().strip().lower() != settings[product]:
                continue
            serial_file = parent / "serial"
            serial = serial_file.read_text().strip().lower() if serial_file.is_file() else None
            if mode == "runtime" and (serial is None or not re.fullmatch(r"[a-f0-9]{16}", serial)):
                continue
            device = Path(settings["deviceDirectory"]) / entry.name
            if not device.exists() or (mode == "bootsel" and str(device) not in mounts):
                continue
            port = device
            serial_dir = Path(settings["serialDirectory"])
            if mode == "runtime" and serial_dir.exists():
                for candidate in serial_dir.iterdir():
                    if candidate.resolve() == device.resolve():
                        port = candidate
                        break
            identity = serial or parent.name
            target_id = mode + "-" + hashlib.sha256(identity.encode()).hexdigest()
            mount = mounts.get(str(device))
            available = os.access(port, os.R_OK | os.W_OK) if mode == "runtime" else \
                (not mount or os.access(mount, os.W_OK | os.X_OK))
            target = {"id": target_id, "name": "Pico " + identity, "mode": mode,
                      "uniqueId": serial if mode == "runtime" else None,
                      "description": "MicroPython over USB" if mode == "runtime" else
                      "BOOTSEL · runtime identity is checked after firmware returns",
                      "available": available, "unavailableReason": None if available else
                      "Grant the hub user serial access or a writable BOOTSEL mount, then refresh."}
            if private:
                target.update({"port": str(port), "device": str(device), "mount": mount, "usbLocation": parent.name})
            targets[target_id] = target
    return [targets[key] for key in sorted(targets)]


def helpers(config):
    directory = str(ROOT / config["benchScripts"])
    if directory not in sys.path:
        sys.path.insert(0, directory)
    return importlib.import_module("setup_wifi"), importlib.import_module("setup_pico")


def installed_wifi(installed):
    config = installed["config"]
    transport_key = "transport" if installed["configFile"] == WIFI_CONFIG_FILE else "wifi_transport"
    wifi = {"ssid": config.get("wifi_ssid"), "password": config.get("wifi_password"),
            "transport": config.get(transport_key)}
    if (not isinstance(wifi["ssid"], str) or not 1 <= len(wifi["ssid"].encode()) <= SSID_MAX_BYTES
            or not isinstance(wifi["password"], str) or len(wifi["password"].encode()) > PASSWORD_MAX_BYTES
            or wifi["transport"] not in ("native", "esp8285")
            or any(c in wifi["ssid"] + wifi["password"] for c in ("\r", "\n", "\x00"))):
        return None
    return wifi


def installed_state(installed, config):
    wifi = installed_wifi(installed)
    selected = installed["features"]
    if selected is None:
        selected = ["wifi"] if wifi else []
        if wifi and installed["configFile"] == DEVICE_CONFIG_FILE and installed["config"].get("token"):
            selected.append("health")
            if "stream.py" in installed["files"]:
                selected.append("i2c")
    if not isinstance(selected, list) or any(not isinstance(x, str) for x in selected):
        raise ImageError("The installed image manifest is invalid")
    connections = installed["wiring"]["wiring"] if installed.get("wiring") else None
    return {"features": [x["id"] for x in config["features"] if x["id"] in selected],
            "wifi": {"ssid": wifi["ssid"], "transport": wifi["transport"]} if wifi else None,
            **({"wiring": connections} if isinstance(connections, dict) else {})}


def prepare(output, request, config, device_config=None, certificate=None):
    request = validate_request(request, config)
    if request["wifi"] is not None and request["wifi"]["password"] is None:
        raise ImageError("Saved Wi-Fi settings must be read from the selected Pico before preparation")
    wifi, setup = helpers(config)
    module = setup.provisioner()
    output.mkdir(mode=0o700, parents=True)
    image = {"features": request["features"], "installId": uuid.uuid4().hex}
    runtime = json.loads(module.STREAM_SETTINGS.read_text())
    connections = image_wiring(request, config, runtime)
    private_json(output / "wiring.json", {"revision": 0, "wiring": connections})
    private_json(output / "sensor_runtime.json", {k: runtime[k] for k in ("frequencyHz", "timeoutUs")})
    shutil.copyfile(FIRMWARE / "mcp9808.py", output / "mcp9808.py")
    shutil.copyfile(FIRMWARE / "pin_config.py", output / "pin_config.py")
    transport = None
    private_json(output / IMAGE_FILE, image)
    private_json(output / "image_settings.json", {**config["telemetry"], "debug": config["debug"], "strip": config["strip"],
                                                "button": config["button"]})
    shutil.copyfile(FIRMWARE / "main.py", output / "main.py")
    shutil.copyfile(FIRMWARE / "image_status.py", output / "image_status.py")
    if "encoder" in request["features"]:
        shutil.copyfile(FIRMWARE / "rotary_encoder.py", output / "rotary_encoder.py")
    if "ws2815" in request["features"]:
        shutil.copyfile(FIRMWARE / "ws2815.py", output / "ws2815.py")
    if "button" in request["features"]:
        shutil.copyfile(FIRMWARE / "momentary_button.py", output / "momentary_button.py")
    if "fan" in request["features"] or "health" in request["features"]:
        private_json(output / "fan_settings.json", config["fan"])
        shutil.copyfile(FIRMWARE / "fan.py", output / "fan.py")
    if "wifi" in request["features"]:
        runtime = json.loads(module.STREAM_SETTINGS.read_text())
        runtime["maxDataBytes"] = json.loads((module.FIRMWARE.parents[2] / "settings.json").read_text())["i2c"]["maxDataBytes"]
        selected = request["wifi"]
        transport = selected["transport"]
        private_json(output / DEVICE_CONFIG_FILE, {"wifi_ssid": selected["ssid"],
                     "wifi_password": selected["password"], "wifi_transport": selected["transport"],
                     **({"runtime": runtime} if "health" not in request["features"] else {}),
                     **(device_config or {})})
        if selected["transport"] == "esp8285":
            shutil.copyfile(module.ESP_FIRMWARE, output / "esp8285.py")
        if "health" in request["features"]:
            shutil.copyfile(module.FIRMWARE, output / "health.py")
            private_json(output / "stream.json", runtime)
            if "i2c" in request["features"]:
                shutil.copyfile(module.STREAM_FIRMWARE, output / "stream.py")
            if certificate is not None:
                module.private_write(output / "health_ca.der", certificate)
    diagram_config = {**config, "fan": {**config["fan"], "gpio": connections["fan"]["pwm"],
                                      "tachGpio": connections["fan"]["tach"]},
                      "encoder": {key: connections["encoder"][key] for key in config["encoder"]},
                      "strip": {**config["strip"], "gpio": connections["strip"]["data"]}}
    if "button" in connections:
        diagram_config["button"] = connections["button"]
    diagram_runtime = runtime
    sensor = connections["sensor"]
    if "i2c" in image["features"]:
        diagram_runtime = {**runtime, "buses": wiring.logging_buses(runtime, sensor)}
    elif sensor["enabled"]:
        diagram_runtime = {**runtime, "buses": [{"id": sensor["bus"], "sda": sensor["sda"], "scl": sensor["scl"]}]}
    (output / pinout.PINOUT_FILE).write_text(
        pinout.render(diagram_config, diagram_runtime, image["features"], transport), encoding="utf-8")
    for file in output.iterdir():
        file.chmod(0o600)
    return image


class Host:
    """The USB host's concrete imaging operations."""
    def __init__(self, config):
        self.config = config
        self.wifi, self.setup = helpers(config)
        self.env = None
        self.client = None
        self.root = None
        self.console_uid = None

    def stage(self, emit, stage, message):
        emit({"type": "stage", "stage": stage, "message": message, "runtimeTargetId": None})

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
        self.bootstrap(directory)
        old_config = {}
        uid = target["uniqueId"]
        existing = self.wifi.ports()
        if uid:
            self.console_uid = uid
            inspected = self.inspect(target["port"], uid)
            if inspected["uniqueId"] != uid:
                self.console_uid = None
                raise ImageError("Selected USB identity changed; its filesystem was preserved")
            old_config = inspected["config"]
            if request["wifi"] is not None and request["wifi"]["password"] is None:
                saved = installed_wifi(inspected)
                if saved is None or any(saved[key] != request["wifi"][key] for key in ("ssid", "transport")):
                    raise ImageError("Saved Wi-Fi settings changed or are unavailable; reopen the Pico panel")
                request = validate_request({**request, "wifi": saved}, self.config)
            if "wiring" not in request and inspected.get("wiring") is not None:
                previous = installed_state(inspected, self.config).get("wiring")
                if previous is not None:
                    runtime = json.loads(self.setup.provisioner().STREAM_SETTINGS.read_text())
                    request = {**request, "wiring": image_wiring(request, self.config, runtime, previous)}
            existing.pop(uid, None)
        elif request["wifi"] is not None and request["wifi"]["password"] is None:
            raise ImageError("Saved Wi-Fi settings require a Pico running MicroPython")
        if "health" in request["features"]:
            self.authenticate()
            if uid:
                self.credential(uid, old_config)
        self.stage(emit, "firmware", "Downloading and validating MicroPython firmware")
        payload = self.wifi.download(self.wifi.FIRMWARE_URL)
        self.wifi.validate_firmware(payload)
        connected = discover(self.config, private=True)
        bootsel = [x for x in connected if x["mode"] == "bootsel"]
        if target["mode"] == "runtime":
            current = next((x for x in connected if x["id"] == target["id"]), None)
            if current is None:
                raise ImageError("The selected Pico disconnected before BOOTSEL; no firmware was written")
            target = current
            if bootsel:
                raise ImageError("Disconnect other BOOTSEL boards before flashing this runtime Pico")
            self.wifi.enter_bootsel(target["port"], timeout=self.config["returnTimeoutSeconds"])
            self.console_uid = None
            bootsel = [x for x in discover(self.config, private=True) if x["mode"] == "bootsel"]
        if len(bootsel) != 1 or (target["mode"] == "bootsel" and bootsel[0]["id"] != target["id"]):
            raise ImageError("Connect exactly the selected BOOTSEL board; multiple targets cannot be flashed safely")
        volume = self.mount(bootsel[0]["device"], bootsel[0]["mount"])
        self.stage(emit, "flashing", "Writing verified firmware to the selected Pico")
        self.wifi.flash(volume, payload)
        returned_uid, port = self.wifi.returning_port(existing, timeout=self.config["returnTimeoutSeconds"])
        if uid is not None and returned_uid != uid:
            raise ImageError("Returning USB identity did not match; its console and filesystem were preserved")
        if target["mode"] == "bootsel":
            returned = next((x for x in discover(self.config, private=True) if x["uniqueId"] == returned_uid), None)
            if returned is None or returned["usbLocation"] != target["usbLocation"]:
                raise ImageError("The runtime Pico returned on a different USB connection; its filesystem was preserved")
        self.console_uid = returned_uid
        actual = self.inspect(port, returned_uid)
        if actual["uniqueId"] != returned_uid:
            self.console_uid = None
            raise ImageError("Returning Pico identity did not match; its filesystem was preserved")
        uid = returned_uid
        emit({"type": "stage", "stage": "returned", "message": "Selected Pico returned with its runtime identity",
              "runtimeTargetId": "runtime-" + hashlib.sha256(uid.encode()).hexdigest()})
        installed = old_config if target["mode"] == "runtime" else actual["config"]
        device_config = self.credential(uid, installed) if "health" in request["features"] else None
        output = directory / "prepared"
        image = prepare(output, request, self.config, device_config, self.root)
        self.stage(emit, "installing", "Erasing the selected filesystem and installing startup functions")
        self.usb(port, "resume", "exec", "import vfs,rp2; vfs.umount('/'); bdev=rp2.Flash(); "
                 "vfs.VfsLfs2.mkfs(bdev,progsize=256); vfs.mount(vfs.VfsLfs2(bdev,progsize=256),'/')")
        for file in sorted(output.iterdir(), key=lambda file: file.name == "main.py"):
            if file.name == pinout.PINOUT_FILE:
                continue
            self.usb(port, "resume", "fs", "cp", str(file), ":" + file.name)
        self.stage(emit, "testing", "Restarting the Pico and confirming the installed software over USB")
        self.usb(port, "resume", "reset")
        self.console_uid = None
        self.verify(port, uid, image, emit)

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
        import serial
        features = image["features"]
        for feature in features:
            emit({"type": "check", "check": {"feature": feature, "status": "running",
                  "message": "Waiting for the installed software to start", "evidence": None}})
        deadline = time.monotonic() + self.config["verificationSeconds"]
        buffer = b""
        with contextlib.ExitStack() as connections:
            connection = None
            while time.monotonic() < deadline:
                try:
                    if connection is None:
                        connection = connections.enter_context(serial.Serial(port, self.config["telemetry"]["baud"],
                            timeout=self.config["pollMilliseconds"] / 1000))
                    buffer += connection.read(connection.in_waiting or 1)
                except OSError:
                    connections.close()
                    connection = None
                    buffer = b""
                    time.sleep(self.config["pollMilliseconds"] / 1000)
                    continue
                if len(buffer) > self.config["maxOutputBytes"]:
                    raise ImageError("USB output exceeded its configured limit")
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    line = line.strip()
                    if not line.startswith(MARKER):
                        continue
                    try:
                        status = json.loads(line[len(MARKER):])
                    except ValueError:
                        continue
                    if not isinstance(status, dict) or status.get("installId") != image["installId"]:
                        continue
                    if status.get("uniqueId") != uid or status.get("features") != features:
                        raise ImageError("The running image identity or selected software did not match")
                    boot_id = status.get("bootId")
                    if not isinstance(boot_id, str) or not re.fullmatch(r"[a-f0-9]{32}", boot_id):
                        raise ImageError("The installed image reported an invalid boot ID")
                    for feature in features:
                        emit({"type": "check", "check": {"feature": feature, "status": "passed",
                              "message": "Confirmed in the running image", "evidence": {"bootId": boot_id}}})
                    return
        raise ImageError("The installed software did not confirm startup over USB before the deadline")


@contextlib.contextmanager
def usb_lock(config):
    lock_path = ROOT / config["lockFile"]
    lock_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with os.fdopen(os.open(lock_path, os.O_WRONLY | os.O_CREAT, 0o600), "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ImageError("Another USB imaging operation is active on this host") from None
        yield


def inspect_state(target_id, config, host=None):
    with usb_lock(config):
        target = next((x for x in discover(config, private=True) if x["id"] == target_id), None)
        if target is None:
            raise ImageError("The selected Pico is no longer connected")
        if target["mode"] == "bootsel" or not target["available"]:
            return {"features": [], "wifi": None}
        directory = ROOT / config["runDirectory"]
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        host = host or Host(config)
        with tempfile.TemporaryDirectory(dir=directory) as temporary:
            host.bootstrap(Path(temporary))
            try:
                installed = host.inspect(target["port"], target["uniqueId"])
                if installed["uniqueId"] != target["uniqueId"]:
                    raise ImageError("Selected USB identity changed; refresh the USB inventory")
                return installed_state(installed, config)
            finally:
                connected = host.wifi.ports().get(target["uniqueId"])
                if connected:
                    host.usb(host.wifi.stable_port(target["uniqueId"], connected), "resume", "reset")


def configure(target_id, value, config, host=None):
    """Save wiring on one runtime Pico while preserving its imaged functions and files."""
    with usb_lock(config):
        target = next((item for item in discover(config, private=True) if item["id"] == target_id), None)
        if target is None or target["mode"] != "runtime" or not target["available"]:
            raise ImageError("Select an accessible USB runtime Pico")
        directory = ROOT / config["runDirectory"]
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        host = host or Host(config)
        with tempfile.TemporaryDirectory(dir=directory) as temporary:
            host.bootstrap(Path(temporary))
            try:
                installed = host.inspect(target["port"], target["uniqueId"])
                if installed["uniqueId"] != target["uniqueId"]:
                    raise ImageError("Selected USB identity changed; refresh the inventory")
                state = installed_state(installed, config)
                if "wiring" not in state:
                    raise ImageError("Image this Pico with the current firmware before configuring connections")
                _, setup = helpers(config)
                runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
                wifi = state["wifi"]
                features = installed["features"]
                try:
                    desired = wiring.validate(value, wifi["transport"] if wifi else config["defaultWifiTransport"],
                                              runtime, config["strip"]["maxPixels"], features)
                except ValueError as error:
                    raise ImageError(str(error)) from None
                if (any(desired[group]["enabled"] and feature not in features for group, feature in wiring.MODULE_FEATURES.items())
                        or ("button" in desired and "button" not in features)):
                    raise ImageError("Configure only functions imaged on this Pico")
                saved = {"revision": 0, "wiring": desired}
                install_id = uuid.uuid4().hex
                host.usb(target["port"], "resume", "exec", f"""import json,os
image=json.load(open({IMAGE_FILE!r}))
if image['features'] != {features!r}: raise ValueError('Installed features changed')
image['installId']={install_id!r}
wiring=json.loads({json.dumps(saved)!r})
with open('wiring.json.new','w') as output: json.dump(wiring,output); output.flush()
with open('image.json.new','w') as output: json.dump(image,output); output.flush()
os.rename('wiring.json.new','wiring.json')
os.rename('image.json.new','image.json')
os.sync()
""")
                checked = host.inspect(target["port"], target["uniqueId"])
                if checked["uniqueId"] != installed["uniqueId"] or checked["features"] != features or checked["wiring"] != saved:
                    raise ImageError("The Pico did not confirm its saved wiring")
                return installed_state(checked, config)
            finally:
                connected = host.wifi.ports().get(target["uniqueId"])
                if connected:
                    host.usb(host.wifi.stable_port(target["uniqueId"], connected), "resume", "reset")


def execute(target_id, request, config, emit, host=None):
    request = validate_request(request, config)
    with usb_lock(config):
        _execute_locked(target_id, request, config, emit, host)


def _execute_locked(target_id, request, config, emit, host):
    targets = discover(config, private=True)
    target = next((x for x in targets if x["id"] == target_id), None)
    if target is None:
        raise ImageError("The selected Pico is no longer connected")
    if not target["available"]:
        raise ImageError(target["unavailableReason"])
    if len([x for x in targets if x["mode"] == "bootsel"]) > 1:
        raise ImageError("Disconnect other BOOTSEL boards before imaging")
    directory = ROOT / config["runDirectory"] / uuid.uuid4().hex
    directory.mkdir(parents=True, mode=0o700)
    host = host or Host(config)
    try:
        host.reimage(target, request, directory, emit)
    except Exception:
        if host.console_uid:
            try:
                connected = host.wifi.ports().get(host.console_uid)
                if connected:
                    host.usb(host.wifi.stable_port(host.console_uid, connected), "resume", "reset")
            except Exception:
                pass
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("catalog", "discover", "state", "configure", "prepare", "flash", "hardware", "pinout"))
    parser.add_argument("--config", type=Path, default=CONFIG_FILE)
    parser.add_argument("--target")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args(argv)
    def emit(value):
        print(json.dumps(value, allow_nan=False), flush=True)
    try:
        if args.action == "hardware":
            print(pinout.render())
            return 0
        config = load_config(args.config)
        if args.action == "pinout":
            _, setup = helpers(config)
            print(pinout.render(config, json.loads(setup.provisioner().STREAM_SETTINGS.read_text())))
        elif args.action == "catalog":
            emit({"features": config["features"], "defaultWifiTransport": config["defaultWifiTransport"]})
        elif args.action == "discover":
            emit({"targets": discover(config)})
        elif args.action == "state":
            if not args.target:
                raise ImageError("Select a Pico target")
            emit(inspect_state(args.target, config))
        else:
            raw = sys.stdin.buffer.read(config["maxRequestBytes"] + 1)
            if len(raw) > config["maxRequestBytes"]:
                raise ImageError("Image request exceeded its configured size limit")
            if args.action == "configure":
                if not args.target:
                    raise ImageError("Select a Pico target")
                emit(configure(args.target, json.loads(raw), config))
                return 0
            request = validate_request(json.loads(raw), config)
            if args.action == "prepare":
                if args.output is None or args.output.exists():
                    raise ImageError("Select a new output directory")
                emit({"features": prepare(args.output, request, config)["features"]})
            else:
                if not args.target:
                    raise ImageError("Select a Pico target")
                execute(args.target, request, config, emit)
                emit({"type": "result", "status": "passed", "message": "The Pico started with all selected software"})
        return 0
    except Exception as error:
        message = str(error) if isinstance(error, ImageError) else "Imaging failed; check USB access, trusted firmware, TLS, and host dependencies"
        if args.action == "flash":
            emit({"type": "result", "status": "failed", "message": message})
        else:
            print(json.dumps({"error": message}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
