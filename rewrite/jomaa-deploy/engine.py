"""Apply a node's declarations and publish a report for the verified release."""
from __future__ import annotations

import subprocess
import sys

import nodes
from activation import Jobs, deploy
from discovery import ENTRY, discover
from module_state import RECORD, instance, link_state, records, recover, remove
from modules import KINDS, Context, DeployError, Module, ingress
from modules.runtime import switch_link
from outcomes import SUCCESS, Phase, ReleaseStatus, Status


class Deployment:
    """Keep the live versions and report together as each module attempt settles."""

    def __init__(self, ctx: Context, jobs: Jobs):
        self.ctx = ctx
        self.jobs = jobs
        self.known = records(ctx.deploy_dir)
        modules, failures = discover(ctx.release)
        node = nodes.get(ctx.config, deploy_dir=ctx.deploy_dir)
        self.modules = nodes.select(modules, node)
        ctx.config = nodes.configuration(ctx.config, node)
        if node["modules"] is not None:
            directories = {m.directory for m in self.modules}
            directories.update(r["directory"] for r in self.known.values() if r["name"] in node["modules"])
            failures = {folder: error for folder, error in failures.items() if folder in directories}
        self.failures = failures
        selected = {m.name for m in self.modules}
        self.removed = [r for name, r in self.known.items() if name not in selected and r["directory"] not in failures]
        self.live: dict[str, Module] = {}
        self.results: dict[str, Status] = {}
        self.state_errors: dict[str, str] = {}

    def recover(self) -> None:
        self.results = recover(self.ctx, self.known, self.modules)
        for folder, error in self.failures.items():
            print(f"{folder} failed to load: {error}", file=sys.stderr, flush=True)
            records_here = [r for r in self.known.values() if r["directory"] == folder]
            if not records_here:
                self.results[folder] = Status.FAILED
            for record in records_here:
                self.results.setdefault(record["name"], Status.FAILED)
                previous = instance(record)
                if previous is not None:
                    self.live[record["name"]] = previous

        for module in [*self.modules, *self.live.values()]:
            try:
                link_state(self.ctx.release, self.ctx.source, module.state)
            except (DeployError, OSError) as error:
                self.state_errors[module.name] = str(error)

    def apply(self, module: Module) -> None:
        name = module.name
        record = self.known.get(name)
        if name in self.state_errors:
            print(f"{name} failed: {self.state_errors[name]}", file=sys.stderr, flush=True)
            status = Status.FAILED
        else:
            status = deploy(self.ctx, module, record, self.jobs)
        if status is Status.DEPLOYED:
            self.results[name] = status
            self.live[name] = module
            return
        if self.results.get(name) is not Status.UNRESTORED:
            self.results[name] = status
        previous = instance(record) if record is not None else None
        if previous is not None:
            self.live[name] = previous

    def phase(self, phase: Phase) -> None:
        for module in sorted((m for m in self.modules if m.phase == phase), key=lambda m: m.name):
            self.apply(module)
        for record in self.removed:
            if KINDS[record["kind"]].phase == phase:
                self.results[record["name"]] = remove(self.ctx, record)

    def publish_routes(self) -> dict:
        self.ctx.begin()
        live = list(self.live.values())
        report = ingress.apply(self.ctx, live)
        self.ctx.inventory = ingress.inventory(live, self.ctx.config)
        return report

    def finish(self, routes: dict) -> dict:
        engine = Status.FAILED
        if self_check(self.ctx):
            switch_link(self.ctx.deploy_dir / "current", self.ctx.release)
            engine = Status.DEPLOYED
        successful = (all(result in SUCCESS for result in self.results.values())
                      and not ingress.failed(routes) and engine is Status.DEPLOYED)
        return {"status": ReleaseStatus.DEPLOYED if successful else ReleaseStatus.PARTIAL,
                "modules": dict(sorted(self.results.items())), "ingress": routes, "engine": engine}


def activate(ctx: Context, jobs: Jobs) -> dict:
    deployment = Deployment(ctx, jobs)
    deployment.recover()
    deployment.phase(Phase.CHECKS)
    deployment.phase(Phase.SERVICES)
    deployment.phase(Phase.SITES)
    routes = deployment.publish_routes()
    deployment.phase(Phase.COMMANDS)
    return deployment.finish(routes)


def self_check(ctx: Context) -> bool:
    """Whether the release's own receiver loads, checked before the current pointer moves to it."""
    folder = ctx.release / "jomaa-deploy"
    try:
        subprocess.run([sys.executable, str(folder / "deploy.py"), "self-check"], cwd=folder, check=True,
                       timeout=ctx.config["selfCheckTimeoutSeconds"])
    except (OSError, subprocess.SubprocessError) as error:
        print(f"the receiver of {ctx.sha[:12]} failed its self-check; current stays where it was: {error}",
              file=sys.stderr, flush=True)
        return False
    return True
