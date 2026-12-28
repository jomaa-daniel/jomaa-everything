"""Prepare isolated exports and remove job-owned workspaces and sessions."""
from __future__ import annotations

import io
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

from processes import PipelineError, run_command
from scope import CONFIG, expand, slug

HERE = Path(__file__).resolve().parent
BASE_TAG = "base"
GIT_ENV = {"GIT_AUTHOR_NAME": "pipeline", "GIT_AUTHOR_EMAIL": "pipeline@localhost",
           "GIT_COMMITTER_NAME": "pipeline", "GIT_COMMITTER_EMAIL": "pipeline@localhost"}


class Mode(StrEnum):
    INSTRUCTION = "instruction"
    CHANGE = "change"


@dataclass(frozen=True)
class Source:
    repo: Path
    mode: Mode
    base: str
    tip: str | None
    components: list[str]


def added_lines(patch: str) -> list[str]:
    return [line[1:] for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++")]


def fill(argv: list[str], values: dict[str, str]) -> list[str]:
    """Replace each {name} placeholder in the arguments; {python} is the interpreter, {pipeline} this folder."""
    values = {"python": sys.executable, "pipeline": str(HERE), **values}
    filled = []
    for arg in argv:
        for name, value in values.items():
            arg = arg.replace("{" + name + "}", value)
        filled.append(arg)
    return filled


# Git and workspaces.

def git(cwd: Path, *args: str, data: bytes | None = None, env: dict | None = None, identity: bool = True) -> bytes:
    """Run git; pipeline commits use the pipeline identity unless identity is False."""
    result = subprocess.run(["git", *args], cwd=cwd, input=data, capture_output=True,
                            env={**os.environ, **(GIT_ENV if identity else {}), **(env or {})})
    if result.returncode:
        raise PipelineError(f"git {' '.join(args)} failed: {result.stderr.decode().strip()}")
    return result.stdout


def remote_git(cwd: Path, *args: str, identity: bool = True) -> bytes:
    options = [arg for setting in CONFIG["landGitConfig"] for arg in ("-c", setting)]
    return git(cwd, *options, *args, identity=identity)


def rev(repo: Path, name: str) -> str:
    try:
        return git(repo, "rev-parse", "--verify", "--quiet", f"{name}^{{commit}}").decode().strip()
    except PipelineError:
        raise PipelineError(f"the revision {name!r} does not resolve") from None


def is_ancestor(repo: Path, older: str, newer: str) -> bool:
    return subprocess.run(["git", "merge-base", "--is-ancestor", older, newer], cwd=repo,
                          capture_output=True).returncode == 0


def fetch_landing(repo: Path) -> str:
    """The tip of the landing branch on the landing remote, fetched without touching local branches."""
    remote_git(repo, "fetch", "--quiet", "--no-tags", CONFIG["landRemote"], CONFIG["landBranch"])
    return rev(repo, "FETCH_HEAD")


def export(repo: Path, rev_: str, target: Path, patches: list[Path], components: list[str]) -> None:
    """A history-free copy of the repository at a revision with the patches applied, committed and tagged base."""
    if target.exists():
        raise PipelineError(f"{target} already exists")
    target.mkdir(parents=True)
    with tarfile.open(fileobj=io.BytesIO(git(repo, "archive", rev_))) as archive:
        archive.extractall(target, filter="tar")
    git(target, "init", "-q")
    git(target, "config", "user.name", GIT_ENV["GIT_AUTHOR_NAME"])
    git(target, "config", "user.email", GIT_ENV["GIT_AUTHOR_EMAIL"])
    for patch in patches:
        if patch.read_bytes().strip():
            git(target, "apply", "--binary", str(patch))
    git(target, "add", "-A")
    git(target, "commit", "-q", "--no-verify", "--allow-empty", "-m", BASE_TAG)
    git(target, "tag", BASE_TAG)
    for component in components:
        for step in CONFIG["prepare"].get(component, []):
            if run_command(step, target / component, CONFIG["testTimeoutSeconds"])[0]:
                raise PipelineError(f"preparing {component} failed: {' '.join(step)}")


def changes(tree: Path) -> bytes:
    """Every change in the tree since the base tag, committed or not, tracked or new, as a binary patch."""
    with tempfile.TemporaryDirectory() as scratch:
        env = {"GIT_INDEX_FILE": str(Path(scratch) / "index")}
        git(tree, "add", "-A", env=env)
        return git(tree, "diff", "--cached", "--binary", BASE_TAG, env=env)


def visible_text(tree: Path) -> str:
    """The text of every file the base tag holds."""
    with tarfile.open(fileobj=io.BytesIO(git(tree, "archive", BASE_TAG))) as archive:
        return "\n".join(archive.extractfile(m).read().decode(errors="replace")
                         for m in archive.getmembers() if m.isfile())


def forget_sessions(*workspaces: Path) -> None:
    """Delete what Claude Code kept of sessions run in these workspaces, such as spilled tool output."""
    for workspace in workspaces:
        shutil.rmtree(expand(CONFIG["claudeProjectsDir"]) / slug(workspace), ignore_errors=True)


def components_of(repo: Path, base: str, tip: str) -> list[str]:
    """The prepare keys that name a top-level folder the change touches."""
    paths = git(repo, "diff", "--name-only", base, tip).decode().splitlines()
    touched = {p.split("/", 1)[0] for p in paths if "/" in p}
    return sorted(c for c in CONFIG["prepare"] if c in touched)


class Workspaces:
    def __init__(self, task, source: Source):
        self.task = task
        self.source = source
        self.workspaces: set[Path] = set()
        self.land_dir = task.work / "land"

    def workspace(self, name: str) -> Path:
        path = self.task.work / name
        self.workspaces.add(path)
        return path

    def author(self):
        export(self.source.repo, self.source.base, self.workspace("author"), [], self.source.components)

    def fresh_export(self, name: str, rev_: str, patches: list[Path], prepared: bool = True) -> Path:
        path = self.workspace(name)
        shutil.rmtree(path, ignore_errors=True)
        forget_sessions(path)
        export(self.source.repo, rev_, path, patches, self.source.components if prepared else [])
        return path

    def landing(self) -> None:
        landing = fetch_landing(self.source.repo)
        self.workspaces.add(self.land_dir)
        git(self.source.repo, "worktree", "add", "--quiet", "--detach", str(self.land_dir), landing)

    def cleanup(self, landed: bool) -> None:
        if self.land_dir.exists():
            subprocess.run(["git", "worktree", "remove", "--force", str(self.land_dir)], cwd=self.source.repo,
                           capture_output=True)
        subprocess.run(["git", "worktree", "prune"], cwd=self.source.repo, capture_output=True)
        forget_sessions(*self.workspaces, *(p for p in self.task.work.glob("*") if p.is_dir()))
        shutil.rmtree(self.task.work, ignore_errors=True)
        if landed:
            shutil.rmtree(self.task.dir, ignore_errors=True)
