"""Validate per-device Pico connections and read imaging defaults."""
from copy import deepcopy
import re
import pinout

MODULE_FEATURES = {"sensor": "mcp9808", "fan": "fan", "encoder": "encoder", "strip": "ws2815"}
RGB_COLOR = re.compile(r"#[0-9a-f]{6}")
BUTTON_TARGETS = ("fan", "strip")
BUTTON_TARGET_FEATURES = frozenset(MODULE_FEATURES[group] for group in BUTTON_TARGETS)


def button_defaults(config, connections, installed=None):
    preferred = config["button"]["target"]
    target = (installed or {}).get("target", preferred)
    enabled = [group for group in BUTTON_TARGETS if connections[group]["enabled"]]
    if not enabled:
        raise ValueError("Select a PWM fan or WS2815 strip for the momentary button")
    if target not in enabled:
        target = preferred if preferred in enabled else enabled[0]
    return {"gpio": (installed or config["button"])["gpio"], "target": target}


def defaults(config, runtime):
    bus = next(b for b in runtime["buses"] if b["id"] == config["sensor"]["bus"])
    return {"sensor": {"enabled": False, "bus": bus["id"], "sda": bus["sda"], "scl": bus["scl"],
                       "address": config["sensor"]["address"]},
            "fan": {"enabled": False, "pwm": config["fan"]["gpio"], "tach": config["fan"]["tachGpio"]},
            "encoder": {"enabled": False, **config["encoder"]},
            "strip": {"enabled": False, "data": config["strip"]["gpio"], "pixels": config["strip"]["pixels"],
                      "color": config["strip"]["color"]}}


def logging_buses(runtime, sensor):
    return [{**bus, "sda": sensor["sda"], "scl": sensor["scl"]}
            if sensor["enabled"] and bus["id"] == sensor["bus"] else bus for bus in runtime["buses"]]


def validate(value, transport, runtime, max_pixels, features=()):
    fields = {"sensor": {"sda", "scl", "bus", "address"}, "fan": {"pwm", "tach"}, "encoder": {"clk", "dt"},
              "strip": {"data", "pixels", "color"}}
    if not isinstance(value, dict) or set(value) - {"button"} != fields.keys():
        raise ValueError("Supply all Pico module wiring")
    pins = {"sensor": ("sda", "scl"), "fan": ("pwm", "tach"), "encoder": ("clk", "dt"), "strip": ("data",)}
    encoder = value["encoder"]
    if isinstance(encoder, dict) and "sw" in encoder:
        fields["encoder"].add("sw")
        pins["encoder"] += ("sw",)
        if "target" in encoder:
            fields["encoder"].add("target")
    used = []
    for group, keys in fields.items():
        module = value[group]
        if not isinstance(module, dict) or set(module) != keys | {"enabled"}:
            raise ValueError("Invalid wiring fields")
        if type(module["enabled"]) is not bool:
            raise ValueError("Enabled must be true or false")
        for key in pins[group]:
            gpio = module[key]
            if key == "tach" and gpio is None:
                continue
            if type(gpio) is not int or gpio not in pinout.HEADER:
                raise ValueError("Choose Pico header GPIOs")
            if module["enabled"]:
                used.append(gpio)
    if "button" in value:
        button = value["button"]
        if (not isinstance(button, dict) or set(button) != {"gpio", "target"}
                or type(button["gpio"]) is not int or button["gpio"] not in pinout.HEADER):
            raise ValueError("Choose a Pico header GPIO for the button")
        used.append(button["gpio"])
    for control in (value.get("button", {}), encoder):
        if "target" in control:
            target = control["target"]
            if target not in BUTTON_TARGETS or not value[target]["enabled"]:
                raise ValueError("Choose an enabled button target")
    sensor = value["sensor"]
    strip = value["strip"]
    if (type(strip["pixels"]) is not int or not 1 <= strip["pixels"] <= max_pixels
            or not isinstance(strip["color"], str) or not RGB_COLOR.fullmatch(strip["color"])):
        raise ValueError("Choose a valid WS2815 pixel count and RGB color")
    if type(sensor["bus"]) is not int or sensor["bus"] not in (0, 1) or type(sensor["address"]) is not int or not 0x18 <= sensor["address"] <= 0x1f:
        raise ValueError("Choose a hardware I²C bus and an MCP9808 address from 0x18 to 0x1f")
    if sensor["sda"] % 2 or not sensor["scl"] % 2 or any(p // 2 % 2 != sensor["bus"] for p in (sensor["sda"], sensor["scl"])):
        raise ValueError("SDA and SCL must support the selected hardware I²C bus")
    if len(set(used)) != len(used):
        raise ValueError("Each connection needs a separate GPIO")
    if transport == "esp8285" and set(used) & {runtime["espUart"]["tx"], runtime["espUart"]["rx"]}:
        raise ValueError("Leave the ESP8285 radio pins clear")
    if "i2c" in features and any(
            gpio in used for bus in runtime["buses"] if not sensor["enabled"] or bus["id"] != sensor["bus"]
            for gpio in (bus["sda"], bus["scl"])):
        raise ValueError("Leave the raw I²C logging pins clear")
    return deepcopy(value)
