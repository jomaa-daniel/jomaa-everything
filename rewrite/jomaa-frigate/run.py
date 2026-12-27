#!/usr/bin/env python3
"""Generate Frigate's camera configuration and supervise its private container."""
from __future__ import annotations

import copy
import json
import os
import signal
import subprocess
import sys
import threading
from contextlib import contextmanager
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "jomaa-deploy"))
import container
import settings

sys.path.insert(0, str(ROOT / "jomaa-cameras"))
from camera_sources import configured_sources, private_write

CONFIG = json.loads((HERE / "config.json").read_text())
DECLARATION = json.loads((HERE / "deploy.json").read_text())
CONFIG_NAME = "config.yml"
CONFIG_MOUNT = "/config"
MEDIA_MOUNT = "/media/frigate"
VERSION_PATH = "/api/version"


def cameras_config():
    hub = json.loads((ROOT / CONFIG["hubSettingsFile"]).read_text())
    return json.loads((ROOT / hub["cameraConfigFile"]).read_text())


def runtime_config(config: dict, cameras: dict, environment: dict) -> tuple[dict, dict]:
    runtime = copy.deepcopy(config["engine"])
    runtime["cameras"] = {}
    secrets = {}
    if not config["enabled"]:
        return runtime, secrets
    for source in configured_sources(cameras, environment, monitoring=True):
        env_key = f"FRIGATE_{source.camera['sourceEnv']}"
        secrets[env_key] = source.value
        overrides = copy.deepcopy(source.camera["monitoring"]["config"])
        if "inputs" in overrides.get("ffmpeg", {}):
            raise ValueError("Camera inputs come from sourceEnv")
        overrides.setdefault("ffmpeg", {})["inputs"] = [
            {"path": "{" + env_key + "}", "roles": ["detect", "record"]}]
        runtime["cameras"][source.id] = overrides
    return runtime, secrets


def write_runtime(runtime: dict, secrets: dict) -> tuple[dict[str, Path], Path]:
    directory = settings.path(CONFIG["configDirectory"])
    media = settings.path(CONFIG["mediaDirectory"])
    if not directory.is_absolute() or not media.is_absolute():
        raise ValueError("Frigate persistent directories must be absolute or home-relative")
    private_write(directory / CONFIG_NAME, json.dumps(runtime))
    media.mkdir(parents=True, exist_ok=True)
    media.chmod(0o700)
    env_file = ROOT / CONFIG["environmentFile"]
    private_write(env_file, "".join(f"{key}={value}\n" for key, value in secrets.items()))
    return {CONFIG_MOUNT: directory, MEDIA_MOUNT: media}, env_file


class Monitoring:
    def __init__(self, config, child):
        self.config = config
        self.child = child
        self.origin = config["container"]["ports"]["api"]["origin"]
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def status(self):
        if self.child is None:
            return True, "unconfigured" if self.config["enabled"] else "disabled"
        if self.child.poll() is None:
            try:
                timeout = self.config["health"]["requestTimeoutSeconds"]
                with self.opener.open(self.origin + VERSION_PATH, timeout=timeout) as response:
                    if response.status == 200:
                        return True, "ready"
            except (OSError, urllib.error.URLError):
                pass
        return False, "unavailable"

    def supervise(self, stopped):
        while not stopped.wait(self.config["health"]["pollSeconds"]):
            if self.child is not None and self.child.poll() is not None:
                raise RuntimeError("Frigate container stopped")


@contextmanager
def monitoring_service(runtime, secrets):
    child = None
    spec = CONFIG["container"]
    try:
        if runtime["cameras"]:
            container.clear_stopped_service(spec)
            mounts, env_file = write_runtime(runtime, secrets)
            child = subprocess.Popen(container.arguments(spec, mounts, env_file),
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        yield Monitoring(CONFIG, child)
    finally:
        try:
            if child is not None:
                container.stop(spec)
                child.wait(timeout=spec["stopTimeoutSeconds"])
        finally:
            (ROOT / CONFIG["environmentFile"]).unlink(missing_ok=True)


@contextmanager
def health_listener(service):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != DECLARATION["health"]["path"]:
                self.send_error(404)
                return
            ready, state = service.status()
            body = json.dumps({"ok": ready, "state": state}).encode()
            self.send_response(200 if ready else 503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    address = urlsplit(DECLARATION["origin"])
    with ThreadingHTTPServer((address.hostname, address.port), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield
        finally:
            server.shutdown()
            thread.join()


def main() -> None:
    environment = {**os.environ, **settings.load_env(ROOT / settings.CONFIG["cloudflare"]["env"])}
    runtime, secrets = runtime_config(CONFIG, cameras_config(), environment)
    if sys.argv[1:] == ["--prepare"]:
        container.validate(CONFIG["container"])
        if runtime["cameras"]:
            container.prepare(CONFIG["container"])
        return
    if sys.argv[1:]:
        raise SystemExit("Usage: run.py [--prepare]")
    stopped = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stopped.set())
    with monitoring_service(runtime, secrets) as service, health_listener(service):
        service.supervise(stopped)


if __name__ == "__main__":
    main()
