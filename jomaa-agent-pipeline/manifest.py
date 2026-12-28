"""Validate the author's hidden-test manifest and evaluate its ordered commands."""
from __future__ import annotations

import sys
from pathlib import Path

from processes import PipelineError, run_command
from scope import CONFIG

MANIFEST = Path(".blind/manifest.json")
KINDS = ("fail_to_pass", "pass_to_pass")


def relative(value: object) -> str:
    if (not isinstance(value, str) or not value or Path(value).is_absolute()
            or any(part in ("", ".", "..") for part in value.split("/"))):
        raise PipelineError(f"expected a repository-relative path: {value!r}")
    return value


def command(item: object, what: str) -> dict:
    if (not isinstance(item, dict) or not isinstance(item.get("command"), list) or not item["command"]
            or any(not isinstance(a, str) for a in item["command"])):
        raise PipelineError(f"{what} needs a nonempty command array")
    cwd = item.get("cwd", ".")
    return {**item, "cwd": cwd if cwd == "." else relative(cwd)}


def validate(manifest: object) -> dict:
    if not isinstance(manifest, dict) or set(manifest) != {"setup", "tests", "files"}:
        raise PipelineError("the manifest has exactly the keys setup, tests and files")
    files = [relative(f) for f in manifest["files"]] if isinstance(manifest["files"], list) else None
    if not files:
        raise PipelineError("the manifest lists no files")
    if not isinstance(manifest["setup"], list) or not isinstance(manifest["tests"], list):
        raise PipelineError("setup and tests are arrays")
    setup = [command(s, "a setup step") for s in manifest["setup"]]
    tests, ids = [], set()
    for test in manifest["tests"]:
        test = command(test, "a test")
        if not isinstance(test.get("id"), str) or not test["id"] or test["id"] in ids:
            raise PipelineError(f"tests need unique ids: {test.get('id')!r}")
        if test.get("kind") not in KINDS:
            raise PipelineError(f"test {test['id']} has kind {test.get('kind')!r}, not one of {KINDS}")
        if not isinstance(test.get("clause"), str) or not test["clause"]:
            raise PipelineError(f"test {test['id']} names no instruction clause")
        ids.add(test["id"])
        tests.append(test)
    if not any(t["kind"] == "fail_to_pass" for t in tests):
        raise PipelineError("the manifest has no fail_to_pass test")
    return {"setup": setup, "tests": tests, "files": files}


def public(manifest: dict) -> list[dict]:
    return [{"id": t["id"], "kind": t["kind"], "clause": t["clause"]} for t in manifest["tests"]]


def run_tests(manifest: dict, tree: Path) -> dict[str, bool]:
    """Run the setup steps, then each test on its own; a test passes when its command exits 0."""
    setup_ok = all(run_step(step, tree) for step in manifest["setup"])
    return {test["id"]: setup_ok and run_step(test, tree) for test in manifest["tests"]}


def run_step(step: dict, tree: Path) -> bool:
    argv = [sys.executable if a == "{python}" else a for a in step["command"]]
    return run_command(argv, tree / step["cwd"], CONFIG["testTimeoutSeconds"])[0] == 0
