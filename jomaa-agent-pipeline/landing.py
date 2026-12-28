"""Assemble a candidate, check it on the landing branch and publish its pull request."""
from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Protocol

from dispatch import StageFailed, say
from processes import PipelineError, run_command
from scope import CONFIG
from workspaces import Mode, Workspaces, fill, git, remote_git

REBUILD_PREFIX = "Rebuild: "
CANARY = "blind-canary"


def strip_canary(text: str) -> str:
    return "".join(line for line in text.splitlines(keepends=True) if f" {CANARY}: " not in line)


class ApprovedTests(Protocol):
    def bundle(self) -> dict: ...


class Landing:
    def __init__(self, exports: Workspaces, artifacts: ApprovedTests):
        self.exports = exports
        self.source = exports.source
        self.task = exports.task
        self.land_dir = exports.land_dir
        self.artifacts = artifacts
        self.pull_request: str | None = None

    def rebuilt_tree(self, selected: int) -> str:
        """The tree of the base plus the refactor, the selected implementation and the tests without canary."""
        bundle = self.artifacts.bundle()
        with tempfile.TemporaryDirectory() as scratch:
            env = {"GIT_INDEX_FILE": str(Path(scratch) / "index")}
            git(self.land_dir, "read-tree", self.source.base, env=env)
            for patch in (self.task.dir / "refactor.patch",
                          self.task.dir / f"attempt-{selected}" / "implementation.patch"):
                if patch.read_bytes().strip():
                    git(self.land_dir, "apply", "--cached", "--binary", str(patch), env=env)
            for path, text in bundle["files"].items():
                blob = git(self.land_dir, "hash-object", "-w", "--stdin",
                           data=strip_canary(text).encode()).decode().strip()
                git(self.land_dir, "update-index", "--add", "--cacheinfo", f"100644,{blob},{path}", env=env)
            return git(self.land_dir, "write-tree", env=env).decode().strip()

    def title(self) -> str:
        heading = next((line[2:].strip() for line in self.task.instruction.splitlines() if line.startswith("# ")),
                       self.task.name)
        return REBUILD_PREFIX + heading if self.source.mode is Mode.CHANGE else heading

    def body(self, selected: int, with_instruction: bool) -> str:
        lines = [f"Base: {self.source.base}"]
        if self.source.tip:
            lines.append(f"Tip: {self.source.tip}")
        lines.append(f"Selected attempt: {selected} of {CONFIG['attempts']}")
        text = "\n".join(lines) + "\n"
        if with_instruction:
            text += "\n## Instruction\n\n" + self.task.instruction
        return text

    def land(self, selected: int) -> str:
        """Commit the replacement on a fresh checkout of the landing branch, push it and open a pull request."""
        self.exports.landing()
        self.apply_selection(selected)
        self.commit(selected)
        return self.publish(selected)

    def apply_selection(self, selected: int) -> None:
        tree = self.rebuilt_tree(selected)
        replacement = git(self.land_dir, "diff", "--binary", self.source.tip or self.source.base, tree)
        if not replacement.strip():
            raise StageFailed("the rebuilt change is identical to what it replaces")
        patch = self.task.dir / "replacement.patch"
        patch.write_bytes(replacement)
        try:
            git(self.land_dir, "apply", "--3way", "--index", "--binary", str(patch))
        except PipelineError as error:
            raise StageFailed(f"the replacement does not apply to the landing branch: {error}") from None
        for check in CONFIG["landChecks"]:
            if run_command(fill(check, {}), self.land_dir, CONFIG["testTimeoutSeconds"])[0]:
                raise StageFailed(f"the land check failed: {' '.join(check)}")

    def commit(self, selected: int) -> None:
        message = self.task.dir / "commit-message.txt"
        message.write_text(self.title() + "\n\n" + self.body(selected, False))
        git(self.land_dir, "commit", "-q", "-F", str(message), identity=False)

    def publish(self, selected: int) -> str:
        branch = fill([CONFIG["pullRequestBranch"]], {"task": self.task.name})[0]
        try:
            remote_git(self.land_dir, "push", "--quiet", CONFIG["landRemote"], f"HEAD:refs/heads/{branch}")
        except PipelineError as error:
            raise StageFailed(f"the push was rejected: {error}") from None
        body = self.task.dir / "pull-request.md"
        body.write_text(self.body(selected, True))
        code, out = run_command(fill(CONFIG["openPullRequest"], {
            "branch": branch, "base": CONFIG["landBranch"], "title": self.title(), "bodyFile": str(body)}),
            self.land_dir, CONFIG["testTimeoutSeconds"], capture=True)
        lines = out.strip().splitlines()
        if code or not lines:
            raise StageFailed("opening the pull request failed")
        url = lines[-1].strip()
        self.pull_request = url
        self.task.save(pullRequest=url)
        say(f"opened {url}")
        return url
