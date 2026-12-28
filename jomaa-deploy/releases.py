"""Extract immutable Git revisions and retain releases still referenced by deployment."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from modules import DeployError
from modules.runtime import atomic_write
from settings import CONFIG

RELEASE_TEMP = "release-"


def is_ancestor(repo: Path, ancestor: str, descendant: str) -> bool:
    result = subprocess.run(["git", "-C", str(repo), "merge-base", "--is-ancestor", ancestor, descendant],
                            timeout=CONFIG["gitTimeoutSeconds"])
    if result.returncode not in (0, 1):
        raise DeployError("could not compare deployment revisions")
    return result.returncode == 0


def extract_release(repo: Path, sha: str, deploy_dir: Path) -> Path:
    """Extract the repository revision into its release directory."""
    releases = deploy_dir / "releases"
    releases.mkdir(parents=True, exist_ok=True)
    target = releases / sha
    if target.exists():
        if (target / ".revision").read_text().strip() != sha:
            raise DeployError(f"existing release {target} has the wrong revision")
        return target
    with tempfile.TemporaryDirectory(prefix=RELEASE_TEMP, dir=releases) as tmp:
        folder = Path(tmp)
        archive = folder / "source.tar"
        with archive.open("wb") as out:
            subprocess.run(["git", "-C", str(repo), "archive", "--format=tar", sha],
                           stdout=out, check=True, timeout=CONFIG["gitTimeoutSeconds"])
        content = folder / "release"
        with tarfile.open(archive, "r:") as tar:
            tar.extractall(content, filter="data")
        if not (content / "jomaa-deploy/deploy.py").is_file():
            raise DeployError("release does not contain the deployment receiver")
        (content / ".revision").write_text(sha + "\n")
        content.rename(target)
    return target


def prune_releases(deploy_dir: Path, keep: int) -> None:
    """Delete old releases, keeping the newest, the current one and every module's current and previous one.

    Stored activation results go with their release. Temporary folders of interrupted extractions are deleted;
    callers hold deploy.lock, so no extraction is running.
    """
    releases = deploy_dir / "releases"
    for leftover in releases.glob(RELEASE_TEMP + "*"):
        if leftover.is_dir() and not (leftover / ".revision").is_file():
            shutil.rmtree(leftover, ignore_errors=True)
    pointers = [deploy_dir / "current", *deploy_dir.glob("modules/*/current"), *deploy_dir.glob("modules/*/previous")]
    used = {pointer.resolve() for pointer in pointers if pointer.exists()}
    built = sorted((r for r in releases.iterdir() if (r / ".revision").is_file()),
                   key=lambda r: r.stat().st_mtime, reverse=True)
    for old in built[keep:]:
        if old.resolve() not in used:
            try:
                shutil.rmtree(old)
            except OSError as error:
                print(f"Could not remove release {old.name}: {error}", file=sys.stderr)
    for stored in (deploy_dir / "results").glob("*.json"):
        if not (releases / stored.name.split("-", 1)[0]).is_dir():
            stored.unlink(missing_ok=True)


@dataclass(frozen=True)
class ActivationReceipt:
    deploy_dir: Path
    sha: str
    run_id: int
    attempt: int

    @property
    def path(self) -> Path:
        return self.deploy_dir / "results" / f"{self.sha}-{self.run_id}-{self.attempt}.json"

    def apply_once(self, activate: Callable[[Path], dict]) -> dict:
        release = self.deploy_dir / "releases" / self.sha
        if (release / ".revision").read_text().strip() != self.sha:
            raise DeployError(f"release {release} has the wrong revision")
        if self.path.exists():
            print(f"run {self.run_id} attempt {self.attempt} already activated {self.sha[:12]}; reporting its result",
                  flush=True)
            return json.loads(self.path.read_text())
        result = activate(release)
        atomic_write(self.path, json.dumps(result) + "\n")
        prune_releases(self.deploy_dir, CONFIG["releasesKept"])
        return result
