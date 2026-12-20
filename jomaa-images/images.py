#!/usr/bin/env python3
"""Discover USB Picos and prepare, flash and verify selected image functions."""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import importlib
import ipaddress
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
REQUIRED_FEATURES = {"health", "wifi", "ota"}
MAX_PERCENT = 100
MAX_GPIO = 28
SSID_MAX_BYTES = 32
PASSWORD_MAX_BYTES = 64
DEVICE_CONFIG_FILE = "device_config.json"
WIFI_CONFIG_FILE = "wifi_config.json"
IMAGE_FILE = "image.json"


def feature_ids(config):
    return {feature["id"] for feature in config["features"]}


class ImageError(ValueError):
    """An error whose message is safe for the imaging panel."""


def load_config(path=CONFIG_FILE):
    config = json.loads(Path(path).read_text())
    for key in ("commandTimeoutSeconds", "inspectionTimeoutSeconds", "flashTimeoutSeconds", "verificationSeconds", "usbTimeoutSeconds",
                "returnTimeoutSeconds", "pollMilliseconds", "historyLimit", "maxOutputBytes",
                "maxRequestBytes", "healthReports", "healthIntervalSeconds"):
        if type(config.get(key)) is not int or config[key] <= 0:
            raise ImageError("Invalid imaging setting: " + key)
    if config["healthReports"] < 3 or not 15 <= config["healthIntervalSeconds"] <= 3600:
        raise ImageError("Invalid health verification settings")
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
    sensor = config.get("sensor")
    if not isinstance(sensor, dict) or set(sensor) != {"bus", "address"} or type(sensor["bus"]) is not int or sensor["bus"] not in (0, 1) or type(sensor["address"]) is not int or not 0x18 <= sensor["address"] <= 0x1f:
        raise ImageError("Invalid MCP9808 defaults")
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
    ota = config.get("ota")
    ota_keys = {"chunkBytes", "maxFileBytes", "maxBundleBytes", "maxFiles", "downloadSeconds", "bootConfirmationMilliseconds", "verificationSeconds", "pollMilliseconds", "historyLimit"}
    if not isinstance(ota, dict) or set(ota) != ota_keys or any(type(value) is not int or value <= 0 for value in ota.values()):
        raise ImageError("Invalid OTA settings")
    if ota["chunkBytes"] > ota["maxFileBytes"] or ota["maxFileBytes"] > ota["maxBundleBytes"]:
        raise ImageError("Invalid OTA byte limits")
    features = config["features"]
    if not isinstance(features, list) or len(features) != len({item["id"] for item in features}):
        raise ImageError("Invalid image feature catalog")
    ids = [feature["id"] for feature in features]
    if not REQUIRED_FEATURES.issubset(ids) or any(not re.fullmatch(r"[a-z][a-z0-9_-]*", name) for name in ids):
        raise ImageError("Unsupported image feature catalog")
    for feature in features:
        if (set(feature) != {"id", "label", "description", "requires", "default"}
                or not all(isinstance(feature[k], str) and feature[k] for k in ("label", "description"))
                or type(feature["default"]) is not bool or not isinstance(feature["requires"], list) or any(name not in ids for name in feature["requires"])):
            raise ImageError("Invalid image feature definition")
    catalog = config["moduleRuntime"]["catalog"]
    if {item["id"] for item in catalog} != set(ids) or len(catalog) != len(ids): raise ImageError("Module catalog must match feature definitions")
    for item in catalog:
        if set(item) != {"id", "entry", "resources", "config"} or not isinstance(item["resources"], list): raise ImageError("Invalid module definition")
        if any(not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_]+\.py", name) for name in [item["entry"], *item["resources"]]): raise ImageError("Invalid module filename")
        if item["config"] is not None and not isinstance(item["config"], dict): raise ImageError("Invalid module defaults")
    for key in ("maxPendingRequests", "maxErrorCharacters", "workerStackBytes"):
        if type(config["moduleRuntime"][key]) is not int or config["moduleRuntime"][key] <= 0: raise ImageError("Invalid module limit")
    return config


def validate_request(value, config):
    if not isinstance(value, dict) or not {"features", "wifi"}.issubset(value) or set(value) - {"features", "wifi", "wiring"}:
        raise ImageError("Use a features list and Wi-Fi settings")
    features = value.get("features")
    if (not isinstance(features, list) or any(not isinstance(x, str) for x in features)
            or len(set(features)) != len(features) or set(features) - feature_ids(config)):
        raise ImageError("Select supported features without duplicates")
    features = list(set(features) | REQUIRED_FEATURES)
    for feature in config["features"]:
        if feature["id"] in features and not set(feature["requires"]).issubset(features):
            raise ImageError("Select the required features for " + feature["label"])
    if ("wifi" in features) != (value["wifi"] is not None):
        raise ImageError("Wi-Fi settings are required for every Pico image")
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
    supplied = value.get("wiring")
    if supplied is not None:
        try:
            wiring.validate(supplied, value["wifi"]["transport"] if value["wifi"] else None, runtime)
        except ValueError as error:
            raise ImageError(str(error)) from None
        if supplied["sensor"]["enabled"] and "mcp9808" not in features or supplied["fan"]["enabled"] and "fan" not in features:
            raise ImageError("Wiring must match the selected functions")
    if "fan" in features:
        for pin in ((supplied["fan"]["pwm"], supplied["fan"]["tach"]) if supplied else (config["fan"]["gpio"], config["fan"]["tachGpio"])):
            if pin is None:
                continue
            if value["wifi"]["transport"] == "esp8285" and pin in (runtime["espUart"]["tx"], runtime["espUart"]["rx"]):
                raise ImageError("Fan GPIO overlaps the ESP8285 radio")
            if "i2c" in features and any(pin in (bus["sda"], bus["scl"]) for bus in runtime["buses"]):
                raise ImageError("Fan GPIO overlaps an I²C pin")
    return {**value, "features": [x["id"] for x in config["features"] if x["id"] in features]}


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
    return {"features": [x["id"] for x in config["features"] if x["id"] in selected],
            "wifi": {"ssid": wifi["ssid"], "transport": wifi["transport"]} if wifi else None,
            **({"wiring": installed["wiring"]["wiring"]} if installed.get("wiring") else {})}


def application_files(features, connections, config, install_id, transport):
    _, setup = helpers(config)
    module = setup.provisioner()
    runtime = json.loads(module.STREAM_SETTINGS.read_text())
    hub_settings = json.loads((module.FIRMWARE.parents[2] / "settings.json").read_text())
    runtime["maxDataBytes"] = hub_settings["i2c"]["maxDataBytes"]
    sources = {"wifi.py": module.FIRMWARE, "esp8285.py": module.ESP_FIRMWARE, "stream.py": module.STREAM_FIRMWARE}
    capture_runtime = json.loads(json.dumps(runtime))
    if connections["sensor"]["enabled"]:
        for bus in capture_runtime["buses"]:
            if bus["id"] == connections["sensor"]["bus"]:
                bus["sda"], bus["scl"] = connections["sensor"]["sda"], connections["sensor"]["scl"]
    profiles = {"wifi": dict(runtime), "i2c": capture_runtime, "temperature": dict(config["telemetry"]),
        "health": {"intervalSeconds": config["healthIntervalSeconds"], "lowHeapBytes": runtime["lowHeapBytes"]},
        "ota": dict(config["ota"]),
        "fan": {**config["fan"], **connections["fan"]},
        "mcp9808": {**connections["sensor"], **{key: runtime[key] for key in ("frequencyHz", "timeoutUs")},
            "sampleMilliseconds": config["telemetry"]["sampleMilliseconds"]}}
    profiles["fan"].pop("gpio")
    profiles["fan"].pop("tachGpio")
    catalog = {entry["id"]: entry for entry in config["moduleRuntime"]["catalog"]}
    files = {name: (FIRMWARE / name).read_bytes() for name in ("image_status.py", "module_runtime.py", "module_update.py", "ota.py")}
    files["app.py"] = (FIRMWARE / "main.py").read_bytes()
    modules = {}
    for name in features:
        definition = catalog[name]
        package = [definition["entry"], *definition["resources"]]
        if name == "wifi" and transport == "native": package.remove("esp8285.py")
        digest = hashlib.sha256()
        for filename in package:
            data = (sources[filename] if filename in sources else FIRMWARE / filename).read_bytes()
            files[filename] = data
            digest.update(filename.encode() + data)
        modules[name] = {"directory": None, "version": digest.hexdigest(), "enabled": True,
            "revision": 0, "config": {"retrySeconds": runtime["retrySeconds"], "retryMaxSeconds": runtime["retryMaxSeconds"],
                **(definition["config"] if definition["config"] is not None else profiles[name])}}
    values = {"image.json": {"features": features, "installId": install_id}, "wiring.json": {"revision": 0, "wiring": connections},
        "image_settings.json": config["telemetry"], "ota_settings.json": config["ota"],
        "modules.json": {"modules": modules}, "module_settings.json": {"catalog": catalog,
            "maxPendingRequests": config["moduleRuntime"]["maxPendingRequests"], "maxErrorCharacters": config["moduleRuntime"]["maxErrorCharacters"],
            "retrySeconds": runtime["retrySeconds"], "retryMaxSeconds": runtime["retryMaxSeconds"],
            "pollMilliseconds": runtime["idleMilliseconds"], "reportMilliseconds": config["telemetry"]["sampleMilliseconds"],
            "activationMilliseconds": config["ota"]["bootConfirmationMilliseconds"], "consoleResumeMilliseconds": config["pollMilliseconds"], "maxModuleDataBytes": config["moduleRuntime"]["maxModuleDataBytes"], "maxMessageBytes": config["moduleRuntime"]["maxReportBytes"], "workerStackBytes": config["moduleRuntime"]["workerStackBytes"], "dataDirectory": config["moduleRuntime"]["dataDirectory"]}}
    for name, value in values.items(): files[name] = (json.dumps(value) + "\n").encode()

    return files, runtime


def bundle(value, config, install_id, transport):
    if not isinstance(value, dict) or set(value) != {"features", "wiring", "module"} or not isinstance(value["features"], list):
        raise ImageError("Use image features and wiring")
    features = value["features"]
    if any(not isinstance(feature, str) for feature in features) or len(set(features)) != len(features) or set(features) - feature_ids(config) or not {"health", "wifi", "ota"}.issubset(features):
        raise ImageError("OTA images require supported functions, health, Wi-Fi and OTA")
    for feature in config["features"]:
        if feature["id"] in features and not set(feature["requires"]).issubset(features):
            raise ImageError("Select the required image functions")
    _, setup = helpers(config)
    runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
    connections = wiring.validate(value["wiring"], transport, runtime)
    if connections["sensor"]["enabled"] and "mcp9808" not in features or connections["fan"]["enabled"] and "fan" not in features:
        raise ImageError("Wiring requires its imaged functions")
    if "i2c" in features and connections["fan"]["enabled"] and any(pin in (bus["sda"], bus["scl"]) for pin in (connections["fan"]["pwm"], connections["fan"]["tach"]) if pin is not None for bus in runtime["buses"]):
        raise ImageError("PWM or tach overlaps an imaged I²C bus")
    ordered = [feature["id"] for feature in config["features"] if feature["id"] in features]
    files, _ = application_files(ordered, connections, config, install_id, transport)
    target = value["module"]
    if target is not None:
        if target not in feature_ids(config): raise ImageError("Select a supported module")
        profiles, _ = application_files([target], connections, config, install_id, transport)
        descriptor = json.loads(profiles["modules.json"])["modules"][target]
        descriptor["id"] = target
        definition = next(item for item in config["moduleRuntime"]["catalog"] if item["id"] == target)
        names = [definition["entry"], *definition["resources"]]
        if transport == "native" and target == "wifi": names.remove("esp8285.py")
        files = {name: profiles[name] for name in names}
        files["module.json"] = (json.dumps(descriptor) + "\n").encode()
    return {"files": [{"name": name, "data": data.hex()} for name, data in sorted(files.items())]}



def prepare(output, request, config, device_config=None, certificate=None):
    request = validate_request(request, config)
    if request["wifi"] is not None and request["wifi"]["password"] is None:
        raise ImageError("Saved Wi-Fi settings must be read from the selected Pico before preparation")
    wifi, setup = helpers(config)
    module = setup.provisioner()
    output.mkdir(mode=0o700, parents=True)
    image = {"features": request["features"], "installId": uuid.uuid4().hex}
    runtime = json.loads(module.STREAM_SETTINGS.read_text())
    connections = request.get("wiring") or wiring.defaults(config, runtime)
    connections["sensor"]["enabled"] = "mcp9808" in request["features"] and connections["sensor"]["enabled"]
    connections["fan"]["enabled"] = "fan" in request["features"] and connections["fan"]["enabled"]
    try:
        wiring.validate(connections, request["wifi"]["transport"] if request["wifi"] else None, runtime)
    except ValueError as error:
        raise ImageError(str(error)) from None
    private_json(output / "wiring.json", {"revision": 0, "wiring": connections})
    transport = request["wifi"]["transport"]
    private_json(output / IMAGE_FILE, image)
    private_json(output / "image_settings.json", config["telemetry"])
    shutil.copyfile(FIRMWARE / "boot_main.py", output / "main.py")
    shutil.copyfile(FIRMWARE / "image_boot.py", output / "image_boot.py")
    private_json(output / "image_boot.json", {"active": ".", "previous": None, "pending": False, "attempted": False, "transfer": None, "failure": None, "imageId": None, "diagnostic": None})
    private_json(output / "ota_boot_settings.json", {key: config["ota"][key] for key in ("bootConfirmationMilliseconds", "chunkBytes")})
    application, runtime = application_files(image["features"], connections, config, image["installId"], transport)
    for name, data in application.items():
        (output / name).write_bytes(data)
    shutil.copyfile(FIRMWARE / "image_status.py", output / "image_status.py")

    if "wifi" in request["features"]:
        runtime = json.loads(module.STREAM_SETTINGS.read_text())
        hub_settings = json.loads((module.FIRMWARE.parents[2] / "settings.json").read_text())
        runtime["maxDataBytes"] = hub_settings["i2c"]["maxDataBytes"]
        selected = request["wifi"]
        transport = selected["transport"]
        private_json(output / DEVICE_CONFIG_FILE, {"wifi_ssid": selected["ssid"],
                     "wifi_password": selected["password"], "wifi_transport": selected["transport"],
                     **({"runtime": runtime} if "health" not in request["features"] else {}),
                     **(device_config or {})})
        if certificate is not None:
            module.private_write(output / "health_ca.der", certificate)
    diagram_config = {**config, "sensor": {"bus": connections["sensor"]["bus"], "address": connections["sensor"]["address"]}, "fan": {**config["fan"], "gpio": connections["fan"]["pwm"],
                                      "tachGpio": connections["fan"]["tach"]}}
    diagram_runtime = runtime
    if "mcp9808" in image["features"]:
        sensor = connections["sensor"]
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
        self.console_port = None
        self.console_uid = None

    def stage(self, emit, stage, message):
        emit({"type": "stage", "stage": stage, "message": message, "runtimeTargetId": None})

    def bootstrap(self, directory):
        self.env = self.wifi.install_tools(directory / "tools")

    def usb(self, port, *args, timeout=None):
        result = subprocess.run([sys.executable, "-m", "mpremote", "connect", port, *args],
                                env=self.env, capture_output=True, timeout=timeout or self.config["usbTimeoutSeconds"])
        if result.returncode:
            raise ImageError("USB operation failed; check board access and console responsiveness")
        return result.stdout

    def inspect(self, port):
        output = self.usb(port, "resume", "exec", f"""import machine,binascii,json,os
files=os.listdir("/")
config_file={DEVICE_CONFIG_FILE!r} if {DEVICE_CONFIG_FILE!r} in files else {WIFI_CONFIG_FILE!r} if {WIFI_CONFIG_FILE!r} in files else None
c=json.load(open("/"+config_file)) if config_file else {{}}
boot=json.load(open('/image_boot.json')) if 'image_boot.json' in files else None
active=boot['active'] if boot else '.'
base="/" if active=="." else "/"+active
app_files=os.listdir(base)
image=json.load(open(base+'/'+{IMAGE_FILE!r})) if {IMAGE_FILE!r} in app_files else None
features=image['features'] if image else None
print('JOMAA_IMAGE:'+json.dumps({{'uniqueId':binascii.hexlify(machine.unique_id()).decode(),'config':c,'configFile':config_file,'features':features,'files':app_files,'boot':boot,'installId':image['installId'] if image else None,'wiring':json.load(open(base+'/wiring.json')) if 'wiring.json' in app_files else None,'modules':json.load(open(base+'/modules.json')) if 'modules.json' in app_files else None}}))
""")
        for line in output.splitlines():
            if line.startswith(MARKER):
                value = json.loads(line[len(MARKER):])
                if "config" in value:
                    return value
        raise ImageError("The selected board did not return its USB identity")

    def observe_configuration(self, port, uid, install_id, features, connections):
        import serial
        deadline = time.monotonic() + self.config["usbTimeoutSeconds"]
        buffer = b""
        with serial.Serial(port, self.config["telemetry"]["baud"], timeout=self.config["pollMilliseconds"] / 1000) as console:
            while time.monotonic() < deadline:
                buffer += console.read(console.in_waiting or 1)
                if len(buffer) > self.config["maxOutputBytes"]:
                    raise ImageError("Pico startup observations exceeded the output limit")
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    if not line.strip().startswith(MARKER):
                        continue
                    try:
                        report = json.loads(line.strip()[len(MARKER):])
                    except ValueError:
                        continue
                    if report.get("installId") != install_id:
                        continue
                    if report.get("uniqueId") != uid or report.get("features") != features:
                        raise ImageError("Pico startup identity or functions changed")
                    if report.get("wiring") == connections and wiring.hardware_matches(connections, report.get("hardware"), self.config):
                        return report["hardware"]
        raise ImageError("The Pico did not confirm its configured hardware after restart")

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
        self.module_versions = {}
        uid = target["uniqueId"]
        existing = self.wifi.ports()
        if uid:
            inspected = self.inspect(target["port"])
            if inspected["uniqueId"] != uid:
                raise ImageError("Selected USB identity changed; its filesystem was preserved")
            self.console_port = target["port"]
            self.console_uid = uid
            old_config = inspected["config"]
            if request.get("wiring") is None and inspected.get("wiring"):
                retained = json.loads(json.dumps(inspected["wiring"]["wiring"]))
                retained["sensor"]["enabled"] = retained["sensor"]["enabled"] and "mcp9808" in request["features"]
                retained["fan"]["enabled"] = retained["fan"]["enabled"] and "fan" in request["features"]
                request = {**request, "wiring": retained}
            if request["wifi"] is not None and request["wifi"]["password"] is None:
                saved = installed_wifi(inspected)
                if saved is None or any(saved[key] != request["wifi"][key] for key in ("ssid", "transport")):
                    raise ImageError("Saved Wi-Fi settings changed or are unavailable; reopen the Pico panel")
                request = validate_request({**request, "wifi": saved}, self.config)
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
            self.console_port = None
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
        actual = self.inspect(port)
        if actual["uniqueId"] != returned_uid:
            raise ImageError("Returning Pico identity did not match; its filesystem was preserved")
        uid = returned_uid
        self.console_port = port
        self.console_uid = uid
        emit({"type": "stage", "stage": "returned", "message": "Selected Pico returned with its runtime identity",
              "runtimeTargetId": "runtime-" + hashlib.sha256(uid.encode()).hexdigest()})
        installed = old_config if target["mode"] == "runtime" else actual["config"]
        device_config = self.credential(uid, installed) if "health" in request["features"] else None
        output = directory / "prepared"
        image = prepare(output, request, self.config, device_config, self.root)
        self.module_versions = {name: spec["version"] for name, spec in json.loads((output/"modules.json").read_text())["modules"].items()}
        self.stage(emit, "installing", "Erasing the selected filesystem and installing startup functions")
        self.usb(port, "resume", "exec", "import vfs,rp2; vfs.umount('/'); bdev=rp2.Flash(); "
                 "vfs.VfsLfs2.mkfs(bdev,progsize=256); vfs.mount(vfs.VfsLfs2(bdev,progsize=256),'/')")
        for file in sorted(output.iterdir(), key=lambda file: file.name == "main.py"):
            if file.name == pinout.PINOUT_FILE:
                continue
            self.usb(port, "resume", "fs", "cp", str(file), ":" + file.name)
        self.stage(emit, "testing", "Restarting the installed image and observing its functions")
        baseline = self.baseline(device_config["id"]) if device_config else None
        self.usb(port, "resume", "reset")
        self.console_port = None
        self.verify(port, uid, image, request, baseline, emit)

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

    def baseline(self, device_id):
        path = "/api/devices/" + device_id
        logs = self.client.request(path + "/logs")["logs"]
        captures = self.client.request(path + "/i2c")["logs"]
        return {"id": device_id, "health": max((x["id"] for x in logs), default=0),
                "captures": {(x["bootId"], x["bus"]): x["sequence"] for x in captures}}

    def verify(self, port, uid, image, request, baseline, emit):
        import serial
        remaining = set(request["features"])
        for feature in request["features"]:
            emit({"type": "check", "check": {"feature": feature, "status": "running", "message": "Waiting for observations after reset", "evidence": None}})
        deadline = time.monotonic() + self.config["verificationSeconds"]
        buffer = b""
        observed = None
        last_hub_poll = 0
        def passed(feature, message, evidence):
            if feature in remaining:
                remaining.remove(feature)
                emit({"type": "check", "check": {"feature": feature, "status": "passed", "message": message, "evidence": evidence}})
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
                    raise ImageError("USB observation exceeded its configured output limit")
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    if not line.strip().startswith(MARKER):
                        continue
                    try:
                        status = json.loads(line.strip()[len(MARKER):])
                    except ValueError:
                        continue
                    if status.get("installId") != image["installId"]:
                        continue
                    if status.get("uniqueId") != uid or status.get("features") != image["features"]:
                        raise ImageError("The running image identity or selected functionality did not match")
                    if observed is not None and observed["bootId"] != status["bootId"]:
                        raise ImageError("The installed image restarted during verification")
                    observed = status
                    if "wifi" in remaining:
                        try:
                            ip = ipaddress.ip_address(status.get("ip", ""))
                            if not ip.is_unspecified and not ip.is_loopback:
                                passed("wifi", "The selected radio connected after reset", {"transport": request["wifi"]["transport"], "ip": str(ip)})
                        except ValueError:
                            pass
                    if "ota" in remaining and baseline:
                        image_state = self.client.request("/api/devices/" + baseline["id"] + "/image")
                        current = image_state.get("current") or {}
                        if image_state.get("supported") and current.get("installId") == image["installId"] and current.get("bootId") == observed["bootId"]:
                            passed("ota", "The installed OTA agent reported this boot", {"installId": image["installId"], "bootId": observed["bootId"]})
                    for name in ("fan", "mcp9808"):
                        key = "fan" if name == "fan" else "sensor"
                        if name not in remaining or request.get("wiring", {}).get(key, {}).get("enabled", True): continue
                        module = next((item for item in status.get("modules", []) if item["id"] == name), None)
                        if module and module["ready"] and module["version"] == getattr(self, "module_versions", {}).get(name):
                            passed(name, "Module installed; hardware is not configured", {"moduleVersion":module["version"],"state":module["state"]})
                    external = status.get("mcp9808")
                    if "mcp9808" in remaining and type(external) in (int, float) and math.isfinite(external):
                        passed("mcp9808", "An MCP9808 temperature sample arrived after reset", {"celsius": external})
                    temperature = status.get("celsius")
                    if "temperature" in remaining and type(temperature) in (int, float) and math.isfinite(temperature):
                        passed("temperature", "A temperature sample arrived from the installed image", {"celsius": temperature})
                now = time.monotonic()
                if observed is not None and baseline and now - last_hub_poll >= self.config["pollMilliseconds"] / 1000:
                    last_hub_poll = now
                    path = "/api/devices/" + baseline["id"]
                    if "health" in remaining:
                        logs = self.client.request(path + "/logs")["logs"]
                        reports = {x["heartbeat"]["sequence"] for x in logs if x["id"] > baseline["health"]
                                   and x["heartbeat"]["bootId"] == observed["bootId"]
                                   and x["heartbeat"].get("ip") not in (None, "", "0.0.0.0")
                                   and x["heartbeat"].get("freeHeapBytes", 0) > 0}
                        if len(reports) >= self.config["healthReports"]:
                            device = self.client.request(path)["device"]
                            if device["status"] == "revoked":
                                raise ImageError("The device credential was revoked during verification")
                            if device["status"] in ("online", "degraded") and (device.get("latest") or {}).get("bootId") == observed["bootId"]:
                                passed("health", "New heartbeats from one boot persisted in the hub", {"deviceId": baseline["id"], "bootId": observed["bootId"], "reports": len(reports)})
                    if "i2c" in remaining:
                        captures = self.client.request(path + "/i2c")["logs"]
                        capture = next((x for x in captures if x["bootId"] == observed["bootId"] and
                                        x["sequence"] > baseline["captures"].get((x["bootId"], x["bus"]), -1)), None)
                        if capture and capture["dropped"] == 0:
                            passed("i2c", "Raw bytes persisted" if capture["data"] else "Capture persisted; no responding I²C devices", {"deviceId": baseline["id"], "bootId": capture["bootId"], "sequence": capture["sequence"], "bytes": len(capture["data"]) // 2, "dropped": capture["dropped"]})
                    if "fan" in remaining:
                        pwm = observed.get("fan") or {}
                        if pwm.get("appliedRevision") is not None:
                            fan = self.client.request(path + "/fan")["fan"]
                            report = fan["report"]
                            profile = {**self.config["fan"], **({"gpio": request["wiring"]["fan"]["pwm"], "tachGpio": request["wiring"]["fan"]["tach"]} if "wiring" in request else {})}
                            tach = report.get("tach", {})
                            if profile["tachGpio"] is not None and (
                                    tach.get("gpio") != profile["tachGpio"]
                                    or tach.get("pulsesPerRevolution") != profile["pulsesPerRevolution"]
                                    or fan.get("rpm") is None):
                                continue
                            if (fan["available"] and not fan["pending"]
                                    and report["bootId"] == observed["bootId"]
                                    and report["installId"] == image["installId"]
                                    and pwm["gpio"] == profile["gpio"]
                                    and pwm["inverted"] == profile["inverted"]
                                    and all(pwm[key] == report[key] for key in
                                        ("gpio", "frequencyHz", "inverted", "percentCurrent", "appliedRevision"))):
                                passed("fan", "PWM peripheral readback and hub command acknowledgment matched",
                                       {"deviceId": baseline["id"], "bootId": report["bootId"],
                                        "gpio": report["gpio"], "frequencyHz": report["frequencyHz"],
                                        "percentCurrent": report["percentCurrent"], "appliedRevision": report["appliedRevision"]})
                if observed is not None and not remaining:
                    return
        for feature in request["features"]:
            if feature in remaining:
                emit({"type": "check", "check": {"feature": feature, "status": "failed", "message": "No successful observation before the verification deadline", "evidence": None}})
        raise ImageError("Image verification did not complete before its deadline")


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
        installed = None
        with tempfile.TemporaryDirectory(dir=directory) as temporary:
            host.bootstrap(Path(temporary))
            try:
                installed = host.inspect(target["port"])
                if installed["uniqueId"] != target["uniqueId"]:
                    raise ImageError("Selected USB identity changed; refresh the USB inventory")
                return installed_state(installed, config)
            finally:
                connected = host.wifi.ports().get(target["uniqueId"])
                if connected:
                    port = host.wifi.stable_port(target["uniqueId"], connected)
                    if installed is not None and installed.get("modules"):
                        host.usb(port, "resume", "exec", "import module_runtime; module_runtime.current.resume_console()")
                    else:
                        host.usb(port, "resume", "reset")


def configure(target_id, value, config, host=None):
    with usb_lock(config):
        target = next((item for item in discover(config, private=True) if item["id"] == target_id), None)
        if target is None or target["mode"] != "runtime" or not target["available"]:
            raise ImageError("Select an accessible USB runtime Pico")
        host = host or Host(config)
        directory = ROOT / config["runDirectory"]
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        with tempfile.TemporaryDirectory(dir=directory) as temporary:
            host.bootstrap(Path(temporary))
            installed = host.inspect(target["port"])
            if installed.get("boot") and (installed["boot"]["pending"] or installed["boot"]["transfer"] is not None): raise ImageError("An image update is active")
            if installed["uniqueId"] != target["uniqueId"] or not installed.get("modules"):
                raise ImageError("USB image the modular runtime before configuring this Pico")
            _, setup = helpers(config)
            runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
            wifi = installed_wifi(installed)
            desired = wiring.validate(value, wifi["transport"] if wifi else config["defaultWifiTransport"], runtime)
            features = installed["features"]
            if desired["sensor"]["enabled"] and "mcp9808" not in features or desired["fan"]["enabled"] and "fan" not in features:
                raise ImageError("Configure only installed modules")
            host.authenticate()
            device_id = installed["config"]["id"]
            configuration = host.client.request("/api/devices/" + device_id + "/configuration", desired, method="PUT")["configuration"]
            response = {"revision": configuration["revision"], "wiring": configuration["wiring"]}
            output = host.usb(target["port"], "resume", "exec", f"""import module_runtime,json,time
kernel=module_runtime.current
if kernel is None: raise ValueError('The modular runtime is not running')
boot_id=kernel.status.boot_id
try:
 kernel.accept_wiring(json.loads({json.dumps(response)!r}))
 deadline=time.ticks_add(time.ticks_ms(), {config['verificationSeconds'] * 1000})
 def matches():
  actual=kernel.status.hardware()
  wanted=json.loads({json.dumps(desired)!r})
  for name,kind,key in [('fan','pwm','fan'),('mcp9808','sensor','sensor')]:
   spec=kernel.specs.get(name)
   if spec is None or not spec['enabled']: continue
   if wanted[key]['enabled']:
    observed=actual[kind]
    if observed is None: return False
    if name=='fan' and (observed['gpio']!=wanted[key]['pwm'] or observed['tachGpio']!=wanted[key]['tach']): return False
    if name=='mcp9808' and any(observed[field]!=wanted[key][field] for field in ['bus','sda','scl','address']): return False
  return True
 while kernel.status.saved_wiring['revision'] != {response['revision']} or not matches():
  if time.ticks_diff(deadline,time.ticks_ms())<=0: raise ValueError('Module configuration deadline exceeded')
  time.sleep_ms(kernel.settings['pollMilliseconds'])
 print('JOMAA_CONFIG:'+json.dumps({{'bootId':kernel.status.boot_id,'hardware':kernel.status.hardware(),'modules':kernel.metadata()}}))
 if kernel.status.boot_id != boot_id: raise ValueError('The Pico restarted')
except Exception as error:
 print('JOMAA_CONFIG:'+json.dumps({{'error':str(error)}}))
finally:
 kernel.resume_console()
""", timeout=config["inspectionTimeoutSeconds"])
            for line in output.splitlines():
                if line.startswith(b"JOMAA_CONFIG:"):
                    observed = json.loads(line[len(b"JOMAA_CONFIG:"):])
                    if observed.get("error"): raise ImageError(observed["error"])
                    return {**installed_state(installed, config), "wiring": desired, "hardware": observed["hardware"], "bootId": observed["bootId"]}
            raise ImageError("The Pico did not report its module configuration")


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
        if host.console_port:
            try:
                connected = host.wifi.ports().get(host.console_uid)
                if connected:
                    host.usb(host.wifi.stable_port(host.console_uid, connected), "resume", "reset")
            except Exception:
                pass
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("catalog", "discover", "state", "configure", "prepare", "flash", "bundle", "hardware", "pinout"))
    parser.add_argument("--config", type=Path, default=CONFIG_FILE)
    parser.add_argument("--target")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--image-id")
    parser.add_argument("--transport", choices=("native", "esp8285"))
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
            if args.action == "bundle":
                if not args.image_id or not re.fullmatch(r"[a-f0-9]{32}", args.image_id) or args.transport is None:
                    raise ImageError("Select an image ID and radio")
                emit(bundle(json.loads(raw), config, args.image_id, args.transport))
                return 0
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
                emit({"type": "result", "status": "passed", "message": "Installed startup and every selected function verified"})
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
