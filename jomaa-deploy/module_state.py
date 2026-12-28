"""Durable per-module records, rollback snapshots and runtime links."""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

from modules import KINDS, Context, DeployError, Module
from modules.runtime import atomic_write, switch_link
from outcomes import Status

RECORD = "record.json"
PENDING = "pending.json"


def link_state(release: Path, source: Path, paths: list[str]) -> None:
    """Link runtime state paths of the local checkout into the release."""
    for name in paths:
        original = source / name
        if not original.exists():
            raise DeployError(f"missing local runtime state: {original}")
        destination = release / name
        if destination.is_symlink() and destination.resolve() == original.resolve():
            continue
        if destination.exists() or destination.is_symlink():
            raise DeployError(f"runtime state must not be tracked: {name}")
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.symlink_to(original.resolve(), target_is_directory=original.is_dir())


def records(deploy_dir: Path) -> dict[str, dict]:
    found = {}
    for path in sorted((deploy_dir / "modules").glob(f"*/{RECORD}")):
        record = json.loads(path.read_text())
        found[record["name"]] = record
    return found


def save(ctx: Context, record: dict) -> None:
    atomic_write(ctx.deploy_dir / "modules" / record["name"] / RECORD, json.dumps(record, indent=2) + "\n")


def instance(record: dict) -> Module | None:
    """The module as recorded, or None when no version of it is live or the record no longer loads."""
    if record["declaration"] is None:
        return None
    try:
        return KINDS[record["kind"]].from_record(record)
    except (KeyError, TypeError, ValueError) as error:
        print(f"the record of {record['name']} does not load: {error}", file=sys.stderr, flush=True)
        return None


def failed_record(module: Module) -> dict:
    return {"name": module.name, "kind": module.kind, "directory": module.directory,
            "revision": None, "fingerprint": None, "declaration": None,
            **(module.record or {}), "failed": True}


class ModuleJournal:
    """A pending snapshot is removed only after writing the resulting record."""

    def __init__(self, ctx: Context, module: Module):
        self.ctx = ctx
        self.module = module
        self.pending = ctx.deploy_dir / "modules" / module.name / PENDING
        self.pointer = ctx.pointer(module.name)
        self.before = self.pointer.resolve() if self.pointer.exists() else None

    def stage(self, snapshot: dict) -> None:
        data = {"revision": self.ctx.sha, "snapshot": snapshot}
        atomic_write(self.pending, json.dumps(data, indent=2) + "\n")

    def failed(self) -> None:
        save(self.ctx, failed_record(self.module))
        self.pending.unlink(missing_ok=True)

    def published(self, fingerprint: str) -> None:
        if self.before is not None and self.before != self.ctx.release:
            switch_link(self.pointer.with_name("previous"), self.before)
        switch_link(self.pointer, self.ctx.release)
        module = self.module
        save(self.ctx, {"name": module.name, "kind": module.kind, "directory": module.directory,
                        "revision": self.ctx.sha, "fingerprint": fingerprint,
                        "declaration": module.declaration, "failed": False})
        self.pending.unlink(missing_ok=True)


def restore(ctx: Context, record: dict | None, candidate: Module | None, snapshot: dict) -> Status:
    ctx.begin()
    module = instance(record) if record is not None and record["declaration"] is not None else candidate
    if module is None:
        raise DeployError("neither its record nor this release declares a module to restore")
    module.record = record
    return Status(module.rollback(ctx, snapshot))


def recover(ctx: Context, known: dict[str, dict], modules: list[Module]) -> dict[str, Status]:
    """Recover unfinished attempts before any build can observe the interrupted version."""
    results = {}
    candidates = {module.name: module for module in modules}
    for path in sorted((ctx.deploy_dir / "modules").glob(f"*/{PENDING}")):
        name = path.parent.name
        pending = json.loads(path.read_text())
        record = known.get(name)
        candidate = candidates.get(name)
        print(f"{name} stopped while deploying {pending['revision'][:12]}; restoring what it replaced",
              file=sys.stderr, flush=True)
        try:
            results[name] = restore(ctx, record, candidate, pending["snapshot"])
        except Exception as error:
            print(f"{name} could not be restored: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            results[name] = Status.UNRESTORED
        if record is None and candidate is not None:
            record = failed_record(candidate)
        if record is not None:
            known[name] = {**record, "failed": True}
            save(ctx, known[name])
        path.unlink()
    return results


def remove(ctx: Context, record: dict) -> Status:
    try:
        ctx.begin()
        module = instance(record)
        if module is not None:
            module.remove(ctx, record)
        shutil.rmtree(ctx.deploy_dir / "modules" / record["name"])
        return Status.REMOVED
    except Exception as error:
        print(f"{record['name']} could not be removed: {error}", file=sys.stderr, flush=True)
        return Status.FAILED
