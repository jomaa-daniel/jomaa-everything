"""Run a Pico image against virtual MCP9808 registers, GPIOs, PWM and interrupts."""
import contextlib
import gc
import importlib.util
import io
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
from image_settings import load_config
from pico_bundle import (IMAGE_FILE, DEVICE_CONFIG_FILE, FIRMWARE, helpers, firmware_settings)
from pico_catalog import Feature, FeatureCatalog
from virtual_pico import Hardware, FanBank, rotate
import wiring


def validate_inputs(inputs, config, runtime):
    model = config["simulation"]
    board = wiring.Board(inputs["transport"], runtime, config["strip"]["maxPixels"])
    wire = board.validate(inputs["wiring"])
    button_clicks = inputs.get("buttonClicks", 0)
    encoder_clicks = inputs.get("encoderClicks", 0)
    if (type(inputs["percent"]) is not int or not 0 <= inputs["percent"] <= 100
            or type(inputs["temperature"]) not in (int, float) or not math.isfinite(inputs["temperature"])
            or not model["minCelsius"] <= inputs["temperature"] <= model["maxCelsius"]
            or type(inputs["automatic"]) is not bool or type(inputs["sensorPowered"]) is not bool
            or type(inputs["pwmInverted"]) is not bool
            or type(inputs["encoderPowered"]) is not bool or type(inputs["encoderSteps"]) is not int
            or abs(inputs["encoderSteps"]) > model["maxEncoderSteps"]
            or type(encoder_clicks) is not int or not 0 <= encoder_clicks <= model["maxEncoderSteps"]
            or encoder_clicks and not (inputs["encoderPowered"] and wire["encoder"]["enabled"] and "sw" in wire["encoder"])
            or type(button_clicks) is not int or not 0 <= button_clicks <= 2
            or button_clicks and "button" not in wire
            or not isinstance(inputs["fans"], list) or len(inputs["fans"]) > model["maxFans"]):
        raise ValueError("Invalid simulation inputs")
    for fan in inputs["fans"]:
        if fan["override"] is not None and (type(fan["override"]) is not int or not 0 <= fan["override"] <= 100):
            raise ValueError("Invalid PWM duty")
        if (type(fan["supplyVolts"]) not in (int, float) or type(fan["ratedVolts"]) not in (int, float)
                or not math.isfinite(fan["ratedVolts"])
                or not 0 <= fan["supplyVolts"] <= fan["ratedVolts"] or fan["ratedVolts"] == 0):
            raise ValueError("Invalid fan supply")
        board.validate({**wire, "fan": {"enabled": True, "pwm": fan["pwm"], "tach": fan["tach"]}})
    if not model["idleCelsius"] < model["fullCelsius"]:
        raise ValueError("Invalid fan curve")

    selected = wiring.active_features(wire) | {Feature.HEALTH, Feature.WIFI}
    return FeatureCatalog(config["features"]).selection([feature.value for feature in selected])


class Finished(BaseException):
    """The firmware has reported the result of the simulated command."""


class VirtualHub:
    def __init__(self, inputs, config):
        self.config = config
        self.inputs = inputs
        self.percent = inputs["percent"]
        self.overrides = {fan["pwm"]: fan["override"] for fan in inputs["fans"] if fan["override"] is not None}

    def post(self, payload, action):
        if action == "health":
            return {"nextIntervalSeconds": self.config["healthIntervalSeconds"]}
        if action == "configuration/report":
            if self.inputs["automatic"]:
                model = self.config["simulation"]
                measured = payload["celsius"]
                if measured is None:
                    self.percent = 100
                else:
                    low = model["idleCelsius"]
                    span = model["fullCelsius"] - low
                    self.percent = max(0, min(100, round(100 * (measured - low) / span)))
            return {"revision": 0, "debug": None}
        if action == "fan/report":
            duty = self.overrides.get(payload["gpio"], self.percent)
            return {"command": {"revision": 1, "percentSetting": duty}}
        raise ValueError("Unexpected firmware action")

    def close(self):
        pass


def load_reporter(module, hub):
    spec = importlib.util.spec_from_file_location("health", module.FIRMWARE)
    health = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(health)
    sys.modules["health"] = health
    radio = SimpleNamespace(connect=lambda: None, ifconfig=lambda: (None,), sync_clock=lambda: None)

    def report_loop(device, tls, capture, telemetry, apply_wifi):
        health.send_loop(device, capture, radio, radio, hub, telemetry, apply_wifi)

    health.tls_context = lambda _: None
    health.report_loop = report_loop
    return health


def write_settings(config, runtime, inputs, features, health):
    def save(name, value):
        Path(name).write_text(json.dumps(value))
    save(IMAGE_FILE, {"installId": "simulation", "features": features})
    save(DEVICE_CONFIG_FILE, {"interval_seconds": config["healthIntervalSeconds"], "wifi_transport": inputs["transport"]})
    save("wiring.json", {"revision": 0, "wiring": inputs["wiring"]})
    save("image_settings.json", firmware_settings(config, features))
    save("sensor_runtime.json", runtime)
    save("fan_settings.json", {**config["fan"], "inverted": inputs["pwmInverted"]})
    save(health.STREAM_SETTINGS_FILE, runtime)


class Simulation:
    def __init__(self, config, inputs):
        self.config = config
        self.inputs = inputs
        self.hardware = Hardware(inputs, config)
        self.hub = VirtualHub(inputs, config)
        self.now = 0

    def _install(self, runtime):
        sys.modules["machine"] = self.hardware.machine()
        sys.path.insert(0, str(FIRMWARE.resolve()))
        time.ticks_ms = lambda: self.now
        time.ticks_add = lambda a, b: a + b
        time.ticks_diff = lambda a, b: a - b
        time.sleep_us = lambda _: None
        time.sleep_ms = self._advance
        time.sleep = lambda _: sys.exit("Unexpected firmware retry")
        gc.mem_free = lambda: runtime["lowHeapBytes"]

    def _click(self, control, count):
        for _ in range(count):
            for level in (0, 1):
                control.pin.drive(level)
                self.now += self.config["button"]["debounceMilliseconds"]
                control.timer.callback(control.timer)

    def _advance(self, _):
        if self.now:
            raise Finished()
        self._click(self.button, self.inputs.get("buttonClicks", 0))
        if self.encoder is not None:
            self._click(self.encoder.switch, self.inputs.get("encoderClicks", 0))
        self.now = max(self.now, self.config["fan"]["pollMilliseconds"])
        self.fans.advance(self.now)

    def run(self):
        module = helpers(self.config)[1].provisioner()
        runtime = json.loads(module.STREAM_SETTINGS.read_text())
        features = validate_inputs(self.inputs, self.config, runtime)
        health = load_reporter(module, self.hub)
        self._install(runtime)
        write_settings(self.config, runtime, self.inputs, features, health)
        import main
        status = main.status
        wire = self.inputs["wiring"]
        self.encoder = status.encoder if self.inputs["encoderPowered"] else None
        if self.encoder is not None:
            rotate(wire["encoder"], self.inputs["encoderSteps"])
        self.fans = FanBank(status, self.inputs, self.config["simulation"])
        status.fan = self.fans
        self.button = status.button
        controls_fan = self.button is not None and wire["button"]["target"] == wiring.FAN.group
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                main.run()
        except Finished:
            pass
        readings = self.fans.readings()
        paused = False
        if controls_fan:
            paused = any(fan.get("pausedByButton", False) for fan in readings)
        elif self.button is not None:
            paused = status.strip.paused
        return {"transfers": self.hardware.transfers, "firmware": health.FIRMWARE,
                "temperature": status.sensor_celsius, "raw": status.sensor.raw if status.sensor_celsius is not None else None,
                "error": status.sensor_error, "percent": self.hub.percent, "fans": readings,
                "encoder": self.encoder.state() if self.encoder is not None else None,
                "strip": self.hardware.strip, "buttonPaused": paused}


def run():
    def block_network(event, args):
        if event.startswith("socket."):
            raise PermissionError("Simulator networking is disabled")

    sys.addaudithook(block_network)
    simulation = Simulation(load_config(), json.load(sys.stdin))
    with tempfile.TemporaryDirectory() as directory, contextlib.chdir(directory):
        print(json.dumps(simulation.run()))


if __name__ == "__main__":
    run()
