"""Base lifecycle and validation shared by all deployable components."""
from __future__ import annotations

import abc
import inspect
import json
from pathlib import Path

from modules import fingerprint
from modules.declarations import DECLARATION, NAME, commands, expand, relative_path
from modules.runtime import Context, switch_link, unit_text
from outcomes import Phase, Status


class Module(abc.ABC):
    """A deployable part of the repository, declared by <directory>/deploy.json.

    Defining a subclass registers it. The engine imports every top-level
    deploy_module.py and instantiates the registered classes defined there.
    """

    registry: list[type[Module]] = []
    kind = "Module"
    phase = Phase.CHECKS
    always = False
    job: str | None = None
    keys: tuple[str, ...] = ("name", "inputs", "checks", "state")

    def __init_subclass__(cls, **kwargs: object) -> None:
        super().__init_subclass__(**kwargs)
        if not inspect.isabstract(cls):
            Module.registry.append(cls)

    def __init__(self, directory: str, declaration: object, root: Path | None = None):
        self.directory = relative_path(directory)
        self.root = root
        self.record: dict | None = None
        if not isinstance(declaration, dict) or set(declaration) != set(self.keys):
            raise ValueError(f"{directory}/{DECLARATION} requires exactly: {', '.join(self.keys)}")
        self.declaration = declaration
        self.validate()

    @classmethod
    def load(cls, root: Path, directory: str) -> Module:
        return cls(directory, json.loads((root / directory / DECLARATION).read_text()), root)

    @classmethod
    def from_record(cls, record: dict) -> Module:
        return cls(record["directory"], record["declaration"])

    @property
    def name(self) -> str:
        return self.declaration["name"]

    @property
    def inputs(self) -> list[str]:
        return self.declaration.get("inputs", [])

    @property
    def checks(self) -> list[list[str]]:
        return self.declaration.get("checks", [])

    @property
    def state(self) -> list[str]:
        return self.declaration.get("state", [])

    name_pattern = NAME

    def validate(self) -> None:
        name = self.declaration["name"]
        if not isinstance(name, str) or not self.name_pattern.fullmatch(name):
            raise ValueError(f"invalid module name: {name!r}")
        if "inputs" in self.keys:
            if not isinstance(self.inputs, list):
                raise ValueError("inputs must be an array of paths")
            for path in self.inputs:
                relative_path(path)
        if "checks" in self.keys:
            commands(self.checks, "checks")
        if "state" in self.keys:
            state = self.state
            if not isinstance(state, list) or len(set(map(str, state))) != len(state):
                raise ValueError("state must be a list of unique paths")
            for entry in state:
                if (not isinstance(entry, str) or Path(entry).is_absolute()
                        or any(x in ("", ".", "..") for x in entry.split("/"))
                        or not entry.startswith(self.directory + "/")):
                    raise ValueError(f"state paths must be inside {self.directory}: {entry!r}")
                if any(other != entry and other.startswith(entry + "/") for other in state):
                    raise ValueError("state paths cannot contain one another")

    def paths(self) -> list[str]:
        """Repository paths whose content the module deploys."""
        return [self.directory, *self.inputs]

    def objects(self, repo: Path, sha: str) -> dict[str, str]:
        owned = {path for child in self.children() for path in child.paths()}
        return fingerprint.folder_inputs(repo, sha, self.directory, owned, self.inputs)

    def contributors(self) -> tuple:
        return (*type(self).__mro__, Context, relative_path, fingerprint)

    def code(self, release: Path) -> dict[str, str]:
        return fingerprint.implementation(release, self.contributors())

    def state_files(self, source: Path) -> dict[str, str]:
        return {name: fingerprint.digest(source / name) for name in self.state if (source / name).is_file()}

    def fingerprint(self, ctx: Context) -> str:
        return fingerprint.fingerprint(self.kind, self.objects(ctx.repo, ctx.sha), self.code(ctx.release),
                                       self.state_files(ctx.source), self.declaration)

    def collect_services(self, services: dict) -> None:
        """Add services that appear in the live health inventory."""

    def collect_units(self, owners: dict[str, list[str]]) -> None:
        """Reserve the names of user units supplied by this module."""

    @property
    def route_priority(self) -> int:
        return 0

    def check_job(self) -> str | None:
        """The GitHub Actions job whose success makes the module eligible, if it has checks."""
        if self.job is not None:
            return self.job
        return f"check ({self.name})" if self.checks else None

    def routes(self) -> list[dict]:
        """Public routes: hostname, optional path, declared probes (or None) and origin."""
        return []

    def children(self) -> list[Module]:
        return []

    def build(self, ctx: Context, release: Path) -> None:
        pass

    def snapshot(self, ctx: Context) -> dict:
        """What activate() will replace, as JSON, saved before it runs and given to rollback()."""
        return {}

    def activate(self, ctx: Context, release: Path) -> None:
        pass

    def verify(self, ctx: Context) -> bool:
        return True

    def rollback(self, ctx: Context, snapshot: dict) -> str:
        """Restore self.record's version, or what the snapshot describes, and return the module status."""
        return Status.FAILED

    def remove(self, ctx: Context, record: dict) -> None:
        pass
