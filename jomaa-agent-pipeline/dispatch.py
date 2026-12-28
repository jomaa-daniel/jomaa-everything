"""Dispatch bounded role sessions and record attempts, retries and costs."""
from __future__ import annotations

import time
from enum import StrEnum
from pathlib import Path

import agents
from agents import AgentFailed
from processes import CHILDREN, Interrupted, PipelineError
from scope import CONFIG


class Role(StrEnum):
    SPEC_WRITER = "spec-writer"
    INSTRUCTION_REVIEWER = "instruction-reviewer"
    TEST_AUTHOR = "test-author"
    TEST_REVIEWER = "test-reviewer"
    IMPLEMENTER = "implementer"


class StageFailed(PipelineError):
    def __init__(self, message: str, findings: list[dict] | None = None):
        super().__init__(message)
        self.findings = findings or []


def say(message: str) -> None:
    print(f"{time.strftime('%H:%M:%S')} {message}", flush=True)


class Dispatch:
    def __init__(self, task):
        self.task = task
        self.cost = 0.0
        self.spent = 0.0
        self.dispatches: list[dict] = []

    def record(self, entry: dict) -> int:
        with self.task.lock:
            self.dispatches.append(entry)
            self.task.save(dispatches=self.dispatches)
            return len(self.dispatches) - 1

    def update(self, index: int, **fields: object) -> None:
        with self.task.lock:
            self.dispatches[index].update(fields)
            self.task.save(dispatches=self.dispatches, costUsd=round(self.cost, 4))

    def dispatch(self, role: Role, workspace: Path | None, prompt: str, *, round_: int, attempt: int | None = None,
                 transcript: Path | None = None, resume: str | None = None, prepare=None) -> agents.Session:
        """Start one bounded session, validate its response, and retry a failed dispatch with a new session."""
        budget = CONFIG["roles"][role]["budgetUsd"]
        last: AgentFailed | None = None
        for _ in range(CONFIG["dispatchRetries"] + 1):
            if CHILDREN.interrupted.is_set():
                raise Interrupted()
            if self.spent >= CONFIG["maxCostUsd"]:
                raise StageFailed(f"the job reached maxCostUsd before dispatching the {role}")
            if prepare:
                workspace, resume = prepare(last)
            entry = {"role": role, "attempt": attempt, "round": round_, "outcome": "running", "costUsd": None,
                     "seconds": None}
            index = self.record(entry)
            label = f"{role}" + (f" attempt {attempt}" if attempt else "") + f" round {round_}"
            say(f"dispatch {label}")
            started = time.time()
            name = f"{role}-{attempt}-{round_}" if attempt else f"{role}-{round_}"
            try:
                session = self.session(role, workspace, prompt, self.task.log(name), transcript, resume)
            except AgentFailed as error:
                if CHILDREN.interrupted.is_set():
                    raise Interrupted() from None
                self.charge(error.cost, budget)
                self.update(index, outcome="failed", costUsd=error.cost, seconds=round(time.time() - started, 1),
                            detail=str(error)[:500])
                say(f"failed {label}: {error}")
                last = error
                continue
            self.charge(session.cost, budget)
            self.update(index, outcome="ok", costUsd=session.cost, seconds=round(time.time() - started, 1))
            say(f"done {label}")
            return session
        raise last

    @staticmethod
    def session(role: Role, workspace: Path, prompt: str, log: Path, transcript: Path | None,
                resume: str | None) -> agents.Session:
        """One session whose response matches the role's schema; a mismatch fails it like a crash."""
        session = agents.run_agent(role, workspace, prompt, log, transcript, resume)
        try:
            agents.check_output(role, session.output)
        except AgentFailed as error:
            raise AgentFailed(str(error), session.session, session.cost) from None
        return session

    def charge(self, cost: float | None, budget: float) -> None:
        with self.task.lock:
            self.cost += cost or 0.0
            self.spent += cost if cost is not None else budget
