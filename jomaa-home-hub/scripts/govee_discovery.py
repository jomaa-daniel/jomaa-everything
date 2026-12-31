"""Discover candidate devices and extract supported light capabilities."""
from __future__ import annotations

from enum import Enum
import json
import os
import urllib.error
import urllib.request

from hub_client import CLIENT, DOMAIN, Driver, HubError, NoRedirect


class Control(Enum):
    POWER = "powerSwitch"
    BRIGHTNESS = "brightness"
    COLOR = "colorRgb"
    TEMPERATURE = "colorTemperatureK"


def is_light(raw):
    return raw.get("type") == "devices.types.light"


def govee_devices(env: dict[str, str]) -> list[dict]:
    """Read the Govee account's device inventory."""
    key = env.get("GOVEE_API_KEY", "")
    if not key:
        raise HubError("GOVEE_API_KEY is not set in the hub's .env or environment")
    url = os.environ.get("GOVEE_BASE_URL", DOMAIN["govee"]["baseURL"]).rstrip("/")
    request = urllib.request.Request(url + "/router/api/v1/user/devices", headers={"Govee-API-Key": key})
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=CLIENT["requestSeconds"]) as response:
            limit = DOMAIN["govee"]["maxBytes"]
            content = response.read(limit + 1)
            if len(content) > limit:
                raise HubError("Govee discovery response is too large")
            out = json.loads(content)
    except urllib.error.HTTPError as err:
        raise HubError(f"Govee discovery failed: HTTP {err.code}") from None
    except (urllib.error.URLError, OSError):
        raise HubError("can't reach Govee for device discovery") from None
    if not isinstance(out, dict) or out.get("code") != 200 or not isinstance(out.get("data"), list):
        raise HubError("Govee discovery returned an unsuccessful or invalid device list")
    if not all(isinstance(d, dict) for d in out["data"]):
        raise HubError("Govee discovery returned invalid devices")
    return out["data"]


def govee_light(raw: dict, device_id: str, name: str | None) -> dict:
    """Build a config entry for a Govee light the driver can fully control."""
    if not is_light(raw):
        raise HubError("device is not a Govee light")
    capabilities = raw.get("capabilities", [])
    if not isinstance(capabilities, list) or not all(isinstance(c, dict) for c in capabilities):
        raise HubError("Govee device has invalid capabilities")
    controls = {}
    for capability in capabilities:
        try:
            control = Control(capability.get("instance"))
        except ValueError:
            continue
        controls.setdefault(control, capability)
    if not all(control in controls for control in Control):
        raise HubError("light needs power, brightness, RGB and white temperature support")
    temperature = controls[Control.TEMPERATURE]
    parameters = temperature.get("parameters", {})
    bounds = parameters.get("range", {}) if isinstance(parameters, dict) else {}
    if not isinstance(bounds, dict):
        raise HubError("Govee light has no valid white temperature range")
    low, high = bounds.get("min"), bounds.get("max")
    if type(low) is not int or type(high) is not int or not 0 < low < high:
        raise HubError("Govee light has no valid white temperature range")
    if not isinstance(raw.get("sku"), str) or not isinstance(raw.get("device"), str):
        raise HubError("Govee light has no sku or device address")
    label = name or raw.get("deviceName")
    if not isinstance(label, str) or not label.strip():
        raise HubError("light needs --name")
    return {
        "id": device_id, "name": label.strip(), "driver": Driver.GOVEE.value,
        "sku": raw["sku"], "device": raw["device"], "minKelvin": low, "maxKelvin": high,
    }
