"""Start the pinned vision model on a temporary loopback endpoint."""

import base64
import hashlib
import json
import shutil
import socket
import subprocess
import tarfile
import time
from contextlib import contextmanager
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener, urlopen

HEALTH = "/health"
COMPLETIONS = "/v1/chat/completions"
MODEL_ALIAS = "ui-review"
LOOPBACK = "127.0.0.1"
local_http = build_opener(ProxyHandler({}))


def asset(path, source, timeout):
    def matches(file):
        with file.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == source["sha256"]

    if path.exists() and matches(path):
        return path
    partial = path.with_suffix(".partial")
    try:
        print(f"Downloading {path.name}", flush=True)
        with urlopen(source["url"], timeout=timeout) as response, partial.open("wb") as stream:
            shutil.copyfileobj(response, stream)
        if not matches(partial):
            raise ValueError(f"SHA-256 mismatch for {path.name}")
        partial.replace(path)
    finally:
        partial.unlink(missing_ok=True)
    return path


@contextmanager
def start_model(cache, directory, config):
    cache.mkdir(parents=True, exist_ok=True)
    timeout = config["downloadTimeoutSeconds"]
    archive = asset(cache / "llama.tar.gz", config["engine"], timeout)
    model = asset(cache / "model.gguf", config["model"], timeout)
    projector = asset(cache / "projector.gguf", config["projector"], timeout)
    with tarfile.open(archive) as bundle:
        bundle.extractall(directory, filter="data")
    with socket.socket() as address:
        address.bind((LOOPBACK, 0))
        port = address.getsockname()[1]
    origin = f"http://{LOOPBACK}:{port}"
    log = directory / "runtime.log"
    command = [
        directory / config["engine"]["executable"],
        "--alias", MODEL_ALIAS, "--model", model, "--mmproj", projector,
        "--host", LOOPBACK, "--port", str(port), "--parallel", "1",
        "--gpu-layers", "0", "--no-mmproj-offload", "--cache-ram", "0", "--no-webui", "--jinja",
        "--ctx-size", str(config["contextTokens"]), "--image-max-tokens", str(config["imageTokens"]),
    ]
    with log.open("wb") as output, subprocess.Popen(command, stdout=output, stderr=output) as process:
        try:
            ready_by = time.monotonic() + config["startupTimeoutSeconds"]
            while process.poll() is None and time.monotonic() < ready_by:
                try:
                    with local_http.open(origin + HEALTH, timeout=1):
                        break
                except (URLError, TimeoutError):
                    time.sleep(1)
            else:
                lines = log.read_text(errors="replace").splitlines()
                raise RuntimeError("Vision runtime did not become ready. " + "\n".join(lines[-8:]))
            yield origin
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()


def image_part(image):
    content = base64.b64encode(image.read_bytes()).decode("ascii")
    return {"type": "image_url", "image_url": {"url": "data:image/png;base64," + content}}


def model_turn(origin, prompt, images, config, schema):
    content = [{"type": "text", "text": prompt}]
    for image in images:
        content.extend(
            ({"type": "text", "text": f"Screenshot {image.name}:"}, image_part(image))
        )
    payload = {
        "model": MODEL_ALIAS,
        "messages": [{"role": "user", "content": content}],
        "max_tokens": config["responseTokens"],
        "temperature": 0,
        "response_format": {"type": "json_schema", "schema": schema},
    }
    request = Request(origin + COMPLETIONS, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with local_http.open(request, timeout=config["turnTimeoutSeconds"]) as response:
        completion = json.load(response)["choices"][0]
    if completion["finish_reason"] != "stop":
        raise ValueError("The vision model did not finish its review response")
    return json.loads(completion["message"]["content"])
