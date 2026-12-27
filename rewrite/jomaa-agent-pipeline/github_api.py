"""GitHub CLI invocations for the configured landing repository."""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

from scope import CONFIG

SETTINGS = CONFIG["github"]
GITHUB_REMOTE = re.compile(r"github\.com[:/]([^/]+/[^/]+?)(?:\.git)?/?$")


def gh(*args: str) -> str:
    result = subprocess.run([SETTINGS["gh"], *args], capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(f"gh {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def repository() -> str:
    """The owner/name of the landing remote, which is a URL or the name of a remote of this checkout."""
    remote = CONFIG["landRemote"]
    if "/" not in remote and ":" not in remote:
        remote = subprocess.run(["git", "remote", "get-url", remote], capture_output=True, text=True,
                                check=True).stdout.strip()
    match = GITHUB_REMOTE.search(remote)
    if not match:
        raise RuntimeError(f"the landing remote is not a GitHub repository: {remote}")
    return match[1]


def create(branch: str, base: str, title: str, body: Path) -> int:
    print(gh("pr", "create", "--repo", repository(), "--head", branch, "--base", base, "--title", title,
             "--body-file", str(body)).strip())
    return 0


def merge(pull_request: str) -> int:
    gh("pr", "merge", pull_request, SETTINGS["mergeMethod"], "--delete-branch")
    print(gh("pr", "view", pull_request, "--json", "mergeCommit", "--jq", ".mergeCommit.oid").strip())
    return 0


def check_results(pull_request: str) -> list[dict]:
    result = subprocess.run([SETTINGS["gh"], "pr", "checks", pull_request, "--json", "name,bucket"],
                            capture_output=True, text=True)
    try:
        return json.loads(result.stdout) if result.stdout.strip() else []
    except ValueError:
        return []


def workflow_runs(repo: str, commit: str) -> list[dict]:
    return json.loads(gh("run", "list", "--repo", repo, "--workflow", SETTINGS["deployWorkflow"],
                         "--commit", commit, "--event", "push", "--json", "databaseId,status"))


def workflow_jobs(repo: str, run_id: int) -> list[dict]:
    return json.loads(gh("run", "view", str(run_id), "--repo", repo, "--json", "jobs"))["jobs"]
