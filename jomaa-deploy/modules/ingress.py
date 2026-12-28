"""Reconcile the tunnel and DNS for the selected node's active modules."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import nodes
import routing
import settings
from modules.base import Module
from modules.declarations import expand
from modules.routes import inventory, node_inventory, ordered_routes, rules
from modules.runtime import Context, atomic_write, unit_text
from routing import Change


def tunnel_unit(ctx: Context) -> str:
    current = ctx.deploy_dir / "current"
    return unit_text(expand(["{python}", "{release}/jomaa-deploy/boot.py", "tunnel"], current),
                     current / "jomaa-deploy", {})


def apply(ctx: Context, modules: list[Module]) -> dict:
    routes, conflicts = ordered_routes(modules, ctx.config)
    tunnel = ctx.source / ctx.config["tunnel"]["directory"] / "tunnel.yml"
    tunnel_result = update_tunnel(ctx, routes, tunnel)
    desired = {ctx.config["webhook"]["hostname"], *(route["hostname"] for _, route in routes)}
    dns = reconcile(ctx, tunnel, desired)
    retired = retire(ctx, desired, {host for host in desired if dns.get(host) != Change.FAILED})
    return {"tunnel": tunnel_result, "conflicts": conflicts, "dns": dns, "retired": retired}


def update_tunnel(ctx: Context, routes: list[tuple[str, dict]], tunnel: Path) -> Change:
    config = ctx.config
    unit_name = config["tunnel"]["unit"] + ".service"
    try:
        ingress, probes = rules(routes, config)
        content = routing.prepare(tunnel.parent / "cloudflared", tunnel, ingress, probes,
                                  config["tunnel"]["validateTimeoutSeconds"])
        unit_path = ctx.unit_dir / unit_name
        unit = tunnel_unit(ctx)
        content_changed = content != tunnel.read_text()
        unit_changed = not unit_path.exists() or unit_path.read_text() != unit
        if content_changed:
            atomic_write(tunnel, content)
        if unit_changed:
            ctx.unit_dir.mkdir(parents=True, exist_ok=True)
            unit_path.write_text(unit)
            ctx.systemctl("daemon-reload")
        if not (content_changed or unit_changed):
            return Change.UNCHANGED
        ctx.systemctl("enable", unit_name)
        ctx.systemctl("restart", unit_name)
        return Change.UPDATED
    except Exception as error:
        print(f"tunnel ingress failed: {error}", file=sys.stderr, flush=True)
        return Change.FAILED


def dns_client(ctx: Context, tunnel: Path) -> routing.DNS:
    env = settings.load_env(ctx.source / ctx.config["cloudflare"]["env"])
    return routing.DNS(ctx.cloudflare(env.get("CLOUDFLARE_API_TOKEN", "")), routing.tunnel_id(tunnel))


def reconcile(ctx: Context, tunnel: Path, desired: set[str]) -> dict[str, Change]:
    hosts_file = ctx.deploy_dir / "ingress.json"
    previous = set(json.loads(hosts_file.read_text())["hosts"]) if hosts_file.exists() else set()
    try:
        result = dns_client(ctx, tunnel).reconcile(desired, previous)
    except Exception as error:
        print(f"DNS reconciliation failed: {error}", file=sys.stderr, flush=True)
        result = {host: Change.FAILED for host in sorted(desired | previous)}
    kept = desired | {host for host in previous - desired if result.get(host) == Change.FAILED}
    atomic_write(hosts_file, json.dumps({"hosts": sorted(kept)}) + "\n")
    return result


def retire(ctx: Context, desired: set[str], reconciled: set[str]) -> dict:
    """On the gateway, delete the DNS records of nodes that are disabled or no longer in the catalog.

    Zones are searched through the hosts whose own records reconciled and through every catalog node hostname.
    """
    config = ctx.config
    if not nodes.gateway(nodes.get(config, deploy_dir=ctx.deploy_dir)):
        return {"status": Change.SKIPPED, "records": {}}
    remote = [node for node in nodes.catalog(config)["nodes"] if nodes.remote(node)]
    enabled = {node["hostname"] for node in remote if node["enabled"]}
    try:
        tunnel = ctx.source / config["tunnel"]["directory"] / "tunnel.yml"
        dns = dns_client(ctx, tunnel)
        records = dns.retire(reconciled | {node["hostname"] for node in remote}, desired, enabled,
                             config["cloudflare"]["pageSize"])
    except Exception as error:
        print(f"retiring node DNS failed: {error}", file=sys.stderr, flush=True)
        return {"status": Change.FAILED, "records": {}}
    return {"status": Change.FAILED if Change.FAILED in records.values() else Change.OK, "records": records}


def failed(result: dict) -> bool:
    return (result["tunnel"] == Change.FAILED or bool(result["conflicts"])
            or any(status in (Change.CONFLICT, Change.FAILED) for status in result["dns"].values())
            or result["retired"]["status"] == Change.FAILED)
