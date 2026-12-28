"""One eligible module attempt, from build through verified publication or rollback."""
from __future__ import annotations

import sys

from module_state import ModuleJournal
from modules import Context, DeployError, Module
from outcomes import Status

Jobs = dict[str, str | None] | None


def unchanged(module: Module, fingerprint: str) -> bool:
    record = module.record
    return (not module.always and record is not None and not record["failed"]
            and record["fingerprint"] == fingerprint)


def restore(ctx: Context, module: Module, snapshot: dict) -> Status:
    ctx.begin()
    try:
        return Status(module.rollback(ctx, snapshot))
    except Exception as problem:
        print(f"{module.name} could not be restored: {problem}", file=sys.stderr, flush=True)
        return Status.UNRESTORED


def deploy(ctx: Context, module: Module, record: dict | None, jobs: Jobs) -> Status:
    module.record = record
    job = module.check_job()
    if jobs is not None and job is not None and jobs.get(job) != "success":
        print(f"{module.name}: {job} did not succeed; keeping the deployed version", flush=True)
        return Status.INELIGIBLE

    journal = ModuleJournal(ctx, module)
    try:
        ctx.begin()
        fingerprint = module.fingerprint(ctx)
        if unchanged(module, fingerprint):
            return Status.UNCHANGED
        print(f"Deploying {module.name}", flush=True)
        module.build(ctx, ctx.release)
        snapshot = module.snapshot(ctx)
        journal.stage(snapshot)
    except Exception as error:
        print(f"{module.name} failed: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
        journal.failed()
        return Status.FAILED

    try:
        module.activate(ctx, ctx.release)
        if not module.verify(ctx):
            raise DeployError(f"{module.name} did not pass its health check")
    except Exception as error:
        print(f"{module.name} failed: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
        result = restore(ctx, module, snapshot)
        journal.failed()
        return result

    journal.published(fingerprint)
    return Status.DEPLOYED
