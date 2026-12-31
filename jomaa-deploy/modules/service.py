"""User service declarations, activation and health-checked recovery."""
from __future__ import annotations

import re
from pathlib import Path

import settings
from modules.base import Module
from modules.build import Buildable
from modules.declarations import command, declared_routes, local_url, routes
from modules.runtime import Context
from modules.unit import ServiceUnit
from outcomes import Phase, Status


class Service(Buildable):
    """Build commands, a systemd user unit, restart, an HTTP health check and rollback."""

    kind = "Service"
    phase = Phase.SERVICES
    keys = (*Module.keys, "unit", "origin", "command", "build", "health", "routes")

    @classmethod
    def from_record(cls, record: dict) -> Service:
        """A saved component can extend Service. Restore only the fields this service type owns."""
        declaration = record["declaration"]
        if not isinstance(declaration, dict):
            raise ValueError("invalid saved service declaration")
        return cls(record["directory"], {k: v for k, v in declaration.items() if k in cls.keys})

    def validate(self) -> None:
        super().validate()
        d = self.declaration
        reserved = (settings.CONFIG["receiverUnit"], settings.CONFIG["tunnel"]["unit"])
        if not isinstance(d["unit"], str) or not re.fullmatch(r"jomaa-[a-z0-9-]+", d["unit"]) or d["unit"] in reserved:
            raise ValueError(f"invalid unit: {d['unit']!r}")
        local_url(d["origin"], ("http", "https", "ssh", "tcp"))
        command(d["command"])
        health = d["health"]
        if (not isinstance(health, dict) or set(health) != {"path", "json"} or not isinstance(health["path"], str)
                or not health["path"].startswith("/") or not isinstance(health["json"], dict)):
            raise ValueError("health declares a path and the JSON fields its answer must contain")
        routes(d["routes"])

    @property
    def unit(self) -> str:
        return self.declaration["unit"]

    @property
    def origin(self) -> str:
        return self.declaration["origin"]

    def health_check(self) -> dict:
        return {"url": self.origin + self.declaration["health"]["path"], "json": self.declaration["health"]["json"]}

    def routes(self) -> list[dict]:
        return declared_routes(self.declaration, self.origin)

    def collect_services(self, services: dict) -> None:
        services[self.name] = {"origin": self.origin, "health": self.health_check()}

    def collect_units(self, owners: dict[str, list[str]]) -> None:
        owners.setdefault(self.unit, []).append(self.directory)

    def contributors(self) -> tuple:
        return (*super().contributors(), ServiceUnit)

    def _unit(self, ctx: Context) -> ServiceUnit:
        return ServiceUnit(ctx, self.name, self.unit)

    def _start(self, ctx: Context, release: Path) -> None:
        self._unit(ctx).install(release, self.declaration["command"], self.directory)

    def snapshot(self, ctx: Context) -> dict:
        return self._unit(ctx).snapshot()

    def activate(self, ctx: Context, release: Path) -> None:
        self._start(ctx, release)
        previous = self.previous()
        if previous is not None and previous.unit != self.unit:
            previous._unit(ctx).stop()

    def verify(self, ctx: Context) -> bool:
        return ctx.wait_healthy(self.health_check())

    def previous(self) -> Service | None:
        if self.record is None or self.record["declaration"] is None:
            return None
        return Service.from_record(self.record)

    def rollback(self, ctx: Context, snapshot: dict) -> Status:
        previous = self.previous()
        if previous is None:
            self._unit(ctx).restore(snapshot)
            if snapshot["unit"] is None or self.verify(ctx):
                return Status.FAILED
            return Status.UNRESTORED
        if previous.unit != self.unit:
            self._unit(ctx).stop()
        previous._start(ctx, ctx.release_of(self.record["revision"]))
        return Status.FAILED if previous.verify(ctx) else Status.UNRESTORED

    def remove(self, ctx: Context, record: dict) -> None:
        if record["declaration"] is not None:
            Service.from_record(record)._unit(ctx).stop()
