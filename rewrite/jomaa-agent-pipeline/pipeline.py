#!/usr/bin/env python3
"""Run one change through the blind pipeline as an unattended job.

`run` is the parent of every agent. It dispatches each agent with one role
and a bounded objective, validates the structured response, and decides the
next step itself: instruction, tests, implement, land, ci, merge, deploy.
A job starts from an instruction file or from a change that already landed,
which a spec-writer describes as an instruction and whose original serves as
the answer key for the hidden tests. It ends with a pull request that is
merged once CI is green, and a report under stateDir/reports.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import secrets
import shutil
import signal
import subprocess
import sys
import threading
from enum import StrEnum
from pathlib import Path

from attempts import Attempts
from dispatch import Dispatch, StageFailed, say
from landing import CANARY, Landing, strip_canary
from manifest import MANIFEST, public, validate
from processes import CHILDREN, Interrupted, PipelineError, run_command
from reviews import Reviews
from scope import CONFIG, expand
from workspaces import (
    BASE_TAG, Mode, Source, Workspaces, components_of, fetch_landing, fill,
    forget_sessions, git, is_ancestor, rev,
)

HERE = Path(__file__).resolve().parent
STATE_ROOT = expand(CONFIG["stateDir"])
STATE = STATE_ROOT / "tasks"
REPORTS = STATE_ROOT / "reports"
WORK = expand(CONFIG["workspaceDir"])
COMMENTS = {".py": "#", ".sh": "#", ".ts": "//", ".tsx": "//", ".js": "//", ".mjs": "//", ".cjs": "//",
            ".kt": "//", ".swift": "//"}
MAGIC = b"jomaa-blind-1"
NONCE_BYTES = 16


class Stage(StrEnum):
    INSTRUCTION = "instruction"
    TESTS = "tests"
    IMPLEMENT = "implement"
    LAND = "land"
    CI = "ci"
    MERGE = "merge"
    DEPLOY = "deploy"


class Task:
    def __init__(self, name: str):
        if not name or "/" in name or name.startswith("."):
            raise PipelineError(f"invalid task name: {name!r}")
        self.name = name
        self.dir = STATE / name
        self.work = WORK / name
        self.author_dir = self.work / "author"
        self.lock = threading.RLock()

    @property
    def state(self) -> dict:
        path = self.dir / "task.json"
        if not path.exists():
            raise PipelineError(f"no task {self.name}")
        return json.loads(path.read_text())

    def save(self, **changes_: object) -> dict:
        with self.lock:
            path = self.dir / "task.json"
            state = {**json.loads(path.read_text()), **changes_} if path.exists() else changes_
            partial = path.with_suffix(".partial")
            partial.write_text(json.dumps(state, indent=2) + "\n")
            partial.replace(path)
            return state

    def log(self, name: str) -> Path:
        (self.dir / "logs").mkdir(parents=True, exist_ok=True)
        return self.dir / "logs" / f"{name}.log"

    @property
    def instruction(self) -> str:
        return (self.dir / "instruction.md").read_text()

    def manifest(self) -> dict:
        path = self.author_dir / MANIFEST
        if not path.exists():
            raise PipelineError(f"the test author wrote no {MANIFEST}")
        try:
            return validate(json.loads(path.read_text()))
        except ValueError as error:
            raise PipelineError(f"{MANIFEST} is not JSON: {error}") from None


# Encryption of the sealed bundle: SHAKE-256 keystream, HMAC-SHA256 tag.

def encrypt(key: bytes, data: bytes) -> bytes:
    nonce = secrets.token_bytes(NONCE_BYTES)
    body = xor(data, hashlib.shake_256(key + nonce).digest(len(data)))
    return MAGIC + nonce + hmac.new(key, nonce + body, hashlib.sha256).digest() + body


def decrypt(key: bytes, sealed: bytes) -> bytes:
    if not sealed.startswith(MAGIC):
        raise PipelineError("not a sealed bundle")
    rest = sealed[len(MAGIC):]
    nonce, tag, body = rest[:NONCE_BYTES], rest[NONCE_BYTES:NONCE_BYTES + 32], rest[NONCE_BYTES + 32:]
    if not hmac.compare_digest(tag, hmac.new(key, nonce + body, hashlib.sha256).digest()):
        raise PipelineError("the key does not open this bundle, or the bundle was changed")
    return xor(body, hashlib.shake_256(key + nonce).digest(len(body)))


def xor(data: bytes, stream: bytes) -> bytes:
    return (int.from_bytes(data, "big") ^ int.from_bytes(stream, "big")).to_bytes(len(data), "big")


def add_canary(path: str, text: str, canary: str) -> str:
    marker = COMMENTS.get(Path(path).suffix)
    if marker is None:
        return text
    line = f"{marker} {CANARY}: {canary}\n"
    if text.startswith("#!"):
        first, _, rest = text.partition("\n")
        return f"{first}\n{line}{rest}"
    return line + text


class SealedTests:
    def __init__(self, task: Task):
        self.task = task
        self.key: bytes | None = None

    def seal(self, manifest: dict) -> None:
        self.key, canary = secrets.token_bytes(32), secrets.token_hex(16)
        files = {f: add_canary(f, (self.task.author_dir / f).read_text(), canary) for f in manifest["files"]}
        bundle = {"manifest": manifest, "files": files, "canary": canary,
                  "hashes": {f: hashlib.sha256(t.encode()).hexdigest() for f, t in files.items()}}
        (self.task.dir / "sealed.bin").write_bytes(encrypt(self.key, json.dumps(bundle).encode()))
        (self.task.dir / "refactor.patch").write_bytes(
            git(self.task.author_dir, "diff", "--binary", BASE_TAG, "HEAD"))
        (self.task.dir / "tests.json").write_text(json.dumps(public(manifest), indent=2) + "\n")
        forget_sessions(self.task.author_dir)
        shutil.rmtree(self.task.author_dir)
        self.task.save(sealed=True)
        say(f"sealed {len(files)} files and {len(manifest['tests'])} tests")

    def bundle(self) -> dict:
        bundle = json.loads(decrypt(self.key, (self.task.dir / "sealed.bin").read_bytes()))
        for path, text in bundle["files"].items():
            if hashlib.sha256(text.encode()).hexdigest() != bundle["hashes"][path]:
                raise PipelineError(f"sealed test {path} does not match its hash")
        return bundle


class Job:
    """Own the stage order, approved artifact handoff, and final outcome."""

    def __init__(self, task: Task, source: Source, instruction: Path | None):
        self.task = task
        self.source = source
        self.given_instruction = instruction
        self.exports = Workspaces(task, source)
        self.sessions = Dispatch(task)
        self.reviews = Reviews(self.exports, self.sessions)
        self.artifacts = SealedTests(task)
        self.attempts = Attempts(self.exports, self.sessions)
        self.landing = Landing(self.exports, self.artifacts)
        self.stage: Stage | None = None
        self.findings: list[dict] = []
        self.selected: int | None = None
        self.commit: str | None = None
        self.deployment: str | None = None

    def enter(self, stage: Stage) -> None:
        if CHILDREN.interrupted.is_set():
            raise Interrupted()
        self.stage = stage
        self.task.save(stage=stage)
        say(f"stage {stage}")

    def run(self) -> None:
        self.enter(Stage.INSTRUCTION)
        self.exports.author()
        self.reviews.instruction(self.given_instruction)

        self.enter(Stage.TESTS)
        self.artifacts.seal(self.reviews.approved_tests())

        self.enter(Stage.IMPLEMENT)
        self.selected = self.attempts.select(self.artifacts.bundle())

        self.enter(Stage.LAND)
        url = self.landing.land(self.selected)
        self.release(url)

    def release(self, url: str) -> None:
        self.enter(Stage.CI)
        code, _ = run_command(fill(CONFIG["waitForChecks"], {"pullRequest": url}), self.task.dir,
                              CONFIG["checksTimeoutSeconds"])
        if code:
            raise StageFailed(f"the pull request's checks did not pass: {url}")
        self.enter(Stage.MERGE)
        code, out = run_command(fill(CONFIG["mergePullRequest"], {"pullRequest": url}), self.task.dir,
                                CONFIG["checksTimeoutSeconds"], capture=True)
        lines = out.strip().splitlines()
        if code or not lines:
            raise StageFailed(f"merging the pull request failed: {url}")
        self.commit = lines[-1].strip()
        self.enter(Stage.DEPLOY)
        code, _ = run_command(fill(CONFIG["deployCheck"], {"commit": self.commit}), self.task.dir,
                              CONFIG["deployTimeoutSeconds"])
        self.deployment = "failed" if code else "succeeded"
        if code:
            raise StageFailed(f"the deploy of {self.commit} did not succeed")

    def report(self, outcome: str, stage: str | None, interrupted: bool) -> dict:
        report = {"task": self.task.name, "mode": self.source.mode, "base": self.source.base, "tip": self.source.tip,
                  "outcome": outcome, "stage": stage, "interrupted": interrupted,
                  "findings": self.findings if stage in (Stage.INSTRUCTION, Stage.TESTS) else [],
                  "dispatches": [{k: d[k] for k in ("role", "attempt", "round", "outcome", "costUsd")}
                                 for d in self.sessions.dispatches],
                  "costUsd": round(self.sessions.cost, 4), "attempts": self.attempts.results, "selected": self.selected,
                  "pullRequest": self.landing.pull_request, "commit": self.commit, "deploy": self.deployment}
        REPORTS.mkdir(parents=True, exist_ok=True)
        (REPORTS / f"{self.task.name}.json").write_text(json.dumps(report, indent=2) + "\n")
        return report


def parse_change(repo: Path, change: str) -> tuple[str, str]:
    if ".." in change:
        older, _, newer = change.partition("..")
        if not older or not newer or newer.startswith("."):
            raise PipelineError(f"a range is from..to: {change!r}")
        return rev(repo, older), rev(repo, newer)
    tip = rev(repo, change)
    return rev(repo, f"{tip}^1"), tip


def prepare_job(args: argparse.Namespace) -> Job:
    """Check everything that can be checked before any agent runs or any task state exists."""
    task = Task(args.task)
    if task.dir.exists() or task.work.exists():
        raise PipelineError(f"task {task.name} already exists; run clean first")
    repo = Path(git(args.repo, "rev-parse", "--show-toplevel").decode().strip())
    if args.instruction and not args.instruction.is_file():
        raise PipelineError(f"the instruction file {args.instruction} does not exist")
    try:
        landing = fetch_landing(repo)
    except PipelineError as error:
        raise PipelineError(f"fetching {CONFIG['landBranch']} from {CONFIG['landRemote']} failed: {error}") from None
    if args.instruction:
        base = rev(repo, args.base) if args.base else landing
        return Job(task, Source(repo, Mode.INSTRUCTION, base, None, args.components), args.instruction)
    base, tip = parse_change(repo, args.change)
    if not is_ancestor(repo, base, tip):
        raise PipelineError(f"{base[:12]} is not an ancestor of {tip[:12]}")
    if not is_ancestor(repo, tip, landing):
        raise PipelineError(f"{tip[:12]} is not on {CONFIG['landBranch']} at {CONFIG['landRemote']}")
    if not git(repo, "diff", "--name-only", base, tip).strip():
        raise PipelineError("the change touches no file")
    return Job(task, Source(repo, Mode.CHANGE, base, tip, components_of(repo, base, tip)), None)


def keep_awake() -> subprocess.Popen | None:
    argv = fill(CONFIG["keepAwake"], {"pid": str(os.getpid())})
    if not argv:
        return None
    try:
        return subprocess.Popen(argv, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError as error:
        say(f"could not keep the computer awake: {error}")
        return None


def cmd_run(args: argparse.Namespace) -> int:
    job = prepare_job(args)
    task = job.task
    task.dir.mkdir(parents=True)
    source = job.source
    task.save(repo=str(source.repo), mode=source.mode, base=source.base, tip=source.tip, components=source.components,
              stage=None, dispatches=[], costUsd=0, sealed=False, pullRequest=None, pid=os.getpid())
    CHILDREN.reset()

    def interrupt(_signum, _frame):
        say("stopping every agent session and command")
        CHILDREN.stop_all()

    previous = {s: signal.signal(s, interrupt) for s in (signal.SIGINT, signal.SIGTERM)}
    awake = keep_awake()
    outcome, stage, interrupted = "failed", None, False
    try:
        job.run()
        if CHILDREN.interrupted.is_set():
            raise Interrupted()
        outcome = "landed"
    except Interrupted:
        stage, interrupted = job.stage, True
        say(f"interrupted at stage {stage}")
    except StageFailed as error:
        stage, job.findings = job.stage, error.findings
        say(f"failed at stage {stage}: {error}")
    except (PipelineError, OSError, subprocess.SubprocessError) as error:
        stage, interrupted = job.stage, CHILDREN.interrupted.is_set()
        say(f"failed at stage {stage}: {error}")
    finally:
        for s, handler in previous.items():
            signal.signal(s, handler)
        CHILDREN.stop_all()
        CHILDREN.reset()
        if awake:
            awake.terminate()
    job.task.save(stage=stage, outcome=outcome, interrupted=interrupted)
    report = job.report(outcome, stage, interrupted)
    job.exports.cleanup(outcome == "landed")
    say(f"{outcome}" + (f" at stage {stage}" if stage else "") + f"; report: {REPORTS / (task.name + '.json')}")
    return 0 if report["outcome"] == "landed" else 1


def cmd_status(args: argparse.Namespace) -> int:
    print(json.dumps(Task(args.task).state, indent=2))
    return 0


def cmd_clean(args: argparse.Namespace) -> int:
    task = Task(args.task)
    forget_sessions(*(p for p in task.work.glob("*") if p.is_dir()))
    shutil.rmtree(task.work, ignore_errors=True)
    shutil.rmtree(task.dir, ignore_errors=True)
    print(f"Removed task {task.name}")
    return 0


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = root.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="run a whole job from an instruction or from a landed change")
    run.add_argument("task")
    source = run.add_mutually_exclusive_group(required=True)
    source.add_argument("--instruction", type=Path, help="an instruction file to build")
    source.add_argument("--change", help="a landed change to rebuild: <rev> or <from>..<to>")
    run.add_argument("--base", help="the base revision of an instruction; the landing branch's tip by default")
    run.add_argument("--components", nargs="*", default=[], help="folders whose prepare steps run")
    run.add_argument("--repo", default=Path.cwd(), type=Path)
    run.set_defaults(handler=cmd_run)
    for name, handler, text in (("status", cmd_status, "show a task's stage and dispatches"),
                                ("clean", cmd_clean, "remove a task's state and workspaces")):
        sub = commands.add_parser(name, help=text)
        sub.add_argument("task")
        sub.set_defaults(handler=handler)
    return root


def main(argv: list[str] | None = None) -> int:
    root = parser()
    args = root.parse_args(argv)
    if args.handler is cmd_run and args.change and (args.base or args.components):
        root.error("--base and --components go with --instruction")
    try:
        return args.handler(args)
    except (PipelineError, OSError, subprocess.CalledProcessError) as error:
        print(f"pipeline: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
