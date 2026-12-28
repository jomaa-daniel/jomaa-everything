"""Pin assignment rules for an installed board, its image and the simulator."""
from copy import deepcopy
from dataclasses import dataclass
import re
import pinout
from pico_catalog import Feature, Radio, CATALOG

RGB_COLOR = re.compile(r"#[0-9a-f]{6}")


def _pin(gpio):
    if type(gpio) is not int or gpio not in pinout.HEADER:
        raise ValueError("Choose Pico header GPIOs")
    return gpio


@dataclass(frozen=True)
class Module:
    group: str
    feature: Feature
    pins: tuple
    settings: tuple = ()
    can_pause: bool = False

    def signals(self, part):
        return self.pins

    def keys(self, part):
        return {"enabled", *self.signals(part), *self.settings}

    def assigned(self, value):
        part = value[self.group]
        if not isinstance(part, dict) or set(part) != self.keys(part):
            raise ValueError("Invalid wiring fields")
        if type(part["enabled"]) is not bool:
            raise ValueError("Enabled must be true or false")
        for key in self.signals(part):
            if self.feature is Feature.FAN and key == "tach" and part[key] is None:
                continue
            gpio = _pin(part[key])
            if part["enabled"]:
                yield gpio

    def configure(self, connections, selected, installed):
        enabled = self.feature in selected
        previous = installed.get(self.group)
        if enabled and previous and previous["enabled"]:
            connections[self.group] = previous.copy()
        connections[self.group]["enabled"] = enabled


class Encoder(Module):
    def signals(self, part):
        return (*self.pins, "sw") if "sw" in part else self.pins

    def keys(self, part):
        fields = super().keys(part)
        if "sw" in part and "target" in part:
            fields.add("target")
        return fields


SENSOR = Module("sensor", Feature.SENSOR, ("sda", "scl"), ("bus", "address"))
FAN = Module("fan", Feature.FAN, ("pwm", "tach"), can_pause=True)
ENCODER = Encoder("encoder", Feature.ENCODER, ("clk", "dt"))
STRIP = Module("strip", Feature.STRIP, ("data",), ("pixels", "color"), can_pause=True)
MODULES = (SENSOR, FAN, ENCODER, STRIP)
BUTTON_TARGET_FEATURES = frozenset(f.value for f in CATALOG.alternatives(Feature.BUTTON))
MODULE_FEATURES = {part.group: part.feature.value for part in MODULES}
BUTTON_TARGETS = tuple(part.group for part in MODULES if part.feature in CATALOG.alternatives(Feature.BUTTON))


def active_features(value):
    features = {part.feature for part in MODULES if value[part.group]["enabled"]}
    if "button" in value:
        features.add(Feature.BUTTON)
    return features


def check_target(control, wiring):
    target = control["target"]
    if target not in BUTTON_TARGETS or not wiring[target]["enabled"]:
        raise ValueError("Choose an enabled button target")


def checked_button(button, wiring):
    if not isinstance(button, dict) or button.keys() != {"gpio", "target"}:
        raise ValueError("Choose a Pico header GPIO for the button")
    check_target(button, wiring)
    return _pin(button["gpio"])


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


class Board:
    def __init__(self, transport, runtime, max_pixels, features=()):
        self.radio = Radio(transport)
        self.runtime = runtime
        self.max_pixels = max_pixels
        self.selected = frozenset(Feature(name) for name in features)

    def _check_reserved(self, assigned, sensor):
        if len(set(assigned)) != len(assigned):
            raise ValueError("Each connection needs a separate GPIO")
        if self.radio is Radio.EXTERNAL:
            uart = self.runtime["espUart"]
            if uart["tx"] in assigned or uart["rx"] in assigned:
                raise ValueError("Leave the ESP8285 radio pins clear")
        if Feature.CAPTURE in self.selected:
            for bus in self.runtime["buses"]:
                if sensor["enabled"] and sensor["bus"] == bus["id"]:
                    continue
                if bus["sda"] in assigned or bus["scl"] in assigned:
                    raise ValueError("Leave the raw I²C logging pins clear")

    def validate(self, value):
        if not isinstance(value, dict) or set(value) - {"button"} != {part.group for part in MODULES}:
            raise ValueError("Supply all Pico module wiring")
        assigned = [pin for part in MODULES for pin in part.assigned(value)]
        if "target" in value[ENCODER.group]:
            check_target(value[ENCODER.group], value)
        if "button" in value:
            assigned.append(checked_button(value["button"], value))
        sensor = value[SENSOR.group]
        strip = value[STRIP.group]
        if (type(strip["pixels"]) is not int or not 1 <= strip["pixels"] <= self.max_pixels
                or not isinstance(strip["color"], str) or not RGB_COLOR.fullmatch(strip["color"])):
            raise ValueError("Choose a valid WS2815 pixel count and RGB color")
        if (type(sensor["bus"]) is not int or sensor["bus"] not in (0, 1)
                or type(sensor["address"]) is not int or not 0x18 <= sensor["address"] <= 0x1f):
            raise ValueError("Choose a hardware I²C bus and an MCP9808 address from 0x18 to 0x1f")
        if (sensor["sda"] % 2 or not sensor["scl"] % 2
                or any(p // 2 % 2 != sensor["bus"] for p in (sensor["sda"], sensor["scl"]))):
            raise ValueError("SDA and SCL must support the selected hardware I²C bus")
        self._check_reserved(assigned, sensor)
        return deepcopy(value)

    def configure(self, value):
        connections = self.validate(value)
        if not active_features(connections).issubset(self.selected):
            raise ValueError("Configure only functions imaged on this Pico")
        return connections

    def image(self, config, request, installed):
        if "wiring" in request:
            connections = request["wiring"]
        else:
            connections = defaults(config, self.runtime)
            for part in MODULES:
                part.configure(connections, self.selected, installed)
            if Feature.BUTTON in self.selected:
                connections["button"] = button_defaults(config, connections, installed.get("button"))
        connections = self.validate(connections)
        wired = {Feature.BUTTON, *(part.feature for part in MODULES)}
        if active_features(connections) != self.selected & wired:
            raise ValueError("Wiring must match the selected functions")
        return connections


def validate(value, transport, runtime, max_pixels, features=()):
    return Board(transport, runtime, max_pixels, features).validate(value)
