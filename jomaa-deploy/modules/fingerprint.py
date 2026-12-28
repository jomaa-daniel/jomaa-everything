"""Read a revision's immutable source inputs and the deployment's state file digests."""
from __future__ import annotations

import hashlib
import inspect
import json
import subprocess
from pathlib import Path

import settings

ENGINE_ROOT = Path(__file__).resolve().parents[2]


def git_object(repo: Path, sha: str, path: str) -> str:
    result = subprocess.run(["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", f"{sha}:{path}"],
                            capture_output=True, text=True, timeout=settings.CONFIG["gitTimeoutSeconds"])
    if result.returncode:
        raise ValueError(f"{path} does not exist at {sha[:12]}")
    return result.stdout.strip()


def tree_entries(repo: Path, sha: str, directory: str) -> list[tuple[str, str]]:
    """(path, object id) of each top-level entry of a folder at a revision."""
    result = subprocess.run(["git", "-C", str(repo), "ls-tree", sha, f"{directory}/"], capture_output=True,
                            text=True, check=True, timeout=settings.CONFIG["gitTimeoutSeconds"])
    entries = [(line.split("\t", 1)[1], line.split()[2]) for line in result.stdout.splitlines()]
    if not entries:
        raise ValueError(f"{directory} does not exist at {sha[:12]}")
    return entries


def digest(file: Path) -> str:
    return hashlib.sha256(file.read_bytes()).hexdigest()


def implementation(release: Path, contributors: tuple) -> dict[str, str]:
    """Use the release's copy of each module class and its shared implementation."""
    root = release.resolve()
    found = {}
    for item in contributors:
        try:
            source = inspect.getsourcefile(item)
        except TypeError:
            continue
        if source is None:
            continue
        path = Path(source).resolve()
        base = next((r for r in (root, ENGINE_ROOT) if path.is_relative_to(r)), None)
        if base is None:
            continue
        relative = path.relative_to(base)
        copy = root / relative
        if copy.is_file():
            found[relative.as_posix()] = digest(copy)
    return found


def folder_inputs(repo: Path, sha: str, directory: str, owned: set[str], inputs: list[str]) -> dict[str, str]:
    ids = {path: oid for path, oid in tree_entries(repo, sha, directory) if path not in owned}
    ids.update({path: git_object(repo, sha, path) for path in inputs})
    return ids


def fingerprint(kind: str, objects: dict, code: dict, state: dict, declaration: dict) -> str:
    inputs = dict(kind=kind, objects=objects, code=code, state=state, declaration=declaration)
    return hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
