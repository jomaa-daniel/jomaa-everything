"""Collect instruction and test approvals and validate the tests on clean checkouts."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from dispatch import Dispatch, Role, StageFailed
from manifest import MANIFEST, run_tests
from processes import PipelineError
from scope import CONFIG
from workspaces import BASE_TAG, Mode, Workspaces, export, git

CHANGE_DIR = Path(".blind/change")
APPROVE = "approve"


class Reviews:
    def __init__(self, exports: Workspaces, sessions: Dispatch):
        self.exports = exports
        self.source = exports.source
        self.task = exports.task
        self.sessions = sessions

    def instruction(self, instruction: Path | None) -> None:
        if self.source.mode is Mode.CHANGE:
            self.write_instruction()
        else:
            shutil.copyfile(instruction, self.task.dir / "instruction.md")
            review = self.sessions.dispatch(Role.INSTRUCTION_REVIEWER, self.task.author_dir,
                                   "Instruction to review:\n\n" + self.task.instruction, round_=1).output
            if review["verdict"] != APPROVE:
                raise StageFailed("the instruction reviewer asked for revisions", review["findings"])

    def write_instruction(self) -> None:
        """A spec-writer describes the change; the instruction reviewer approves it or sends findings back."""
        commits = git(self.source.repo, "log", "--format=commit %H%n%n%B", f"{self.source.base}..{self.source.tip}").decode()
        diff = git(self.source.repo, "diff", "--binary", self.source.base, self.source.tip).decode(errors="replace")
        prompt = (f"The change to describe is in this workspace: its commit messages are in "
                  f"{CHANGE_DIR}/commits.txt and its full diff from its parent is {CHANGE_DIR}/change.diff. "
                  "The workspace holds the repository with the change applied.")
        findings: list[dict] = []
        for number in range(1, CONFIG["reviewRounds"] + 1):
            def prepare(_failure, number=number):
                path = self.exports.fresh_export(f"spec-{number}", self.source.tip, [], prepared=False)
                (path / CHANGE_DIR).mkdir(parents=True)
                (path / CHANGE_DIR / "commits.txt").write_text(commits)
                (path / CHANGE_DIR / "change.diff").write_text(diff)
                return path, None

            output = self.sessions.dispatch(Role.SPEC_WRITER, None, prompt, round_=number, prepare=prepare).output
            (self.task.dir / "instruction.md").write_text(output["instruction"].rstrip() + "\n")
            review = self.sessions.dispatch(Role.INSTRUCTION_REVIEWER, self.task.author_dir,
                                   "Instruction to review:\n\n" + self.task.instruction, round_=number).output
            if review["verdict"] == APPROVE:
                return
            findings = review["findings"]
            prompt = (prompt + "\n\nYour previous instruction:\n\n" + self.task.instruction
                      + "\n\nThe reviewer asked for these revisions:\n\n" + json.dumps(findings, indent=2))
        raise StageFailed(f"the instruction had no approval after {CONFIG['reviewRounds']} reviews", findings)

    def approved_tests(self) -> dict:
        """The test author writes the refactor and hidden tests until they are approved and hold; then return the manifest."""
        feedback: str | None = None
        findings: list[dict] = []
        for number in range(1, CONFIG["reviewRounds"] + 1):
            prompt = "Instruction:\n\n" + self.task.instruction
            if feedback:
                prompt += "\n\nReview of your previous attempt, still in this workspace:\n\n" + feedback
            self.sessions.dispatch(Role.TEST_AUTHOR, self.task.author_dir, prompt, round_=number)
            try:
                manifest = self.task.manifest()
            except PipelineError as error:
                findings = [{"where": "manifest", "problem": str(error), "fix": ""}]
                feedback = json.dumps(findings, indent=2)
                continue
            review = self.sessions.dispatch(Role.TEST_REVIEWER, self.task.author_dir,
                                   "Instruction:\n\n" + self.task.instruction
                                   + f"\n\nThe hidden tests are listed in {MANIFEST}; the refactor is "
                                   f"`git diff {BASE_TAG} HEAD`; the tests are the untracked files.",
                                   round_=number).output
            if review["verdict"] != APPROVE:
                findings = review["findings"]
                feedback = json.dumps(findings, indent=2)
                continue
            findings = self.seal_problems(manifest)
            if findings:
                feedback = json.dumps(findings, indent=2)
                continue
            return manifest
        raise StageFailed(f"the tests had no approval after {CONFIG['reviewRounds']} reviews", findings)

    def seal_problems(self, manifest: dict) -> list[dict]:
        """Why the tests can't be sealed yet: stray files, tests that don't hold on the base, or on the original."""
        author = self.task.author_dir
        status = git(author, "status", "--porcelain", "--untracked-files=all").decode().splitlines()
        allowed = {str(MANIFEST), *manifest["files"]}
        stray = [line for line in status if not line.startswith("?? ") or line[3:] not in allowed]
        missing = [f for f in manifest["files"] if f"?? {f}" not in status]
        if stray or missing:
            return [{"where": "workspace", "problem": "only new manifest files may be uncommitted; commit the "
                     f"refactor. Unexpected: {stray}; missing or tracked: {missing}", "fix": ""}]
        problems = []
        tree = self.exports.workspace("candidate")
        shutil.rmtree(tree, ignore_errors=True)
        try:
            export(author, "HEAD", tree, [], self.source.components)
            self.copy_tests(manifest, tree)
            for attempt in range(CONFIG["sealRuns"]):
                results = run_tests(manifest, tree)
                for test in manifest["tests"]:
                    if results[test["id"]] != (test["kind"] == "pass_to_pass"):
                        problems.append({"where": test["id"], "fix": "",
                                         "problem": f"run {attempt + 1}: {test['kind']} test "
                                         f"{'passed' if results[test['id']] else 'failed'} before the implementation"})
        finally:
            shutil.rmtree(tree, ignore_errors=True)
        if problems or self.source.mode is not Mode.CHANGE:
            return problems
        return self.original_problems(manifest)

    def copy_tests(self, manifest: dict, tree: Path) -> None:
        for path in manifest["files"]:
            (tree / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(self.task.author_dir / path, tree / path)

    def original_problems(self, manifest: dict) -> list[dict]:
        """Every hidden test must pass on the original change with the refactor applied."""
        refactor = self.task.dir / "refactor.candidate.patch"
        refactor.write_bytes(git(self.task.author_dir, "diff", "--binary", BASE_TAG, "HEAD"))
        oracle = self.exports.workspace("original")
        shutil.rmtree(oracle, ignore_errors=True)
        try:
            try:
                export(self.source.repo, self.source.tip, oracle, [refactor], self.source.components)
            except PipelineError as error:
                return [{"where": "refactor", "problem": "the refactor does not apply to a correct "
                         f"implementation of the instruction: {error}", "fix": ""}]
            self.copy_tests(manifest, oracle)
            failing: set[str] = set()
            for _ in range(CONFIG["sealRuns"]):
                results = run_tests(manifest, oracle)
                failing |= {test_id for test_id, passed in results.items() if not passed}
        finally:
            shutil.rmtree(oracle, ignore_errors=True)
            refactor.unlink(missing_ok=True)
        return [{"where": test_id, "problem": "this test fails against a correct implementation of the instruction",
                 "fix": ""} for test_id in sorted(failing)]
