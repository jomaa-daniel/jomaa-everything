"""Plan routes, validation probes and inventory from loaded module declarations."""
from __future__ import annotations

import re
import sys
from urllib.parse import urlsplit

import nodes
import settings
from modules.base import Module

RECEIVER = "deployment receiver"
NOT_FOUND = {"service": "http_status:404"}


def ordered_routes(modules: list[Module], config: dict) -> tuple[list[tuple[str, dict]], list[str]]:
    """Routes in module name order with static sites last; the first claim of a hostname and path wins.

    A whole-host route moves after the last path route for the same hostname.
    """
    claimed = {(config["webhook"]["hostname"], f"^{re.escape(settings.WEBHOOK_PATH)}$"): RECEIVER}
    accepted, conflicts = [], []
    for module in sorted(modules, key=lambda m: (m.route_priority, m.name)):
        for route in module.routes():
            key = (route["hostname"], route.get("path"))
            if key in claimed:
                conflicts.append(f"{route['hostname']} {route.get('path') or ''}".strip()
                                 + f": {module.name} conflicts with {claimed[key]}")
                continue
            claimed[key] = module.name
            accepted.append((module.name, route))
    last_path = {route["hostname"]: i for i, (_, route) in enumerate(accepted) if "path" in route}

    def position(item: tuple[int, tuple[str, dict]]) -> float:
        i, (_, route) = item
        last = last_path.get(route["hostname"], -1)
        return last + 0.5 if "path" not in route and last > i else i

    return [entry for _, entry in sorted(enumerate(accepted), key=position)], conflicts


def rules(routes: list[tuple[str, dict]], config: dict) -> tuple[list[dict], list[tuple[str, str, str]]]:
    """cloudflared ingress rules, receiver first and 404 last, and the requests that validate them."""
    host = config["webhook"]["hostname"]
    receiver = f"http://127.0.0.1:{config['webhook']['port']}"
    result = [{"hostname": host, "path": f"^{re.escape(settings.WEBHOOK_PATH)}$", "service": receiver}]
    probes = [(host, settings.WEBHOOK_PATH, receiver)]
    for _, route in routes:
        rule = {"hostname": route["hostname"], "service": route["origin"]}
        if "path" in route:
            rule["path"] = route["path"]
        result.append(rule)
        probes.extend((route["hostname"], probe, route["origin"]) for probe in route["probes"] or ["/"])
    return [*result, NOT_FOUND], probes


def service_entries(modules: list[Module]) -> dict:
    entries = {}
    for module in modules:
        module.collect_services(entries)
    return entries


def inventory(modules: list[Module], config: dict) -> dict:
    services = service_entries(sorted(modules, key=lambda m: m.name))
    routes, _ = ordered_routes([m for m in modules if m.name in services], config)
    return {
        "webhook": config["webhook"]["hostname"],
        "services": services,
        "routes": [{"hostname": route["hostname"], "service": name, "path": route.get("path"),
                    "probes": route["probes"]} for name, route in routes],
        "nodes": node_inventory(modules, config),
    }


def node_inventory(modules: list[Module], config: dict) -> list[dict]:
    """Enabled nodes and the health check each answers on a public route of its hostname.

    A node's health is the first health check among its selected services whose path is a public GET route, or
    null when it publishes none.
    """
    entries = []
    for node in nodes.catalog(config)["nodes"]:
        if not nodes.remote(node) or not node["enabled"]:
            continue
        public = {(method, path) for method, path in node["publicRoutes"]}
        try:
            selected = nodes.select(modules, node)
        except ValueError as error:
            print(f"node {node['id']} health is unavailable: {error}", file=sys.stderr, flush=True)
            selected = []
        checks = [entry["health"] for entry in service_entries(selected).values() if entry["health"] is not None]
        health = next((check for check in checks if ("GET", urlsplit(check["url"]).path) in public), None)
        entries.append({"id": node["id"], "name": node["name"], "hostname": node["hostname"], "health": health})
    return entries
