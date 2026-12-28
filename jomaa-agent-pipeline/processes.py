"""Track the process groups of one job, including timeouts and interruptions."""
from __future__ import annotations

import os
import signal
import subprocess
import threading
from pathlib import Path

from scope import CONFIG


class PipelineError(Exception):
    pass


class Interrupted(PipelineError):
    def __init__(self) -> None:
        super().__init__("the job was interrupted")


class Children:
    """Every process a job starts, each in its own process group, so an interrupt can stop them all."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.running: set[subprocess.Popen] = set()
        self.interrupted = threading.Event()

    def start(self, argv: list[str], **kwargs) -> subprocess.Popen:
        with self.lock:
            if self.interrupted.is_set():
                raise Interrupted()
            process = subprocess.Popen(argv, start_new_session=True, **kwargs)
            self.running.add(process)
            return process

    def finish(self, process: subprocess.Popen) -> None:
        with self.lock:
            self.running.discard(process)
        if self.interrupted.is_set():
            raise Interrupted()

    def stop_all(self) -> None:
        with self.lock:
            self.interrupted.set()
            running = list(self.running)
        for process in running:
            kill(process)

    def reset(self) -> None:
        self.interrupted.clear()


def kill(process: subprocess.Popen) -> None:
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


CHILDREN = Children()


def child_env() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if k not in CONFIG["clearEnvironment"]}


def run_command(argv: list[str], cwd: Path, timeout: float, capture: bool = False) -> tuple[int, str]:
    """Run a command in its own process group; returns its exit code (-1 on timeout) and, if captured, stdout."""
    try:
        process = CHILDREN.start(argv, cwd=cwd, env=child_env(), stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                                 stderr=None if capture else subprocess.DEVNULL, text=True)
    except OSError as error:
        return 127, str(error)
    try:
        out, _ = process.communicate(timeout=timeout)
        code = process.returncode
    except subprocess.TimeoutExpired:
        kill(process)
        out, _ = process.communicate()
        code = -1
    finally:
        CHILDREN.finish(process)
    return code, out or ""
