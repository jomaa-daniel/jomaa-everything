"""Reusable declared build steps for command and service modules."""
from pathlib import Path

from modules.base import Module
from modules.declarations import commands, expand
from modules.runtime import Context


class Buildable(Module):
    def validate(self) -> None:
        super().validate()
        commands(self.declaration["build"], "build")

    def build(self, ctx: Context, release: Path) -> None:
        for arguments in self.declaration["build"]:
            ctx.run(*expand(arguments, release), cwd=release / self.directory)
