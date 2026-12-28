"""Run a build and command on every activation, using the live route inventory."""
from __future__ import annotations

import json
from pathlib import Path

from modules.base import Module
from modules.build import Buildable
from modules.declarations import command, expand, relative_path
from modules.runtime import Context, atomic_write
from outcomes import Phase


class Command(Buildable):
    """Runs its build and command on every activation; a failure is not rolled back."""

    kind = "Command"
    phase = Phase.COMMANDS
    always = True
    keys = (*Module.keys, "build", "command", "inventory")

    def validate(self) -> None:
        super().validate()
        command(self.declaration["command"])
        if self.declaration["inventory"] is not None:
            relative_path(self.declaration["inventory"])

    def activate(self, ctx: Context, release: Path) -> None:
        if self.declaration["inventory"] is not None:
            atomic_write(release / self.directory / self.declaration["inventory"],
                         json.dumps(ctx.inventory, indent=2) + "\n")
        ctx.run(*expand(self.declaration["command"], release), cwd=release / self.directory)
