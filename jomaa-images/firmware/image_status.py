"""Structured observations from the installed Pico startup."""
import binascii
import json
import machine
import os
import time
import image_boot

MARKER = "JOMAA_IMAGE:"
with open(image_boot.file("image.json")) as source:
    image = json.load(source)
with open(image_boot.file("image_settings.json")) as source:
    settings = json.load(source)
boot_id = binascii.hexlify(os.urandom(16)).decode()
unique_id = binascii.hexlify(machine.unique_id()).decode()
adc = machine.ADC(settings["temperatureAdc"]) if "temperature" in image["features"] else None
due = time.ticks_ms()
sequence = 0
with open(image_boot.file("wiring.json")) as source:
    wiring = json.load(source)["wiring"]
internal_celsius = None
sensor_celsius = None
sensor_error = None
sensor = None
if wiring["sensor"]["enabled"]:
    from mcp9808 import MCP9808
    with open(image_boot.file("sensor_runtime.json")) as source:
        sensor = MCP9808(wiring["sensor"], json.load(source))
ota = None
if "ota" in image["features"]:
    from ota import OtaImage
    ota = OtaImage()
configuration = None
if "health" in image["features"]:
    from pin_config import PinConfiguration
    configuration = PinConfiguration()
fan = None
if wiring["fan"]["enabled"]:
    from fan import Fan
    fan = Fan(boot_id, image["installId"], wiring["fan"])

def startup(stage=None, error=None):
    image_boot.record_startup(stage, error)


def resource(name):
    return image_boot.file(name)


def hardware():
    return {"pwm": fan.hardware() if fan is not None else None,
            "sensor": sensor.hardware() if sensor is not None else None}


def checks(capture, ip):
    result = {"health": True, "wifi": bool(ip)}
    for feature in image["features"]:
        if feature == "temperature":
            result[feature] = internal_celsius is not None
        elif feature == "i2c":
            result[feature] = capture is not None and capture.running and not capture.stopped
        elif feature in ("fan", "mcp9808"):
            try:
                if feature == "fan":
                    from fan import Fan
                    result[feature] = callable(Fan)
                else:
                    from mcp9808 import MCP9808
                    result[feature] = callable(MCP9808)
            except Exception:
                result[feature] = False
        elif feature == "ota":
            result[feature] = ota is not None
    return result


def tick(ip=None):
    global due, sequence, sensor_celsius, sensor_error, internal_celsius
    now = time.ticks_ms()
    if time.ticks_diff(now, due) < 0:
        return
    result = {"installId": image["installId"], "uniqueId": unique_id,
              "bootId": boot_id, "sequence": sequence, "features": image["features"],
              "wiring": wiring, "hardware": hardware()}
    if ip:
        result["ip"] = ip
    if adc is not None:
        voltage = adc.read_u16() * settings["referenceVolts"] / 65535
        internal_celsius = settings["referenceCelsius"] - \
            (voltage - settings["referenceSensorVolts"]) / settings["voltsPerCelsius"]
        result["celsius"] = internal_celsius
    if sensor is not None:
        try:
            sensor_celsius = sensor.read()
            sensor_error = None
            result["mcp9808"] = sensor_celsius
        except (OSError, ValueError):
            sensor_celsius = None
            sensor_error = "MCP9808 did not respond. Check wiring and address."
            result["sensorError"] = sensor_error
    if fan is not None:
        result["fan"] = fan.state()
    print(MARKER + json.dumps(result))
    sequence += 1
    due = time.ticks_add(now, settings["sampleMilliseconds"])
