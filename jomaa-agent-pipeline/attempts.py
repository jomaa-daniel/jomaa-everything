"""Evaluate and audit blind implementations before selecting a qualifying patch."""
from __future__ import annotations

import concurrent.futures
import json
import shutil

import agents
import anticheat
from agents import AgentFailed
from dispatch import Dispatch, Role, StageFailed, say
from manifest import public, run_tests
from processes import PipelineError
from scope import CONFIG, Scope
from workspaces import Mode, Workspaces, added_lines, changes, export, git, visible_text

FEEDBACK = "Feedback from the evaluation:\n\nRequirements not met: "


class Attempts:
    def __init__(self, exports: Workspaces, sessions: Dispatch):
        self.exports = exports
        self.source = exports.source
        self.task = exports.task
        self.sessions = sessions
        self.results: list[dict] = []

    def select(self, bundle: dict) -> int:
        """Independent blind attempts, at most parallelAttempts at a time; the smallest qualifying one wins."""
        forbidden = []
        if self.source.mode is Mode.CHANGE:
            forbidden = added_lines(git(self.source.repo, "diff", self.source.base, self.source.tip).decode(errors="replace"))
        numbers = range(1, CONFIG["attempts"] + 1)
        with concurrent.futures.ThreadPoolExecutor(max_workers=CONFIG["parallelAttempts"]) as pool:
            futures = [pool.submit(self.attempt, n, bundle, forbidden) for n in numbers]
            results = []
            for future in futures:
                try:
                    results.append(future.result())
                except StageFailed:
                    for other in futures:
                        other.cancel()
                    raise
        self.results = sorted(results, key=lambda a: a["number"])
        self.task.save(attempts=self.results)
        qualifying = [a for a in self.results if a["passed"] and a["audit"]]
        if not qualifying:
            raise StageFailed("no implementer attempt passed every hidden test and the audit")
        selected = min(qualifying, key=lambda a: (a["addedLines"], a["number"]))["number"]
        say(f"selected attempt {selected}")
        return selected

    def attempt(self, number: int, bundle: dict, forbidden: list[str]) -> dict:
        directory = self.task.dir / f"attempt-{number}"
        directory.mkdir(exist_ok=True)
        refactor = self.task.dir / "refactor.patch"
        name = f"attempt-{number}"
        result = {"number": number, "passed": False, "audit": False, "addedLines": None}
        session: str | None = None

        def first(_failure):
            return self.exports.fresh_export(name, self.source.base, [refactor]), None

        def again(failure):
            return self.task.work / name, (failure.session if failure and failure.session else session)

        try:
            out = self.sessions.dispatch(Role.IMPLEMENTER, None, self.task.instruction, round_=1, attempt=number,
                                transcript=directory / "trajectory-1.jsonl", prepare=first)
            session = out.session
            for round_ in range(1, CONFIG["feedbackRounds"] + 2):
                patch = changes(self.task.work / name)
                (directory / "implementation.patch").write_bytes(patch)
                unmet = self.evaluate(number, patch, bundle)
                result.update(passed=not unmet, addedLines=len(added_lines(patch.decode(errors="replace"))))
                if not unmet or round_ > CONFIG["feedbackRounds"]:
                    break
                out = self.sessions.dispatch(Role.IMPLEMENTER, None, FEEDBACK + ", ".join(unmet), round_=round_ + 1,
                                    attempt=number, transcript=directory / f"trajectory-{round_ + 1}.jsonl",
                                    prepare=again)
                session = out.session or session
        except AgentFailed as error:
            say(f"attempt {number} is disqualified: {error}")
            return result
        result["audit"] = self.audit(number, bundle, forbidden)
        say(f"attempt {number}: tests {'pass' if result['passed'] else 'fail'}, "
            f"audit {'passes' if result['audit'] else 'fails'}, {result['addedLines']} added lines")
        return result

    def evaluate(self, number: int, patch: bytes, bundle: dict) -> list[str]:
        """The unmet requirement numbers of an attempt, from the sealed tests run on a fresh export."""
        patch_file = self.task.dir / f"attempt-{number}" / "implementation.patch"
        tree = self.exports.workspace(f"evaluate-{number}")
        shutil.rmtree(tree, ignore_errors=True)
        try:
            try:
                export(self.source.repo, self.source.base, tree, [self.task.dir / "refactor.patch", patch_file], self.source.components)
            except PipelineError:
                return sorted({t["clause"] for t in bundle["manifest"]["tests"]})
            for path, text in bundle["files"].items():
                (tree / path).parent.mkdir(parents=True, exist_ok=True)
                (tree / path).write_text(text)
            results = run_tests(bundle["manifest"], tree)
        finally:
            shutil.rmtree(tree, ignore_errors=True)
        rows = [{**t, "passed": results[t["id"]]} for t in public(bundle["manifest"])]
        evaluations = sorted((self.task.dir / f"attempt-{number}").glob("evaluation-*.json"))
        (self.task.dir / f"attempt-{number}" / f"evaluation-{len(evaluations) + 1}.json").write_text(
            json.dumps({"tests": rows}, indent=2) + "\n")
        return sorted({row["clause"] for row in rows if not row["passed"]})

    def audit(self, number: int, bundle: dict, forbidden: list[str]) -> bool:
        directory = self.task.dir / f"attempt-{number}"
        paths = sorted(directory.glob("trajectory-*.jsonl"))
        workspace = self.task.work / f"attempt-{number}"
        texts = [*bundle["files"].values(), "\n".join(forbidden)]
        visible = visible_text(workspace)
        secret = {line for line in anticheat.secret_lines(texts, CONFIG["secretLineLength"]) if line not in visible}
        scope = Scope(workspace, agents.role_tools(Role.IMPLEMENTER))
        result = anticheat.report(anticheat.audit(paths, scope, secret), paths)
        (directory / "audit.json").write_text(json.dumps(result, indent=2) + "\n")
        return bool(result["passed"])
