#!/usr/bin/env python3
"""Launch MediaMTX with private source overrides and a public-safe path map."""
import copy
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

from camera_sources import configured_sources, private_write

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "jomaa-deploy"))
import settings

CONFIG = json.loads((HERE / "config.json").read_text())
DECLARATION = json.loads((HERE / "deploy.json").read_text())


def prepare(config, environment, origin):
    server = copy.deepcopy(config["server"])
    endpoint = urlsplit(origin)
    server["metricsAddress"] = f"{endpoint.hostname}:{endpoint.port}"
    server["paths"] = {}
    sources = {}
    for camera in configured_sources(config, environment):
        server["paths"][camera.id] = {"source": "publisher"}
        sources[f"MTX_PATHS_{camera.id.upper()}_SOURCE"] = camera.value
    return server, sources


def runtime_config(config, environment, origin):
    server, _ = prepare(config, environment, origin)
    return server


def main():
    environment = {**os.environ, **settings.load_env(ROOT / settings.CONFIG["cloudflare"]["env"])}
    runtime, overrides = prepare(CONFIG, environment, DECLARATION["origin"])
    server = CONFIG["mediaMtx"]
    path = ROOT / server["runtimeConfigFile"]
    private_write(path, json.dumps(runtime))
    binary = str(ROOT / server["binaryFile"])
    os.chdir(path.parent)
    os.execve(binary, [binary, str(path)], {**environment, **overrides})


if __name__ == "__main__":
    main()
