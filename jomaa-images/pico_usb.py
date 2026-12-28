"""Find physical USB devices and keep one exclusive session for each operator request."""
import contextlib
from enum import Enum
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid
import re

from pico_bundle import IMAGE_FILE, installed_state, board, stream_settings
from pico_catalog import ImageError


class Connection(Enum):
    RUNTIME = "runtime"
    BOOTSEL = "bootsel"

    def target_id(self, identity):
        return self.value + "-" + hashlib.sha256(identity.encode()).hexdigest()

    def matches(self, target):
        return target["mode"] == self.value


def usb_parent(path):
    resolved = path.resolve()
    for parent in (resolved, *resolved.parents):
        if (parent / "idVendor").is_file() and (parent / "idProduct").is_file():
            return parent
    return None


def discover(config, private=False):
    if not sys.platform.startswith("linux"):
        raise ImageError("USB imaging discovery runs on the Linux hub server")
    settings = config["discovery"]
    targets = {}
    mounts = {}
    result = subprocess.run(settings["blockCommand"], capture_output=True, check=True,
                            timeout=config["commandTimeoutSeconds"])
    def volumes(items):
        for item in items:
            if item.get("label") == settings["bootselLabel"]:
                mounts[item["path"]] = next((x for x in item.get("mountpoints", []) if x), None)
            volumes(item.get("children", []))
    volumes(json.loads(result.stdout)["blockdevices"])
    for mode, directory, product in ((Connection.RUNTIME, "ttyDirectory", "runtimeProductId"),
                                      (Connection.BOOTSEL, "blockDirectory", "bootselProductId")):
        for entry in Path(settings[directory]).iterdir():
            parent = usb_parent(entry / "device")
            if parent is None or (parent / "idVendor").read_text().strip().lower() != settings["vendorId"] \
                    or (parent / "idProduct").read_text().strip().lower() != settings[product]:
                continue
            serial_file = parent / "serial"
            serial = serial_file.read_text().strip().lower() if serial_file.is_file() else None
            if mode is Connection.RUNTIME and (serial is None or not re.fullmatch(r"[a-f0-9]{16}", serial)):
                continue
            device = Path(settings["deviceDirectory"]) / entry.name
            if not device.exists() or (mode is Connection.BOOTSEL and str(device) not in mounts):
                continue
            port = device
            serial_dir = Path(settings["serialDirectory"])
            if mode is Connection.RUNTIME and serial_dir.exists():
                for candidate in serial_dir.iterdir():
                    if candidate.resolve() == device.resolve():
                        port = candidate
                        break
            identity = serial or parent.name
            target_id = mode.target_id(identity)
            mount = mounts.get(str(device))
            available = os.access(port, os.R_OK | os.W_OK) if mode is Connection.RUNTIME else \
                (not mount or os.access(mount, os.W_OK | os.X_OK))
            target = {"id": target_id, "name": "Pico " + identity, "mode": mode.value,
                      "uniqueId": serial if mode is Connection.RUNTIME else None,
                      "description": "MicroPython over USB" if mode is Connection.RUNTIME else
                      "BOOTSEL · runtime identity is checked after firmware returns",
                      "available": available, "unavailableReason": None if available else
                      "Grant the hub user serial access or a writable BOOTSEL mount, then refresh."}
            if private:
                target.update({"port": str(port), "device": str(device), "mount": mount, "usbLocation": parent.name})
            targets[target_id] = target
    return [targets[key] for key in sorted(targets)]


@contextlib.contextmanager
def usb_lock(root, config):
    lock_path = root / config["lockFile"]
    lock_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with os.fdopen(os.open(lock_path, os.O_WRONLY | os.O_CREAT, 0o600), "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ImageError("Another USB imaging operation is active on this host") from None
        yield


def restart_selected(host, uid):
    connected = host.wifi.ports().get(uid)
    if connected:
        host.usb(host.wifi.stable_port(uid, connected), "resume", "reset")


def select(targets, target_id):
    for target in targets:
        if target["id"] == target_id:
            return target
    raise ImageError("The selected Pico is no longer connected")


def accessible(target):
    return Connection.RUNTIME.matches(target) and target["available"]


@contextlib.contextmanager
def runtime(root, config, host, target):
    if not accessible(target):
        raise ImageError("Select an accessible USB runtime Pico")
    directory = root / config["runDirectory"]
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(dir=directory) as temporary:
        host.bootstrap(Path(temporary))
        try:
            yield RuntimeBoard(host, target, config)
        finally:
            restart_selected(host, target["uniqueId"])


class RuntimeBoard:
    """Read a running image or update its wiring. Never install firmware or erase files."""
    def __init__(self, host, target, config):
        self.host = host
        self.uid = target["uniqueId"]
        self.port = target["port"]
        self.config = config
        self.installed = self._inspect(self.port)
        self.state = installed_state(self.installed, config)

    def _inspect(self, port):
        result = self.host.inspect(port, self.uid)
        if result["uniqueId"] != self.uid:
            raise ImageError("Selected USB identity changed; refresh the USB inventory")
        return result

    def configure(self, value):
        if "wiring" not in self.state:
            raise ImageError("Image this Pico with the current firmware before configuring connections")
        try:
            rules = board(self.state, self.config, stream_settings(self.config))
            desired = rules.configure(value)
        except ValueError as error:
            raise ImageError(str(error)) from None
        connected = self.host.wifi.ports().get(self.uid)
        if not connected:
            raise ImageError("The selected Pico is no longer connected")
        port = self.host.wifi.stable_port(self.uid, connected)
        features = self.installed["features"]
        saved = {"revision": 0, "wiring": desired}
        install_id = uuid.uuid4().hex
        self.host.usb(port, "resume", "exec", f"""import json,os
image=json.load(open({IMAGE_FILE!r}))
if image['features'] != {features!r}: raise ValueError('Installed features changed')
image['installId']={install_id!r}
wiring=json.loads({json.dumps(saved)!r})
with open('wiring.json.new','w') as output: json.dump(wiring,output); output.flush()
with open('image.json.new','w') as output: json.dump(image,output); output.flush()
os.rename('wiring.json.new','wiring.json')
os.rename('image.json.new','image.json')
os.sync()
""")
        checked = self._inspect(port)
        if checked["features"] != features or checked["wiring"] != saved:
            raise ImageError("The Pico did not confirm its saved wiring")
        return installed_state(checked, self.config)
