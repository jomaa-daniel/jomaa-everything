#!/usr/bin/env python3
"""The pipeline's default GitHub commands, through the gh CLI.

create <branch> <base> <title> <body-file>   open a pull request; prints its URL
checks <pull-request>                        wait for every check; exit 0 when none failed
merge <pull-request>                         merge and delete the branch; prints the merge commit
deploy <commit>                              wait for the deploy workflow run of a commit;
                                             exit 0 when its deploy job succeeded
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import time
from pathlib import Path

from github_api import SETTINGS, check_results, create, merge, repository, workflow_jobs, workflow_runs

PASSING = {"pass", "skipping"}
PENDING = "pending"
SUCCESS = "success"
COMPLETED = "completed"


class StableChecks:
    """Require the same finished checks in two consecutive polls."""

    def __init__(self):
        self.previous = None

    def observe(self, found: list[dict]) -> list[str] | None:
        finished = found and all(c["bucket"] != PENDING for c in found)
        current = sorted((c["name"], c["bucket"]) for c in found)
        if finished and current == self.previous:
            return [c["name"] for c in found if c["bucket"] not in PASSING]
        self.previous = current if finished else None
        return None


def checks(pull_request: str) -> int:
    history = StableChecks()
    while True:
        failed = history.observe(check_results(pull_request))
        if failed is not None:
            for name in failed:
                print(f"check failed: {name}", file=sys.stderr)
            return 1 if failed else 0
        time.sleep(SETTINGS["pollSeconds"])


def deployment_result(jobs: list[dict]) -> int:
    job = next((j for j in jobs if j["name"] == SETTINGS["deployJob"]), None)
    if job is None or job.get("conclusion") != SUCCESS:
        print(f"the {SETTINGS['deployJob']} job concluded {job and job.get('conclusion')}", file=sys.stderr)
        return 1
    return 0


def deploy(commit: str) -> int:
    repo = repository()
    while True:
        done = [run for run in workflow_runs(repo, commit) if run["status"] == COMPLETED]
        if done:
            return deployment_result(workflow_jobs(repo, done[0]["databaseId"]))
        time.sleep(SETTINGS["pollSeconds"])


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = root.add_subparsers(dest="command", required=True)
    opening = commands.add_parser("create")
    for name in ("branch", "base", "title"):
        opening.add_argument(name)
    opening.add_argument("body", type=Path)
    opening.set_defaults(run=lambda args: create(args.branch, args.base, args.title, args.body))
    waiting = commands.add_parser("checks")
    waiting.add_argument("pull_request")
    waiting.set_defaults(run=lambda args: checks(args.pull_request))
    merging = commands.add_parser("merge")
    merging.add_argument("pull_request")
    merging.set_defaults(run=lambda args: merge(args.pull_request))
    deployment = commands.add_parser("deploy")
    deployment.add_argument("commit")
    deployment.set_defaults(run=lambda args: deploy(args.commit))
    return root


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        return args.run(args)
    except (RuntimeError, subprocess.CalledProcessError, ValueError, KeyError) as error:
        print(f"github: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
