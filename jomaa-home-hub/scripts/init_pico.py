#!/usr/bin/env python3
"""Prepare Pico Wi-Fi health firmware; USB writes require --install and an explicit --port.

Requires MicroPython already installed. Does not flash UF2 or auto-select a USB device.
Secrets are read from private files or prompts and written only to a private output directory.
"""
from __future__ import annotations

import argparse
import getpass
import importlib.util
import json
import os
import re
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from enum import Enum
from pathlib import Path

HUB_DIR = Path(__file__).resolve().parents[1]
CLIENT = json.loads((HUB_DIR / "config/client.json").read_text())
FIRMWARE = HUB_DIR / "devices" / "pico-health" / "main.py"
ESP_FIRMWARE = FIRMWARE.with_name("esp8285.py")
STREAM_FIRMWARE = FIRMWARE.with_name("stream.py")
STREAM_SETTINGS = FIRMWARE.with_name("stream.json")


class Radio(str, Enum):
    NATIVE = "native", "import network; assert hasattr(network, 'WLAN')", ()
    UART = "esp8285", "import machine, io; assert hasattr(machine, 'UART'); assert hasattr(io, 'IOBase')", (ESP_FIRMWARE,)

    def __new__(cls, transport, probe, modules):
        radio = str.__new__(cls, transport)
        radio._value_ = transport
        radio.probe = probe
        radio.modules = modules
        return radio


class ProvisionError(ValueError):
    """A safe, operator-facing provisioning error."""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def secret(path: str | None, prompt: str) -> str:
    if not path:
        return getpass.getpass(prompt)
    with Path(path).open(encoding="utf-8") as source:
        if os.name != "nt" and os.fstat(source.fileno()).st_mode & 0o077:
            raise ProvisionError("secret files must have mode 600 or stricter")
        return source.read().rstrip("\r\n")


def certificate(path: Path) -> bytes:
    raw = path.read_bytes()
    markers = raw.count(b"-----BEGIN CERTIFICATE-----")
    if markers > 1:
        raise ProvisionError("provide exactly one trusted root CA certificate")
    der = ssl.PEM_cert_to_DER_cert(raw.decode("ascii")) if markers else raw
    ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_verify_locations(cadata=ssl.DER_cert_to_PEM_cert(der))
    return der


def hub_origin(value: str) -> urllib.parse.SplitResult:
    target = urllib.parse.urlsplit(value)
    if (target.scheme == "https" and target.hostname and ":" not in target.hostname
            and "@" not in target.netloc and not target.query and not target.fragment
            and target.path in ("", "/")):
        try:
            _ = target.port
        except ValueError:
            pass
        else:
            return target
    raise ProvisionError("hub URL must be an HTTPS origin with a DNS name or IPv4 address")


def request(opener, origin: str, path: str, data: dict, token: str | None = None) -> dict:
    headers = {"Content-Type": "application/json", "User-Agent": "jomaa-home-hub/init-pico"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(origin.rstrip("/") + path, json.dumps(data).encode(), headers)
    try:
        with opener.open(req, timeout=CLIENT["requestSeconds"]) as response:
            result = json.load(response)
    except urllib.error.HTTPError as error:
        # Do not echo remote bodies, which could contain secrets or untrusted text.
        raise ProvisionError("hub API rejected request (HTTP %d)" % error.code) from None
    except urllib.error.URLError:
        raise ProvisionError("cannot reach hub over verified HTTPS") from None
    if not isinstance(result, dict):
        raise ProvisionError("unexpected hub response")
    return result


def private_write(path: Path, data: bytes) -> None:
    # Exclusive creation also prevents following an existing symlink.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as output:
        output.write(data)


def prepare_firmware(output, transport):
    radio = Radio(transport)
    settings = json.loads(STREAM_SETTINGS.read_text())
    hub_settings = json.loads((HUB_DIR / "settings.json").read_text())
    settings["maxDataBytes"] = hub_settings["i2c"]["maxDataBytes"]
    private_write(output / "stream.json", (json.dumps(settings, indent=2) + "\n").encode())
    private_write(output / "stream.py", STREAM_FIRMWARE.read_bytes())
    private_write(output / "main.py", FIRMWARE.read_bytes())
    for module in radio.modules:
        private_write(output / module.name, module.read_bytes())


def install(port: str, output: Path, *, env=None) -> None:
    def remote(*args):
        result = subprocess.run([sys.executable, "-m", "mpremote", "connect", port, "resume", *args],
                                capture_output=True, timeout=CLIENT["usbSeconds"], env=env)
        if result.returncode:
            raise ProvisionError("USB installation failed; prepared files remain in the output directory")
    config = json.loads((output / "device_config.json").read_text())
    radio = Radio(config["wifi_transport"])
    remote("exec", "import ssl; assert hasattr(ssl, 'CERT_REQUIRED'); "
           "assert hasattr(ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT), 'load_verify_locations')")
    remote("exec", radio.probe)
    names = ["device_config.json", "health_ca.der", "stream.json", "stream.py"]
    names.extend(module.name for module in radio.modules)
    for name in names + ["main.py"]:
        remote("fs", "cp", str(output / name), ":" + name)
    # mpremote soft-reset leaves the board in raw REPL and does not run main.py.
    # Its reset shortcut schedules a hardware restart and disconnects without waiting for output.
    remote("reset")


def build_parser() -> argparse.ArgumentParser:
    deployment = json.loads((HUB_DIR / "deploy.json").read_text())
    domain = json.loads((HUB_DIR / "config/domain.json").read_text())
    public_origin = "https://" + next(route["hostname"] for route in deployment["routes"] if "path" not in route)
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--hub-url", default=public_origin)
    parser.add_argument("--id", required=True, help="stable device ID: 3–64 lowercase letters/numbers/_/-")
    parser.add_argument("--name", required=True)
    parser.add_argument("--ssid", required=True)
    parser.add_argument("--wifi-transport", type=Radio, choices=list(Radio), default=Radio.NATIVE, metavar="{native,esp8285}",
                        help="native Pico W radio, or an ESP8285 wired to UART0 GP0/GP1 at 115200 baud")
    parser.add_argument("--wifi-password-file", help="private file containing only the Wi-Fi password")
    parser.add_argument("--hub-password-file", help="private file containing only the hub password")
    parser.add_argument("--credential-file", help="private JSON {id,token} from the management UI; skips enrollment")
    parser.add_argument("--ca-cert", type=Path, required=True, help="one trusted root CA, PEM or DER")
    parser.add_argument("--interval", type=int, default=domain["health"]["intervalSeconds"])
    parser.add_argument("--output", type=Path, required=True, help="new private directory for prepared files")
    parser.add_argument("--rotate", action="store_true", help="issue a replacement token for an existing device")
    parser.add_argument("--install", action="store_true", help="write prepared firmware over USB and restart it")
    parser.add_argument("--port", help="explicit serial port; used only with --install")
    return parser


def check_wifi_text(value: str) -> None:
    if any(char in value for char in "\r\n\0"):
        raise ProvisionError("Wi-Fi settings cannot contain line breaks or NUL")


def verify_options(args):
    origin = hub_origin(args.hub_url)
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,63}", args.id):
        raise ProvisionError("invalid device ID")
    if not 15 <= args.interval <= 3600:
        raise ProvisionError("interval must be from 15 to 3600 seconds")
    if not 1 <= len(args.name.strip()) <= 80 or any(ord(c) < 32 for c in args.name):
        raise ProvisionError("device name must be 1–80 printable characters")
    check_wifi_text(args.ssid)
    if not 1 <= len(args.ssid.encode()) <= 32:
        raise ProvisionError("Wi-Fi SSID must be 1–32 bytes")
    if args.install and not args.port:
        raise ProvisionError("--install requires an explicit --port")
    if args.port and not args.install:
        raise ProvisionError("--port is only used with --install")
    if args.credential_file and args.rotate:
        raise ProvisionError("--credential-file and --rotate cannot be combined")
    if args.install and importlib.util.find_spec("mpremote") is None:
        raise ProvisionError("install mpremote first: python3 -m pip install mpremote")
    if args.output.exists():
        raise ProvisionError("output directory already exists; choose a new private directory")
    return origin


def saved_credential(args):
    source = Path(args.credential_file)
    if os.name != "nt" and source.stat().st_mode & 0o077:
        raise ProvisionError("credential file must have mode 600 or stricter")
    issued = json.loads(source.read_text())
    if not isinstance(issued, dict) or issued.get("id") != args.id:
        raise ProvisionError("credential file does not match device ID")
    return issued["token"], args.interval


def issue_credential(args, ca):
    # Enrollment trusts the same CA as the board.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.load_verify_locations(cadata=ssl.DER_cert_to_PEM_cert(ca))
    opener = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=ctx))
    login = request(opener, args.hub_url, "/api/login", {
        "password": secret(args.hub_password_file, "Hub password: ")})
    if args.rotate:
        issued = request(opener, args.hub_url, f"/api/devices/{args.id}/credential", {}, login["token"])
    else:
        enrollment = {"id": args.id, "name": args.name, "intervalSeconds": args.interval}
        issued = request(opener, args.hub_url, "/api/devices/enroll", enrollment, login["token"])
    return issued["token"], issued["device"]["intervalSeconds"]


def board_settings(args, origin, ca):
    password = secret(args.wifi_password_file, "Wi-Fi password: ")
    check_wifi_text(password)
    if len(password.encode()) > 64:
        raise ProvisionError("Wi-Fi password must be at most 64 bytes")
    token, interval = saved_credential(args) if args.credential_file else issue_credential(args, ca)
    if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{64}", token):
        raise ProvisionError("invalid device credential")
    return {
        "id": args.id, "token": token,
        "hub_host": origin.hostname, "hub_port": origin.port or 443,
        "wifi_ssid": args.ssid, "wifi_password": password,
        "wifi_transport": args.wifi_transport.value,
        "interval_seconds": interval, "ca_file": "health_ca.der",
    }


def prepare(args):
    origin = verify_options(args)
    ca = certificate(args.ca_cert)
    config = board_settings(args, origin, ca)
    args.output.mkdir(parents=True, mode=0o700)
    private_write(args.output / "device_config.json", (json.dumps(config, indent=2) + "\n").encode())
    private_write(args.output / config["ca_file"], ca)
    prepare_firmware(args.output, args.wifi_transport)


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        prepare(args)
        print("Prepared health firmware for %s in %s" % (args.id, args.output))
        if args.install:
            install(args.port, args.output)
            print("Installed on the selected port and restarted. Check /devices for the first health report.")
        else:
            print("Preparation only: no USB device was opened or changed.")
        return 0
    except ProvisionError as error:
        print("Provisioning failed: " + str(error), file=sys.stderr)
        return 1
    except (ValueError, OSError, KeyError, TypeError, subprocess.TimeoutExpired):
        # A subprocess or network exception may include secret values; report only a safe summary.
        print("Provisioning failed. Check arguments, private file permissions, HTTPS trust, and hub enrollment state.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
