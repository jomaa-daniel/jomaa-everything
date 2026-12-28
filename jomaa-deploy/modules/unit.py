"""Read, install and restore one systemd user unit and its release link."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from modules.declarations import expand
from modules.runtime import Context, switch_link, unit_text


@dataclass(frozen=True)
class ServiceUnit:
    ctx: Context
    name: str
    unit: str

    @property
    def path(self) -> Path:
        return self.ctx.unit_dir / f"{self.unit}.service"

    @property
    def pointer(self) -> Path:
        return self.ctx.pointer(self.name)

    def snapshot(self) -> dict:
        return {"pointer": str(self.pointer.resolve()) if self.pointer.exists() else None,
                "unit": self.path.read_text() if self.path.exists() else None}

    def install(self, release: Path, command: list[str], directory: str) -> None:
        switch_link(self.pointer, release)
        self.ctx.unit_dir.mkdir(parents=True, exist_ok=True)
        self.path.write_text(unit_text(expand(command, self.pointer), self.pointer / directory,
                                      {"JOMAA_DEPLOY_HOME": str(self.ctx.deploy_dir)}))
        self.ctx.systemctl("daemon-reload")
        self.ctx.systemctl("enable", self.path.name)
        self.ctx.systemctl("restart", self.path.name)

    def stop(self) -> None:
        self.ctx.systemctl("disable", "--now", self.path.name)
        self.path.unlink(missing_ok=True)
        self.ctx.systemctl("daemon-reload")

    def restore(self, snapshot: dict) -> None:
        if snapshot["pointer"] is None:
            self.pointer.unlink(missing_ok=True)
        else:
            switch_link(self.pointer, Path(snapshot["pointer"]))
        if snapshot["unit"] is None:
            self.stop()
            return
        self.path.write_text(snapshot["unit"])
        self.ctx.systemctl("daemon-reload")
        self.ctx.systemctl("restart", self.path.name)
