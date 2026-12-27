"""Structured observations from the installed Pico startup."""
import binascii
import json
import machine
import os
import time

MARKER = "JOMAA_IMAGE:"
with open("image.json") as source:
    image = json.load(source)
with open("image_settings.json") as source:
    settings = json.load(source)
boot_id = binascii.hexlify(os.urandom(16)).decode()
unique_id = binascii.hexlify(machine.unique_id()).decode()
adc = machine.ADC(settings["temperatureAdc"]) if "temperature" in image["features"] else None
due = time.ticks_ms()
sequence = 0
with open("wiring.json") as source:
    wiring = json.load(source)["wiring"]

if "installedModules" in settings:
    from pin_config import check_outputs
    check_outputs(wiring, settings)


def open_sensor():
    if wiring["sensor"]["enabled"]:
        from mcp9808 import MCP9808
        with open("sensor_runtime.json") as source:
            return MCP9808(wiring["sensor"], json.load(source))


def open_fan():
    if wiring["fan"]["enabled"]:
        from fan import Fan
        return Fan(boot_id, image["installId"], wiring["fan"])


def open_encoder():
    if wiring["encoder"]["enabled"]:
        from rotary_encoder import RotaryEncoder
        return RotaryEncoder(wiring["encoder"])


def open_strip():
    if wiring["strip"]["enabled"]:
        from ws2815 import WS2815
        return WS2815(wiring["strip"], settings["strip"])


def open_button(fan, strip):
    if "button" in wiring:
        from momentary_button import MomentaryButton
        selected = wiring["button"]
        output = {"fan": fan, "strip": strip}[selected["target"]]
        return MomentaryButton(selected["gpio"], settings["button"], output.toggle_pause)


sensor = open_sensor()
fan = open_fan()
encoder = open_encoder()
strip = open_strip()
button = open_button(fan, strip)
sensor_celsius = sensor_error = None
configuration = None
if "health" in image["features"]:
    from pin_config import PinConfiguration
    configuration = PinConfiguration()


def read_sensor():
    global sensor_celsius, sensor_error
    if sensor is not None and not (configuration and configuration.capturing):
        try:
            sensor_celsius = sensor.read()
            sensor_error = None
        except (OSError, ValueError):
            sensor_celsius = None
            sensor_error = "MCP9808 did not respond. Check wiring and address."


def tick(ip=None):
    global due, sequence
    now = time.ticks_ms()
    if time.ticks_diff(now, due) < 0:
        return
    result = {"installId": image["installId"], "uniqueId": unique_id,
              "bootId": boot_id, "sequence": sequence, "features": image["features"]}
    if ip:
        result["ip"] = ip
    if adc is not None:
        voltage = adc.read_u16() * settings["referenceVolts"] / 65535
        result["celsius"] = settings["referenceCelsius"] - \
            (voltage - settings["referenceSensorVolts"]) / settings["voltsPerCelsius"]
    read_sensor()
    if sensor_celsius is not None: result["mcp9808"] = sensor_celsius
    if sensor_error is not None: result["sensorError"] = sensor_error
    if fan is not None:
        result["fan"] = fan.state()
    if encoder is not None:
        result["encoder"] = encoder.state()
    if strip is not None:
        result["strip"] = strip.state()
    print(MARKER + json.dumps(result))
    sequence += 1
    due = time.ticks_add(now, settings["sampleMilliseconds"])
