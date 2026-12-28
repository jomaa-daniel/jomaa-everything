"""One module's time budget, process execution, atomic files and local health requests."""
from __future__ import annotations

import json
import math
import os
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

import settings
from cloudflare_api import Cloudflare


class DeployError(Exception):
    pass


def switch_link(link: Path, destination: Path) -> None:
    link.parent.mkdir(parents=True, exist_ok=True)
    tmp = link.with_name(link.name + ".new")
    tmp.unlink(missing_ok=True)
    tmp.symlink_to(destination, target_is_directory=True)
    os.replace(tmp, link)


def atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, prefix=".deploy-", delete=False) as file:
        temp = Path(file.name)
        file.write(content)
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def quote(value: str) -> str:
    return json.dumps(value.replace("%", "%%"))


def unit_text(arguments: list[str], working_directory: Path, environment: dict[str, str]) -> str:
    """A systemd user unit that runs and restarts one command."""
    lines = [f"Environment={quote(f'{key}={value}')}\n" for key, value in environment.items()]
    return ("[Unit]\nDescription=Jomaa deployed service\nAfter=network-online.target\n"
            "[Service]\nType=simple\n" + "".join(lines)
            + f"WorkingDirectory={str(working_directory).replace('%', '%%')}\n"
            f"ExecStart={' '.join(quote(arg) for arg in arguments)}\nRestart=always\nRestartSec=2\n"
            "[Install]\nWantedBy=default.target\n")


class SiteMap:
    """The host to directory map that the static server re-reads when it changes."""

    def __init__(self, path: Path):
        self.path = path

    def load(self) -> dict[str, str]:
        return json.loads(self.path.read_text()) if self.path.exists() else {}

    def set(self, host: str, directory: Path | None) -> None:
        sites = self.load()
        if directory is None:
            sites.pop(host, None)
        else:
            sites[host] = str(directory)
        atomic_write(self.path, json.dumps(dict(sorted(sites.items())), indent=2) + "\n")


class Context:
    """Paths, settings, commands and health checks shared by modules during one activation."""

    def __init__(self, source: Path, deploy_dir: Path, release: Path, sha: str, repo: Path,
                 config: dict | None = None, unit_dir: Path | None = None):
        self.source = source
        self.deploy_dir = deploy_dir
        self.release = release
        self.sha = sha
        self.repo = repo
        self.config = config or settings.CONFIG
        self.unit_dir = unit_dir or settings.path(self.config["unitDirectory"])
        self.sites = SiteMap(settings.site_map(deploy_dir))
        self.inventory: dict | None = None
        self.deadline = math.inf

    def begin(self) -> None:
        """Start the per-module time budget."""
        self.deadline = time.monotonic() + self.config["moduleTimeoutSeconds"]

    def timeout(self, limit: float) -> float:
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("the module ran out of time")
        return min(limit, remaining)

    def run(self, *args: str, cwd: Path | None = None) -> None:
        subprocess.run(args, cwd=cwd, check=True, timeout=self.timeout(self.config["commandTimeoutSeconds"]))

    def systemctl(self, *args: str) -> None:
        self.run("systemctl", "--user", *args)

    def release_of(self, revision: str) -> Path:
        return self.deploy_dir / "releases" / revision

    def pointer(self, name: str) -> Path:
        return self.deploy_dir / "modules" / name / "current"

    def cloudflare(self, token: str) -> Cloudflare:
        """A Cloudflare client whose requests count against the current module budget."""
        return Cloudflare(token, self.config["cloudflare"]["api"],
                          lambda: self.timeout(self.config["cloudflare"]["timeoutSeconds"]))

    def request(self, check: dict):
        """Open check["url"] without a proxy, with the deployment's User-Agent and check["host"] as Host if given."""
        headers = {"User-Agent": self.config["userAgent"]}
        if "host" in check:
            headers["Host"] = check["host"]
        request = urllib.request.Request(check["url"], headers=headers)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        return opener.open(request, timeout=self.config["healthRequestTimeoutSeconds"])

    def fetch(self, check: dict) -> bytes | None:
        """The body of one HTTP request answered with status 200, or None."""
        try:
            with self.request(check) as response:
                return response.read() if response.status == 200 else None
        except urllib.error.HTTPError as error:
            error.close()
            return None
        except (OSError, ValueError):
            return None

    def healthy(self, check: dict) -> bool:
        """One HTTP request: status 200 and, when given, matching JSON fields."""
        try:
            with self.request(check) as response:
                if response.status != 200:
                    return False
                if check.get("json"):
                    result = json.load(response)
                    return isinstance(result, dict) and all(result.get(k) == v for k, v in check["json"].items())
                return True
        except (OSError, ValueError):
            return False

    def wait_healthy(self, check: dict) -> bool:
        deadline = time.monotonic() + self.timeout(self.config["healthWaitSeconds"])
        while True:
            if self.healthy(check):
                return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(1)
