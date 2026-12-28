"""Load and validate host, capture and device settings for one imaging operation."""
import json
import math
from pathlib import Path
import re
import pinout
import wiring
from pico_catalog import CATALOG, CONFIG_FILE, Feature, FeatureCatalog, ImageError, Radio

MAX_PERCENT = 100
MAX_GPIO = 28



def validate_setup(setup):
    if not isinstance(setup["group"], str) or not re.fullmatch(r"[a-z_][a-z0-9_-]*", setup["group"]):
        raise ImageError("Invalid setup.group")
    for key in ("udevRulesFile", "polkitRulesFile", "udevadm"):
        if not isinstance(setup[key], str) or not Path(setup[key]).is_absolute():
            raise ImageError("Invalid setup path: " + key)
    if Path(setup["udevRulesFile"]) == Path(setup["polkitRulesFile"]):
        raise ImageError("The policy destinations must differ")


def load_config(path=CONFIG_FILE):
    config = json.loads(Path(path).read_text())
    if pinout.header_pins(config.get("header")) != pinout.HEADER:
        raise ImageError("The image must use the board header from the current release")
    for key in ("commandTimeoutSeconds", "inspectionTimeoutSeconds", "flashTimeoutSeconds", "verificationSeconds", "usbTimeoutSeconds",
                "returnTimeoutSeconds", "pollMilliseconds", "historyLimit", "maxOutputBytes",
                "maxRequestBytes", "healthIntervalSeconds", "inspectionAttempts", "signalActivityMilliseconds"):
        if type(config.get(key)) is not int or config[key] <= 0:
            raise ImageError("Invalid imaging setting: " + key)
    if not 15 <= config["healthIntervalSeconds"] <= 3600:
        raise ImageError("Invalid health reporting interval")
    if config["defaultWifiTransport"] not in {radio.value for radio in Radio}:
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
    validate_setup(config["setup"])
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
    debug = config["debug"]
    if (set(debug) != {"sampleMilliseconds", "reportMilliseconds", "bufferSamples", "windowSamples", "leaseMilliseconds"}
            or any(type(v) is not int or v <= 0 for v in debug.values())
            or not debug["sampleMilliseconds"] <= debug["reportMilliseconds"] < debug["leaseMilliseconds"]
            or debug["bufferSamples"] * debug["sampleMilliseconds"] < debug["reportMilliseconds"]
            or debug["windowSamples"] < debug["bufferSamples"]):
        raise ImageError("Invalid debug capture settings")
    sensor = config.get("sensor")
    if not isinstance(sensor, dict) or set(sensor) != {"bus", "address"} or type(sensor["bus"]) is not int or sensor["bus"] not in (0, 1) or type(sensor["address"]) is not int or not 0x18 <= sensor["address"] <= 0x1f:
        raise ImageError("Invalid MCP9808 defaults")
    encoder = config.get("encoder")
    if (not isinstance(encoder, dict) or set(encoder) != {"clk", "dt"}
            or any(type(gpio) is not int or gpio not in pinout.HEADER for gpio in encoder.values())
            or encoder["clk"] == encoder["dt"]):
        raise ImageError("Invalid rotary encoder defaults")
    button = config.get("button")
    if (not isinstance(button, dict) or set(button) != {"gpio", "target", "debounceMilliseconds"}
            or type(button["gpio"]) is not int or button["gpio"] not in pinout.HEADER
            or button["target"] not in wiring.BUTTON_TARGETS
            or type(button["debounceMilliseconds"]) is not int or button["debounceMilliseconds"] <= 0):
        raise ImageError("Invalid momentary button defaults")
    max_steps = config["simulation"].get("maxEncoderSteps")
    if type(max_steps) is not int or max_steps <= 0:
        raise ImageError("Invalid virtual encoder step limit")
    strip = config["strip"]
    if (set(strip) != {"gpio", "pixels", "maxPixels", "color", "supplyVolts", "bitTimingNanoseconds", "resetMicroseconds"}
            or type(strip["gpio"]) is not int or strip["gpio"] not in pinout.HEADER
            or any(type(strip[key]) is not int or strip[key] <= 0
                   for key in ("pixels", "maxPixels", "supplyVolts", "resetMicroseconds"))
            or strip["pixels"] > strip["maxPixels"]
            or not isinstance(strip["color"], str) or not wiring.RGB_COLOR.fullmatch(strip["color"])
            or len(strip["bitTimingNanoseconds"]) != 4
            or any(type(value) is not int or value <= 0 for value in strip["bitTimingNanoseconds"])):
        raise ImageError("Invalid WS2815 strip settings")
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

    catalog = FeatureCatalog(config["features"])
    catalog.check(CATALOG)
    if catalog.alternatives(Feature.BUTTON) != {part.feature for part in wiring.MODULES if part.can_pause}:
        raise ImageError("Invalid momentary button outputs")
    return config
