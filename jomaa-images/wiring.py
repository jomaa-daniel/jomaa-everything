"""Validate per-device Pico connections and read imaging defaults."""
import json
import pinout


def defaults(config, runtime):
    bus = next(b for b in runtime["buses"] if b["id"] == config["sensor"]["bus"])
    return {"sensor": {"enabled": False, "bus": bus["id"], "sda": bus["sda"], "scl": bus["scl"],
                       "address": config["sensor"]["address"]},
            "fan": {"enabled": False, "pwm": config["fan"]["gpio"], "tach": config["fan"]["tachGpio"]}}


def validate(value, transport, runtime):
    if not isinstance(value, dict) or set(value) != {"sensor", "fan"}:
        raise ValueError("Supply MCP9808 and PWM controller wiring")
    sensor, fan = value["sensor"], value["fan"]
    if not isinstance(sensor, dict) or set(sensor) != {"enabled", "bus", "sda", "scl", "address"} or not isinstance(fan, dict) or set(fan) != {"enabled", "pwm", "tach"}:
        raise ValueError("Invalid wiring fields")
    if type(sensor["enabled"]) is not bool or type(fan["enabled"]) is not bool:
        raise ValueError("Enabled must be true or false")
    pins = [sensor["sda"], sensor["scl"], fan["pwm"]] + ([] if fan["tach"] is None else [fan["tach"]])
    if any(type(p) is not int or p not in pinout.HEADER for p in pins):
        raise ValueError("Choose Pico header GPIOs")
    if type(sensor["bus"]) is not int or sensor["bus"] not in (0, 1) or type(sensor["address"]) is not int or not 0x18 <= sensor["address"] <= 0x1f:
        raise ValueError("Choose a hardware I²C bus and an MCP9808 address from 0x18 to 0x1f")
    if sensor["sda"] % 2 or not sensor["scl"] % 2 or any(p // 2 % 2 != sensor["bus"] for p in (sensor["sda"], sensor["scl"])):
        raise ValueError("SDA and SCL must support the selected hardware I²C bus")
    used = ([sensor["sda"], sensor["scl"]] if sensor["enabled"] else []) + ([fan["pwm"]] + ([] if fan["tach"] is None else [fan["tach"]]) if fan["enabled"] else [])
    if len(set(used)) != len(used):
        raise ValueError("Each connection needs a separate GPIO")
    if transport == "esp8285" and set(used) & {runtime["espUart"]["tx"], runtime["espUart"]["rx"]}:
        raise ValueError("Leave the ESP8285 radio pins clear")
    return json.loads(json.dumps(value))


def hardware_matches(value, hardware, config):
    if not isinstance(hardware, dict) or set(hardware) != {"pwm", "sensor"}:
        return False
    pwm, sensor = hardware["pwm"], hardware["sensor"]
    fan = value["fan"]
    if fan["enabled"]:
        if not isinstance(pwm, dict) or pwm.get("gpio") != fan["pwm"] or pwm.get("tachGpio") != fan["tach"] or pwm.get("frequencyHz") != config["fan"]["frequencyHz"] or type(pwm.get("dutyU16")) is not int or not 0 <= pwm["dutyU16"] <= 65535:
            return False
    elif pwm is not None:
        return False
    expected = value["sensor"]
    if expected["enabled"]:
        return isinstance(sensor, dict) and all(sensor.get(key) == expected[key] for key in ("bus", "sda", "scl", "address"))
    return sensor is None
