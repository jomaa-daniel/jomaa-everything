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
import images
import wiring


class Pin:
    IN, PULL_UP, OUT = range(3)
    IRQ_FALLING, IRQ_RISING = 1, 2
    by_gpio = {}

    def __init__(self, gpio, *args):
        self.gpio = gpio
        self.level = 1
        self.trigger = 0
        self.by_gpio[gpio] = self

    def irq(self, *, trigger, handler, hard):
        self.trigger = trigger
        self.edge = handler

    def value(self, level=None):
        if level is not None:
            self.drive(level)
        return self.level

    def drive(self, level):
        if level == self.level:
            return
        self.level = level
        if self.trigger & (self.IRQ_RISING if level else self.IRQ_FALLING):
            self.edge(self)


def rotate(connection, steps):
    clock = Pin.by_gpio[connection["clk"]]
    data = Pin.by_gpio[connection["dt"]]
    phases = ((0, 1), (0, 0), (1, 0)) if steps > 0 else ((1, 0), (0, 0), (0, 1))
    for _ in range(abs(steps)):
        for clk, dt in (*phases, (1, 1)):
            clock.drive(clk)
            data.drive(dt)


class PWM:
    def __init__(self, pin, freq, duty_u16):
        self.pin, self.frequency, self.duty = pin, freq, duty_u16

    def duty_u16(self, value=None):
        if value is not None:
            self.duty = value
        return self.duty

    def freq(self):
        return self.frequency


class Timer:
    ONE_SHOT = 0

    def __init__(self, _):
        pass

    def init(self, *, period, mode, callback, hard):
        self.callback = callback


class SensorBus:
    def __init__(self, bus, sda, scl, freq, timeout):
        self.bus, self.sda, self.scl = bus, sda.gpio, scl.gpio

    def readfrom_mem(self, address, register, length):
        from mcp9808 import (AMBIENT_REGISTER, DEVICE_ID, DEVICE_REGISTER,
                             MANUFACTURER_ID, MANUFACTURER_REGISTER)
        sensor = inputs["wiring"]["sensor"]
        if not inputs["sensorPowered"] or (address, self.bus, self.sda, self.scl) != (
                sensor["address"], sensor["bus"], sensor["sda"], sensor["scl"]):
            raise OSError("No response")
        value = {MANUFACTURER_REGISTER: MANUFACTURER_ID, DEVICE_REGISTER: DEVICE_ID << 8,
                 AMBIENT_REGISTER: round(inputs["temperature"] * 16) & 0x1fff}[register]
        data = value.to_bytes(length, "big")
        transfers.append({"address": address, "register": register, "bytes": list(data)})
        return data


class Finished(BaseException):
    """The firmware has reported the result of the simulated command."""


class VirtualHub:
    def __init__(self):
        self.percent = inputs["percent"]
        self.overrides = {fan["pwm"]: fan["override"] for fan in inputs["fans"] if fan["override"] is not None}

    def post(self, payload, action):
        if action == "health":
            return {"nextIntervalSeconds": config["healthIntervalSeconds"]}
        if action == "configuration/report":
            if inputs["automatic"]:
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


class FanBank:
    """Each output uses the firmware's Fan implementation and tach interrupt handler."""
    def __init__(self, status):
        from fan import Fan
        self.drivers = [Fan(status.boot_id, status.image["installId"], item) for item in inputs["fans"]]

    def state(self):
        return [driver.state() for driver in self.drivers]

    def motor_rpm(self, driver, item):
        from fan import MAX_DUTY
        pwm_fraction = driver.pwm.duty_u16() / MAX_DUTY
        voltage_fraction = item["supplyVolts"] / item["ratedVolts"]
        return model["maxRpm"] * pwm_fraction * voltage_fraction

    def exchange(self, client):
        for driver in self.drivers:
            driver.exchange(client)

    def toggle_pause(self):
        for driver in self.drivers:
            if driver.settings["gpio"] == inputs["wiring"]["fan"]["pwm"]:
                driver.toggle_pause()

    def advance(self, milliseconds):
        for driver, item in zip(self.drivers, inputs["fans"]):
            rpm = self.motor_rpm(driver, item)
            if driver.tach:
                pulses = round(rpm * driver.tach.pulses_per_revolution * milliseconds / 60000)
                for _ in range(pulses):
                    driver.tach.pin.drive(0)
                    driver.tach.pin.drive(1)


def run():
    global inputs, config, model, transfers
    transfers = []
    inputs = json.load(sys.stdin)
    config = images.load_config()
    model = config["simulation"]
    _, setup = images.helpers(config)
    module = setup.provisioner()
    runtime = json.loads(module.STREAM_SETTINGS.read_text())
    max_pixels = config["strip"]["maxPixels"]
    wire = wiring.validate(inputs["wiring"], inputs["transport"], runtime, max_pixels)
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
            or encoder_clicks and not (wire["encoder"]["enabled"] and "sw" in wire["encoder"] and inputs["encoderPowered"])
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
        wiring.validate({**wire,"fan":{"enabled":True,"pwm":fan["pwm"],"tach":fan["tach"]}},
                        inputs["transport"],runtime,max_pixels)
    if not model["idleCelsius"] < model["fullCelsius"]:
        raise ValueError("Invalid fan curve")

    def block_network(event, args):
        if event.startswith("socket."):
            raise PermissionError("Simulator networking is disabled")

    sys.addaudithook(block_network)
    spec = importlib.util.spec_from_file_location("health", module.FIRMWARE)
    health = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(health)
    sys.modules["health"] = health
    strip = None

    def bitstream(pin, encoding, timing, buffer):
        nonlocal strip
        if encoding != 0 or timing != tuple(config["strip"]["bitTimingNanoseconds"]):
            raise ValueError("Unexpected WS2815 signal format")
        green, red, blue = buffer[:3]
        if buffer != buffer[:3] * wire["strip"]["pixels"]:
            raise ValueError("Unexpected WS2815 pixel data")
        strip = {"gpio": pin.gpio, "pixels": len(buffer) // 3, "color": f"#{red:02x}{green:02x}{blue:02x}"}

    sys.modules["machine"] = SimpleNamespace(Pin=Pin, PWM=PWM, I2C=SensorBus, Timer=Timer, unique_id=lambda:bytes(8),
                                             bitstream=bitstream,
                                             disable_irq=lambda:0, enable_irq=lambda _:None)
    sys.path.insert(0, str(images.FIRMWARE.resolve()))
    now = 0
    time.ticks_ms = lambda:now
    time.ticks_add = lambda a,b:a+b
    time.ticks_diff = lambda a,b:a-b
    time.sleep_us = lambda _:None
    gc.mem_free = lambda:runtime["lowHeapBytes"]
    hub = VirtualHub()
    radio = SimpleNamespace(connect=lambda:None, ifconfig=lambda:(None,), sync_clock=lambda:None)
    health.tls_context = lambda _:None

    def report_loop(device, tls, capture, telemetry, apply_wifi):
        health.send_loop(device, capture, radio, radio, hub, telemetry, apply_wifi)

    health.report_loop = report_loop
    with tempfile.TemporaryDirectory() as directory, contextlib.chdir(directory):
        def save(name, value):
            Path(name).write_text(json.dumps(value))
        features = ["health", "wifi"]
        if wire["encoder"]["enabled"]:
            features.append("encoder")
        if wire["strip"]["enabled"]:
            features.append("ws2815")
        if "button" in wire:
            features.append("button")
        save(images.IMAGE_FILE, {"installId":"simulation","features":features})
        save(images.DEVICE_CONFIG_FILE, {"interval_seconds":config["healthIntervalSeconds"],
                                         "wifi_transport":inputs["transport"]})
        save("wiring.json", {"revision":0,"wiring": wire})
        save("image_settings.json", {**config["telemetry"], "strip": config["strip"], "button": config["button"]})
        save("sensor_runtime.json", runtime)
        save("fan_settings.json", {**config["fan"], "inverted": inputs["pwmInverted"]})
        save(health.STREAM_SETTINGS_FILE, runtime)
        import main
        status = main.status
        encoder = status.encoder if inputs["encoderPowered"] else None
        if encoder is not None:
            rotate(wire["encoder"], inputs["encoderSteps"])
        fans = FanBank(status)
        if encoder is not None and wire["encoder"].get("target") == "fan":
            encoder.target = fans
        status.fan = fans
        button = status.button
        if button is not None and wire["button"]["target"] == "fan":
            button.clicked = fans.toggle_pause

        def click(control, count):
            nonlocal now
            for _ in range(count):
                for level in (0, 1):
                    control.pin.drive(level)
                    now += config["button"]["debounceMilliseconds"]
                    control.timer.callback(control.timer)

        def advance(_):
            nonlocal now
            if now:
                raise Finished()
            click(button, button_clicks)
            if encoder_clicks:
                click(encoder.switch, encoder_clicks)
            now = max(now, config["fan"]["pollMilliseconds"])
            fans.advance(now)

        time.sleep_ms = advance
        time.sleep = lambda _:sys.exit("Unexpected firmware retry")
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                main.run()
        except Finished:
            pass
        readings = []
        from fan import duty_percent
        for driver, item in zip(fans.drivers, inputs["fans"]):
            state = driver.state()
            tach = state.get("tach")
            rpm = (round(tach["pulses"] * 60000 / tach["pulsesPerRevolution"] / tach["elapsedMilliseconds"])
                   if tach else None)
            readings.append({"percent":state["percentCurrent"],"hz":state["frequencyHz"],"pwm":state["gpio"],
                             "powered":item["supplyVolts"] > 0,"rpm":rpm, "tach":tach,"inverted":state["inverted"],
                             "signalPercent":duty_percent(driver.pwm.duty_u16()),
                             "motorRpm":round(fans.motor_rpm(driver, item)),
                             **({"pausedByButton": True} if state.get("pausedByButton") else {})})
        button_paused = False
        if button is not None:
            button_paused = (status.strip.paused if wire["button"]["target"] == "strip"
                             else any(fan.get("pausedByButton", False) for fan in readings))
        print(json.dumps({"transfers": transfers, "firmware":health.FIRMWARE,"temperature":status.sensor_celsius,
                          "raw":status.sensor.raw if status.sensor_celsius is not None else None,
                          "error":status.sensor_error,"percent":hub.percent,"fans":readings,
                          "encoder":encoder.state() if encoder is not None else None,"strip":strip,
                          "buttonPaused":button_paused}))


if __name__ == "__main__":
    run()
