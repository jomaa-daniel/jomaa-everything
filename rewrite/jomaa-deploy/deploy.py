#!/usr/bin/env python3
"""Deploy verified repository releases on the home server: signed receiver, releases and module activation."""
from __future__ import annotations

import fcntl
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import deployment_cli as cli
import engine
import installation
import native
import settings
import nodes
from cloudflare_api import CloudflareError
from modules import VERIFY_JOB, Context, DeployError
from deployment_cli import Command
from outcomes import ReleaseStatus
from releases import RELEASE_TEMP, ActivationReceipt, extract_release, is_ancestor, prune_releases
from settings import load_env

CONFIG = settings.CONFIG
SOURCE = Path(__file__).resolve().parent.parent
UNIT_DIR = settings.path(CONFIG["unitDirectory"])
WEBHOOK_PATH = settings.WEBHOOK_PATH
ERRORS = (DeployError, CloudflareError, OSError, ValueError, subprocess.SubprocessError, urllib.error.URLError)


def run(*args: str, cwd: Path | None = None, capture: bool = False) -> str:
    r = subprocess.run(args, cwd=cwd, check=True, text=True, stdout=subprocess.PIPE if capture else None,
                       timeout=CONFIG["commandTimeoutSeconds"])
    return r.stdout.strip() if capture else ""


def github_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json",
                                                  "User-Agent": CONFIG["userAgent"]})
    with urllib.request.urlopen(request, timeout=CONFIG["github"]["timeoutSeconds"]) as response:
        return json.load(response)


def run_api(repo: str, run_id: int) -> str:
    owner, name = repo.split("/", 1)
    return (f"{CONFIG['github']['api']}/repos/{urllib.parse.quote(owner)}/{urllib.parse.quote(name)}"
            f"/actions/runs/{run_id}")


def github_jobs(repo: str, run_id: int, attempt: int) -> dict[str, str | None]:
    """The conclusion of every job of one run attempt, by job name."""
    jobs: dict[str, str | None] = {}
    per_page = CONFIG["github"]["jobsPerPage"]
    page = 1
    while True:
        batch = github_json(f"{run_api(repo, run_id)}/attempts/{attempt}/jobs?per_page={per_page}&page={page}"
                            ).get("jobs", [])
        for job in batch:
            jobs[job.get("name")] = job.get("conclusion")
        if len(batch) < per_page:
            return jobs
        page += 1


def verify_run(repo: str, sha: str, run_id: int, attempt: int) -> None:
    """Check the requested push and the completed verify job on GitHub."""
    info = github_json(run_api(repo, run_id))
    if (info.get("event") != "push" or info.get("head_branch") != "main" or info.get("head_sha") != sha
            or info.get("path") != CONFIG["github"]["workflow"]
            or info.get("run_attempt") != attempt or info.get("repository", {}).get("full_name") != repo
            or info.get("status") not in ("in_progress", "completed")
            or info.get("conclusion") not in (None, "success")):
        raise DeployError("request does not match a main-branch deployment workflow run")
    if github_jobs(repo, run_id, attempt).get(VERIFY_JOB) != "success":
        raise DeployError("GitHub has not reported a successful verification job")


def context(source: Path, deploy_dir: Path, release: Path, sha: str) -> Context:
    """The activation context; fingerprints read the receiver's git cache when it has the revision."""
    cache = deploy_dir / "git-cache"
    cached = cache.exists() and subprocess.run(
        ["git", "-C", str(cache), "cat-file", "-e", f"{sha}^{{commit}}"], capture_output=True,
        timeout=CONFIG["gitTimeoutSeconds"]).returncode == 0
    return Context(source, deploy_dir, release, sha, cache if cached else source, unit_dir=UNIT_DIR)


def activate_revision(source: Path, deploy_dir: Path, repo_name: str, sha: str, run_id: int, attempt: int) -> dict:
    """Deploy the modules of an extracted release whose checks succeeded in the given run attempt."""

    def activate(release: Path) -> dict:
        try:
            jobs = github_jobs(repo_name, run_id, attempt)
        except (OSError, ValueError, urllib.error.URLError) as error:
            print(f"could not read the workflow's jobs; modules with checks are ineligible: {error}",
                  file=sys.stderr, flush=True)
            jobs = {}
        return engine.activate(context(source, deploy_dir, release, sha), jobs)

    return ActivationReceipt(deploy_dir, sha, run_id, attempt).apply_once(activate)


def install(source: Path, deploy_dir: Path, repo: str, tunnel_name: str, node_id: str | None = None) -> None:
    sha = run("git", "-C", str(source), "rev-parse", "HEAD", capture=True)
    if run("git", "-C", str(source), "status", "--porcelain", "--untracked-files=no", capture=True):
        raise DeployError("commit tracked changes before installing the deployment receiver")
    selected_node = nodes.get(CONFIG, node_id, deploy_dir)
    if not selected_node["enabled"]:
        raise DeployError("enable the node in the catalog before installation")
    modules, failures = engine.discover(source)
    modules = nodes.select(modules, selected_node)
    if failures:
        raise DeployError("modules failed to load: " + "; ".join(f"{d}: {e}" for d, e in failures.items()))
    native.init_config(source / "jomaa-home-hub")
    native.provision(source, load_env(source / CONFIG["cloudflare"]["env"]), tunnel_name)
    secret = installation.initialize_identity(deploy_dir, selected_node)
    current = deploy_dir / "current"
    installation.check_state(current, source, sha, modules)
    release = extract_release(source, sha, deploy_dir)
    if not current.exists() or (current / ".revision").read_text().strip() != sha:
        print(json.dumps(engine.activate(context(source, deploy_dir, release, sha), None), indent=2))
    unit = installation.install_unit(source, deploy_dir, repo, UNIT_DIR)
    run("systemctl", "--user", "daemon-reload")
    run("systemctl", "--user", "enable", unit)
    run("systemctl", "--user", "restart", unit)
    prune_releases(deploy_dir, CONFIG["releasesKept"])
    print(f"Deployment receiver installed for {repo} main; secret file: {secret}")


def run_engine(release: Path, source: Path, deploy_dir: Path, repo_name: str, sha: str,
               run_id: int, attempt: int) -> dict:
    """Run the release's own activation and return the result it reports."""
    result = deploy_dir / "result.json"
    result.unlink(missing_ok=True)
    env = {**os.environ, "JOMAA_DEPLOY_SOURCE": str(source), "JOMAA_DEPLOY_HOME": str(deploy_dir),
           "JOMAA_DEPLOY_REPO": repo_name}
    subprocess.run([sys.executable, str(release / "jomaa-deploy/deploy.py"), "activate", "--sha", sha,
                    "--run-id", str(run_id), "--attempt", str(attempt), "--result", str(result)],
                   cwd=release / "jomaa-deploy", env=env, check=True)
    value = json.loads(result.read_text())
    if not isinstance(value, dict) or not isinstance(value.get("status"), str):
        raise DeployError("activation reported no status")
    return value


def deploy_revision(source: Path, deploy_dir: Path, repo_name: str, candidate: str,
                    run_id: int, attempt: int) -> dict:
    current = (deploy_dir / "current").resolve(strict=True)
    deployed = (current / ".revision").read_text().strip()
    cache = deploy_dir / "git-cache"
    if not cache.exists():
        run("git", "init", "--bare", str(cache))
    run("git", "-C", str(cache), "fetch", "--no-tags", f"{CONFIG['github']['remote']}/{repo_name}.git", "main")
    if not is_ancestor(cache, candidate, "FETCH_HEAD"):
        raise DeployError("successful workflow commit is not on the current main branch")
    if candidate != deployed and is_ancestor(cache, candidate, deployed):
        return {"status": ReleaseStatus.OLDER}
    if not is_ancestor(cache, deployed, candidate):
        raise DeployError("main does not descend from the deployed revision; manual intervention required")
    release = extract_release(cache, candidate, deploy_dir)
    return run_engine(release, source, deploy_dir, repo_name, candidate, run_id, attempt)


def authenticate(body: bytes, signature: str, key: bytes, repo: str, now: float) -> dict:
    expected = "sha256=" + hmac.new(key, body, hashlib.sha256).hexdigest()
    if not re.fullmatch(r"sha256=[0-9a-f]{64}", signature) or not hmac.compare_digest(signature, expected):
        raise DeployError("invalid signature")
    try:
        payload = json.loads(body)
        if not isinstance(payload, dict):
            raise ValueError("request must be an object")
        sha, run_id, attempt, timestamp = (payload[k] for k in ("sha", "run_id", "attempt", "timestamp"))
        if (payload.get("repo") != repo or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{40}", sha)
                or type(run_id) is not int or run_id <= 0 or type(attempt) is not int or attempt <= 0
                or type(timestamp) is not int or abs(now - timestamp) > 300):
            raise ValueError("invalid fields")
    except (KeyError, ValueError, TypeError, json.JSONDecodeError) as e:
        raise DeployError("invalid or expired deployment request") from e
    return payload


def receiver(source: Path, deploy_dir: Path, repo: str, secret: bytes) -> type[BaseHTTPRequestHandler]:
    """The request handler of the deployment receiver."""

    class Handler(BaseHTTPRequestHandler):
        def respond(self, status: int, value: dict) -> None:
            body = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_POST(self) -> None:
            if self.path != WEBHOOK_PATH:
                self.respond(404, {"error": "not found"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 4096:
                    raise DeployError("invalid request length")
                self.connection.settimeout(10)
                body = self.rfile.read(length)
                payload = authenticate(body, self.headers.get("X-Jomaa-Signature", ""), secret, repo, time.time())
            except (DeployError, ValueError, OSError):
                self.respond(403, {"error": "unauthorized"})
                return
            current = deploy_dir / "current"
            before = current.resolve()
            try:
                with (deploy_dir / "deploy.lock").open("w") as lock:
                    try:
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError:
                        self.respond(409, {"error": "deployment already running"})
                        return
                    verify_run(repo, payload["sha"], payload["run_id"], payload["attempt"])
                    result = deploy_revision(source, deploy_dir, repo, payload["sha"],
                                             payload["run_id"], payload["attempt"])
                self.respond(200, {**result, "sha": payload["sha"]})
            except ERRORS as e:
                print(f"deployment failed: {e}", file=sys.stderr, flush=True)
                self.respond(500, {"error": "deployment failed; see server logs"})
            if current.resolve() != before:
                self.server.shutdown()

        def log_message(self, fmt, *args) -> None:
            # Do not log signatures, request bodies, or credentials.
            print("deployment request handled", flush=True)

    return Handler


def serve(source: Path, deploy_dir: Path, repo: str) -> None:
    secret = (deploy_dir / "webhook-secret").read_bytes().strip()
    if len(secret) < 32:
        raise DeployError("deployment webhook secret is missing or too short")
    handler = receiver(source, deploy_dir, repo, secret)
    port = CONFIG["webhook"]["port"]
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    server.daemon_threads = False
    print(f"Deployment receiver listening on 127.0.0.1:{port}", flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    # A response that moved current stops the server once its requests finish; the systemd service, with
    # Restart=always, then loads the new release.


def self_check(source: Path, deploy_dir: Path, repo: str) -> None:
    """Load everything serve needs up to binding its socket, without the secret or the network."""
    receiver(source, deploy_dir, repo, b"")
    port = CONFIG["webhook"]["port"]
    if type(port) is not int or not 0 < port < 65536:
        raise DeployError(f"invalid receiver port: {port!r}")
    print("self-check passed", flush=True)


def main(argv: list[str] | None = None) -> int:
    args = cli.parse(argv, __doc__, CONFIG)
    source = Path(os.environ.get("JOMAA_DEPLOY_SOURCE", str(SOURCE))).resolve()
    deploy_dir = settings.deploy_dir()
    try:
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", args.repo):
            raise DeployError("repo must be OWNER/REPOSITORY")
        if args.command is Command.NODES:
            cli.enabled_nodes(CONFIG, args.json)
            return 0
        if args.command is Command.MODULES:
            cli.list_modules(source, args.json)
            return 0

        node = cli.installation(CONFIG, args.node, deploy_dir)
        if args.command is Command.PLAN:
            return cli.plan(source, CONFIG, node)
        if args.command is Command.SELF_CHECK:
            self_check(source, deploy_dir, args.repo)
            return 0

        deploy_dir.mkdir(parents=True, exist_ok=True)
        match args.command:
            case Command.ACTIVATE:
                # The receiver holds deploy.lock during activation.
                result = activate_revision(source, deploy_dir, args.repo, args.sha, args.run_id, args.attempt)
                args.result.write_text(json.dumps(result))
            case Command.INSTALL:
                with (deploy_dir / "deploy.lock").open("w") as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    install(source, deploy_dir, args.repo, args.tunnel_name or node["tunnelName"], node["id"])
            case Command.SERVE:
                serve(source, deploy_dir, args.repo)
            case _:
                raise DeployError("invalid deployment command")
        return 0
    except ERRORS as e:
        print(f"deployment failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
