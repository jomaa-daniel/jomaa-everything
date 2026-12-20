"""Report module snapshots without executing peripheral operations."""
import binascii
import json
import machine
import os
import time
import image_boot

MARKER = "JOMAA_IMAGE:"
with open(image_boot.file("image.json")) as source: image = json.load(source)
with open(image_boot.file("image_settings.json")) as source: settings = json.load(source)
with open(image_boot.file("ota_settings.json")) as source: ota_settings = json.load(source)
with open(image_boot.file("wiring.json")) as source: saved_wiring = json.load(source)
boot_id = binascii.hexlify(os.urandom(16)).decode()
unique_id = binascii.hexlify(machine.unique_id()).decode()
runtime = None
due = time.ticks_ms()
sequence = 0


def bind(value):
    global runtime
    runtime = value


def startup(stage=None, error=None): image_boot.record_startup(stage, error)
def resource(name): return image_boot.file(name)


def latest(name):
    context = runtime.contexts.get(name) if runtime is not None else None
    return context.latest if context is not None else {}


def hardware():
    return {"pwm": latest("fan").get("hardware"), "sensor": latest("mcp9808").get("hardware")}


def wiring():
    result = {"sensor": dict(saved_wiring["wiring"]["sensor"]), "fan": dict(saved_wiring["wiring"]["fan"])}
    for name, target, fields in (("fan", "fan", ("enabled", "pwm", "tach")), ("mcp9808", "sensor", ("enabled", "bus", "sda", "scl", "address"))):
        spec = runtime.specs.get(name) if runtime is not None else None
        if spec is not None:
            config = spec["config"]
            for field in fields: result[target][field] = config[field]
        else: result[target]["enabled"] = False
    return result


def checks(capture, ip):
    result = {}
    for name in image["features"]:
        context = runtime.contexts.get(name) if runtime is not None else None
        spec = runtime.specs.get(name) if runtime is not None else None
        result[name] = spec is not None and (not spec["enabled"] or context is not None and context.started)
    result["wifi"] = bool(ip)
    return result


def tick(ip=None):
    global due, sequence
    now = time.ticks_ms()
    if time.ticks_diff(now, due) < 0: return
    result = {"installId": image["installId"], "uniqueId": unique_id, "bootId": boot_id,
        "sequence": sequence, "features": image["features"], "wiring": wiring(), "hardware": hardware()}
    if runtime is not None:
        result["modules"] = [{key: item[key] for key in ("id", "version", "state", "ready", "instanceId")} for item in runtime.metadata()["modules"]]
    if ip: result["ip"] = ip
    temperature = latest("temperature").get("celsius")
    if temperature is not None: result["celsius"] = temperature
    sensor = latest("mcp9808")
    if sensor.get("celsius") is not None: result["mcp9808"] = sensor["celsius"]
    context = runtime.contexts.get("mcp9808") if runtime is not None else None
    if context is not None and context.error is not None: result["sensorError"] = context.error
    fan = latest("fan").get("report")
    if fan is not None: result["fan"] = fan
    print(MARKER + json.dumps(result))
    sequence += 1
    due = time.ticks_add(now, settings["sampleMilliseconds"])
