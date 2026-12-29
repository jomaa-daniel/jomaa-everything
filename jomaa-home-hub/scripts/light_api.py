"""Translate local light operations into the hub's HTTP protocol."""
from __future__ import annotations

from urllib.parse import quote

from hub_client import CLIENT, DEPLOY, Driver, Hub, HubError


def health(hub: Hub):
    return hub.request("GET", DEPLOY["health"]["path"], timeout=CLIENT["statusSeconds"])


def targets(hub: Hub):
    return hub.call("GET", "/api/targets")["targets"]


def verify_registration(hub: Hub, device_id: str, room_id: str | None):
    inventory = {entry["id"]: entry for entry in targets(hub)}
    try:
        Driver(inventory[device_id]["kind"])
    except (KeyError, ValueError):
        raise HubError("light is missing from the running hub") from None
    if room_id and device_id not in inventory.get(room_id, {}).get("members", []):
        raise HubError("room membership is missing from the running hub")
    report = state(hub, device_id)
    if report.get("failed"):
        raise HubError(f"state could not be read: {report['failed']}")


def state(hub: Hub, identifier: str):
    return hub.call("GET", f"/api/targets/{quote(identifier, safe='')}/state")


def power(hub: Hub, identifier: str, enabled: bool):
    return hub.call("POST", f"/api/targets/{quote(identifier, safe='')}/command", {"on": enabled})


def nodes(hub: Hub):
    return hub.call("GET", "/api/matter/nodes")["nodes"]


def discover(hub: Hub):
    return hub.call("GET", "/api/matter/discover")


def configure_wifi(hub: Hub, ssid: str, password: str):
    hub.call("POST", "/api/matter/wifi", {"ssid": ssid, "password": password})


def configure_thread(hub: Hub, dataset: str):
    hub.call("POST", "/api/matter/thread", {"dataset": dataset})


def commission(hub: Hub, code: str, network_only: bool):
    result = hub.call("POST", "/api/matter/commission", {"code": code, "networkOnly": network_only},
                      timeout=CLIENT["commissionSeconds"])
    return result["node"]["node_id"]
