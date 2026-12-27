#!/usr/bin/env python3
"""Request deployment of this verified GitHub Actions run."""

import argparse
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import settings
import nodes

from outcomes import ReleaseStatus


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def destination_url(config: dict, node_id: str | None) -> str:
    destination = nodes.get(config, node_id)
    if not destination["enabled"]:
        raise ValueError("destination node is disabled")
    override = os.environ.get("JOMAA_DEPLOY_URL") if nodes.gateway(destination) else None
    url = override or f"https://{destination['hostname']}{settings.WEBHOOK_PATH}"
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise ValueError("deployment URL must be HTTPS without credentials or fragment")
    return url


def signed_request(url: str, key: str, payload: dict, config: dict) -> urllib.request.Request:
    payload["timestamp"] = int(time.time())
    body = json.dumps(payload, separators=(",", ":")).encode()
    signature = "sha256=" + hmac.new(key.encode(), body, hashlib.sha256).hexdigest()
    return urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json", "X-Jomaa-Signature": signature,
        "User-Agent": config["userAgent"]})


def deliver(url: str, key: str, payload: dict, config: dict) -> dict:
    retry = config["notify"]
    opener = urllib.request.build_opener(NoRedirect())
    deadline = time.monotonic() + retry["deadlineSeconds"]
    while True:
        request = signed_request(url, key, payload, config)
        try:
            with opener.open(request, timeout=retry["requestTimeoutSeconds"]) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            error.close()
            if error.code not in retry["retryStatuses"] or time.monotonic() >= deadline:
                raise
        except (OSError, urllib.error.URLError):
            if time.monotonic() >= deadline:
                raise
        print("Waiting for the deployment receiver to reconnect...", flush=True)
        time.sleep(retry["retryDelaySeconds"])


def report(result: dict, payload: dict) -> int:
    if result.get("sha") != payload["sha"] or result.get("status") not in tuple(ReleaseStatus):
        raise ValueError("unexpected response from deployment receiver")
    print(f"Deployment result: {result['status']} ({payload['sha'][:12]})")
    for name, status in sorted(result.get("modules", {}).items()):
        print(f"  {name}: {status}")
    if result["status"] == ReleaseStatus.PARTIAL:
        print(f"  ingress: {json.dumps(result.get('ingress', {}))}")
        print(f"  engine: {result.get('engine')}")
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node", help="destination installation ID")
    args = parser.parse_args(argv or [])
    config = settings.CONFIG

    try:
        key = os.environ.get("JOMAA_DEPLOY_SECRET", "")
        if len(key) < 32:
            raise ValueError("JOMAA_DEPLOY_SECRET is not configured")
        url = destination_url(config, args.node)
        payload = {"repo": os.environ["GITHUB_REPOSITORY"], "sha": os.environ["GITHUB_SHA"],
                   "run_id": int(os.environ["GITHUB_RUN_ID"]), "attempt": int(os.environ["GITHUB_RUN_ATTEMPT"]),
                   "timestamp": int(time.time())}
        return report(deliver(url, key, payload, config), payload)
    except (KeyError, ValueError, OSError, urllib.error.URLError) as e:
        print(f"deployment request failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
