"""Launch one bounded role session and collect its structured output."""
from __future__ import annotations

import json
import os
import shlex
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from processes import CHILDREN, Children, Interrupted, PipelineError, child_env, kill, run_command
from responses import schema, schema_errors
from scope import CONFIG

HERE = Path(__file__).resolve().parent
PROMPTS = HERE / "prompts"
STRUCTURED_OUTPUT = "StructuredOutput"


class AgentFailed(PipelineError):
    def __init__(self, message: str, session: str | None = None, cost: float | None = None):
        super().__init__(message)
        self.session = session
        self.cost = cost


@dataclass
class Session:
    output: dict
    session: str | None
    cost: float | None


def claude() -> str:
    for candidate in CONFIG["claude"]:
        found = shutil.which(os.path.expanduser(candidate))
        if found:
            return found
    raise PipelineError("no Claude Code executable from config.json claude was found")


def role_tools(role: str) -> list[str]:
    """The role's tools plus the tool that returns its structured response."""
    return [*CONFIG["roles"][role]["tools"], STRUCTURED_OUTPUT]


def agent_argv(role: str, workspace: Path, resume: str | None) -> list[str]:
    settings = CONFIG["roles"][role]
    tools = ",".join(role_tools(role))
    hook = shlex.join([sys.executable, str(HERE / "guard.py"), "--workspace", str(workspace), "--tools", tools])
    hooks = {"hooks": {"PreToolUse": [{"matcher": "*", "hooks": [{"type": "command", "command": hook}]}]}}
    argv = [claude(), "-p", "--restricted", "--strict-mcp-config", "--disable-slash-commands",
            "--model", settings["model"], "--effort", settings["effort"],
            "--tools", ",".join(settings["tools"]), "--allowedTools", tools, "--permission-mode", "dontAsk",
            "--permission-prompts", "none", "--max-budget-usd", str(settings["budgetUsd"]),
            "--settings", json.dumps(hooks), "--append-system-prompt", (PROMPTS / f"{role}.md").read_text(),
            "--json-schema", json.dumps(schema(role)), "--output-format", "stream-json", "--verbose"]
    if not settings["persist"]:
        argv.append("--no-session-persistence")
    if resume:
        argv += ["--resume", resume]
    return argv


def run_agent(role: str, workspace: Path, prompt: str, log: Path, transcript: Path | None = None,
              resume: str | None = None) -> Session:
    """Run one headless session within its role's turn limit and the agent deadline."""
    settings = CONFIG["roles"][role]
    with log.open("w") as errors:
        process = CHILDREN.start(agent_argv(role, workspace, resume), cwd=workspace, stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=errors, text=True, env=child_env())
    finished = threading.Event()
    deadline = time.time() + CONFIG["agentTimeoutSeconds"]
    stopped: list[str] = []

    def watch() -> None:
        while not finished.wait(CONFIG["agentWatchSeconds"]):
            if time.time() > deadline:
                stopped.append("ran past agentTimeoutSeconds")
                kill(process)
                return

    threading.Thread(target=watch, daemon=True).start()
    result: dict | None = None
    session: str | None = None
    turns: set[str] = set()
    sink = transcript.open("w") if transcript else None
    try:
        process.stdin.write(prompt)
        process.stdin.close()
        for line in process.stdout:
            if sink:
                sink.write(line)
                sink.flush()
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if not isinstance(record, dict):
                continue
            session = record.get("session_id") or session
            if record.get("type") == "assistant":
                turns.add(str((record.get("message") or {}).get("id")))
                if len(turns) > settings["maxTurns"] and not stopped:
                    stopped.append("ran past its maxTurns")
                    kill(process)
            if record.get("type") == "result":
                result = record
        process.wait()
    finally:
        finished.set()
        process.stdout.close()
        if sink:
            sink.close()
        CHILDREN.finish(process)
    cost = result.get("total_cost_usd") if result else None
    cost = float(cost) if isinstance(cost, (int, float)) else None
    if stopped:
        raise AgentFailed(f"the {role} session {stopped[0]}", session, cost)
    if result is None or result.get("is_error") or process.returncode:
        detail = str(result.get("result", ""))[:500] if result else ""
        raise AgentFailed(f"the {role} session failed (exit {process.returncode}); see {log}: {detail}", session, cost)
    output = result.get("structured_output")
    if not isinstance(output, dict):
        raise AgentFailed(f"the {role} session returned no structured output", session, cost)
    return Session(output, session, cost)


def check_output(role: str, output: dict) -> None:
    errors = schema_errors(output, schema(role))
    if errors:
        raise AgentFailed(f"the {role} response does not match its schema: " + "; ".join(errors[:5]))
