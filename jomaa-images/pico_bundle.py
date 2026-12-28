"""Assemble a validated image, its private settings and its operator pinout."""
import importlib
import json
import os
from pathlib import Path
import shutil
import uuid

import pinout
from pico_catalog import ROOT, Feature, FeatureCatalog, ImageError, Radio, import_bench
import wiring

FIRMWARE = Path(__file__).with_name("firmware")
SSID_MAX_BYTES = 32
PASSWORD_MAX_BYTES = 64
DEVICE_CONFIG_FILE = "device_config.json"
WIFI_CONFIG_FILE = "wifi_config.json"
IMAGE_FILE = "image.json"


def helpers(config):
    import_bench(config)
    return importlib.import_module("setup_wifi"), importlib.import_module("setup_pico")


def stream_settings(config):
    _, setup = helpers(config)
    return json.loads(setup.provisioner().STREAM_SETTINGS.read_text())


def checked_wifi(wifi):
    if (not isinstance(wifi, dict) or set(wifi) != {"ssid", "password", "transport"}
            or wifi["transport"] not in tuple(radio.value for radio in Radio)
            or not isinstance(wifi["ssid"], str) or (wifi["password"] is not None and not isinstance(wifi["password"], str))
            or not 1 <= len(wifi["ssid"].encode()) <= SSID_MAX_BYTES
            or len((wifi["password"] or "").encode()) > PASSWORD_MAX_BYTES
            or any(c in wifi["ssid"] + (wifi["password"] or "") for c in ("\r", "\n", "\x00"))):
        raise ImageError("Invalid Wi-Fi settings")
    return wifi


def installed_wifi(installed):
    config = installed["config"]
    key = "transport" if installed["configFile"] == WIFI_CONFIG_FILE else "wifi_transport"
    if config.get("wifi_password") is None:
        return None
    try:
        return checked_wifi({"ssid": config.get("wifi_ssid"), "password": config["wifi_password"],
                             "transport": config.get(key)})
    except ImageError:
        return None


def installed_state(installed, config):
    wifi = installed_wifi(installed)
    selected = installed["features"]
    if selected is None:
        # Bench installations describe their components through installed files.
        selected = [Feature.WIFI.value] if wifi else []
        if wifi and installed["configFile"] == DEVICE_CONFIG_FILE and installed["config"].get("token"):
            selected.append(Feature.HEALTH.value)
            if "stream.py" in installed["files"]:
                selected.append(Feature.CAPTURE.value)
    state = {"features": FeatureCatalog(config["features"]).installed(selected),
             "wifi": {"ssid": wifi["ssid"], "transport": wifi["transport"]} if wifi else None}
    saved = installed.get("wiring")
    if isinstance(saved, dict) and isinstance(saved.get("wiring"), dict):
        state["wiring"] = saved["wiring"]
    return state


def validate_request(value, config):
    if not isinstance(value, dict) or not {"features", "wifi"}.issubset(value) or set(value) - {"features", "wifi", "wiring"}:
        raise ImageError("Use a features list and Wi-Fi settings or null")
    features = FeatureCatalog(config["features"]).selection(value["features"])
    if (Feature.WIFI.value in features) != (value["wifi"] is not None):
        raise ImageError("Wi-Fi settings are required only for Wi-Fi images")
    if value["wifi"] is not None:
        checked_wifi(value["wifi"])
    image_wiring(value, config, stream_settings(config))
    return {**value, "features": features}


def board(request, config, runtime):
    radio = request["wifi"]["transport"] if request["wifi"] else config["defaultWifiTransport"]
    return wiring.Board(radio, runtime, config["strip"]["maxPixels"], request["features"])


def image_wiring(request, config, runtime, installed=None):
    try:
        return board(request, config, runtime).image(config, request, installed or {})
    except ValueError as error:
        raise ImageError(str(error)) from None


def private_json(path, value):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as output:
        json.dump(value, output)
        output.write("\n")


def firmware_settings(config, features):
    selected = {Feature(name) for name in features}
    modules = [part.group for part in wiring.MODULES if part.feature in selected]
    if Feature.BUTTON in selected:
        modules.append(Feature.BUTTON.value)
    outputs = [name for name in wiring.BUTTON_TARGETS if name in modules]
    return {**config["telemetry"], "debug": config["debug"], "strip": config["strip"], "button": config["button"],
            "installedModules": modules, "buttonTargets": outputs}


class ImageBundle:
    def __init__(self, output, config, request):
        self.output = output
        self.config = config
        self.request = validate_request(request, config)
        self.module = helpers(config)[1].provisioner()
        self.runtime = json.loads(self.module.STREAM_SETTINGS.read_text())
        self.board = board(self.request, config, self.runtime)
        self.connections = self.board.image(config, self.request, {})
        self.image = {"features": self.request["features"], "installId": uuid.uuid4().hex}

    def _driver(self, name):
        shutil.copyfile(FIRMWARE / name, self.output / name)

    def _drivers(self):
        config = self.config
        private_json(self.output / "wiring.json", {"revision": 0, "wiring": self.connections})
        private_json(self.output / "sensor_runtime.json", {k: self.runtime[k] for k in ("frequencyHz", "timeoutUs")})
        private_json(self.output / "image_settings.json", firmware_settings(config, self.board.selected))
        private_json(self.output / IMAGE_FILE, self.image)
        for name in ("main.py", "image_status.py", "mcp9808.py", "pin_config.py"):
            self._driver(name)
        for feature, name in ((Feature.ENCODER, "rotary_encoder.py"), (Feature.STRIP, "ws2815.py")):
            if feature in self.board.selected:
                self._driver(name)
        if self.board.selected.intersection((Feature.ENCODER, Feature.BUTTON)):
            self._driver("momentary_button.py")
        if self.board.selected.intersection((Feature.FAN, Feature.HEALTH)):
            private_json(self.output / "fan_settings.json", config["fan"])
            self._driver("fan.py")

    def _network(self, device_config, certificate):
        module = self.module
        wifi = self.request["wifi"]
        settings = json.loads((module.FIRMWARE.parents[2] / "settings.json").read_text())
        runtime = {**self.runtime, "maxDataBytes": settings["i2c"]["maxDataBytes"]}
        device = {"wifi_ssid": wifi["ssid"], "wifi_password": wifi["password"], "wifi_transport": wifi["transport"]}
        if self.board.radio is Radio.EXTERNAL:
            shutil.copyfile(module.ESP_FIRMWARE, self.output / "esp8285.py")
        if Feature.HEALTH in self.board.selected:
            shutil.copyfile(module.FIRMWARE, self.output / "health.py")
            private_json(self.output / "stream.json", runtime)
            if Feature.CAPTURE in self.board.selected:
                shutil.copyfile(module.STREAM_FIRMWARE, self.output / "stream.py")
            if certificate is not None:
                module.private_write(self.output / "health_ca.der", certificate)
        else:
            device["runtime"] = runtime
        private_json(self.output / DEVICE_CONFIG_FILE, {**device, **(device_config or {})})

    def _pinout(self):
        config, connections, runtime = self.config, self.connections, self.runtime
        image, output = self.image, self.output
        transport = self.board.radio.value if Feature.WIFI in self.board.selected else None
        diagram_config = {**config, "fan": {**config["fan"], "gpio": connections["fan"]["pwm"],
                                          "tachGpio": connections["fan"]["tach"]},
                          "encoder": {key: connections["encoder"][key]
                                      for key in wiring.ENCODER.signals(connections["encoder"])},
                          "strip": {**config["strip"], "gpio": connections["strip"]["data"]}}
        if "button" in connections:
            diagram_config["button"] = connections["button"]
        diagram_runtime = runtime
        sensor = connections["sensor"]
        if Feature.CAPTURE in self.board.selected:
            diagram_runtime = {**runtime, "buses": wiring.logging_buses(runtime, sensor)}
        elif sensor["enabled"]:
            diagram_runtime = {**runtime, "buses": [{"id": sensor["bus"], "sda": sensor["sda"], "scl": sensor["scl"]}]}
        (output / pinout.PINOUT_FILE).write_text(
            pinout.render(diagram_config, diagram_runtime, image["features"], transport), encoding="utf-8")

    def write(self, device_config, certificate):
        if self.request["wifi"] and self.request["wifi"]["password"] is None:
            raise ImageError("Saved Wi-Fi settings must be read from the selected Pico before preparation")
        self.output.mkdir(mode=0o700, parents=True)
        self._drivers()
        if Feature.WIFI in self.board.selected:
            self._network(device_config, certificate)
        self._pinout()
        for file in self.output.iterdir():
            file.chmod(0o600)
        return self.image


def prepare(output, request, config, device_config=None, certificate=None):
    return ImageBundle(output, config, request).write(device_config, certificate)
