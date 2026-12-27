"""Handle only an explicit flash request after acquiring the host USB lock."""
from enum import Enum
import uuid

import pinout
from pico_bundle import image_wiring, installed_state, installed_wifi, prepare, stream_settings, validate_request
from pico_catalog import Feature, ImageError
from pico_usb import Connection, restart_selected, select


class Stage(Enum):
    DOWNLOAD = ("firmware", "Downloading and validating MicroPython firmware")
    FLASH = ("flashing", "Writing verified firmware to the selected Pico")
    RUNTIME = ("returned", "Selected Pico returned with its runtime identity")
    INSTALL = ("installing", "Erasing the selected filesystem and installing startup functions")
    VERIFY = ("testing", "Restarting the Pico and confirming the installed software over USB")

    def announce(self, emit, target=None):
        name, message = self.value
        emit({"type": "stage", "stage": name, "message": message, "runtimeTargetId": target})


def boot_volumes(targets):
    return [device for device in targets if Connection.BOOTSEL.matches(device)]


def execute_selected(targets, target_id, request, directory, host, emit):
    target = select(targets, target_id)
    if not target["available"]:
        raise ImageError(target["unavailableReason"])
    if len(boot_volumes(targets)) > 1:
        raise ImageError("Disconnect other BOOTSEL boards before imaging")
    run = directory / uuid.uuid4().hex
    run.mkdir(parents=True, mode=0o700)
    try:
        host.reimage(target, request, run, emit)
    except Exception:
        if host.console_uid:
            try:
                restart_selected(host, host.console_uid)
            except Exception:
                # Preserve the original failure if the device has disconnected.
                pass
        raise


class Flash:
    def __init__(self, host, discover, emit):
        self.host = host
        self.config = host.config
        self.discover = discover
        self.emit = emit
        self.wifi = host.wifi
        self.timeout = self.config["returnTimeoutSeconds"]

    def _inventory(self):
        return self.discover(self.config, private=True)

    def _inspect(self, port, uid):
        self.host.console_uid = uid
        inspected = self.host.inspect(port, uid)
        if inspected["uniqueId"] != uid:
            self.host.console_uid = None
            raise ImageError("Selected USB identity changed; its filesystem was preserved")
        return inspected

    def _preserve(self, target, request):
        uid = target["uniqueId"]
        use_saved = request["wifi"] is not None and request["wifi"]["password"] is None
        if uid is None:
            if use_saved:
                raise ImageError("Saved Wi-Fi settings require a Pico running MicroPython")
            return request, {}
        inspected = self._inspect(target["port"], uid)
        if use_saved:
            saved = installed_wifi(inspected)
            if saved is None or any(saved[key] != request["wifi"][key] for key in ("ssid", "transport")):
                raise ImageError("Saved Wi-Fi settings changed or are unavailable; reopen the Pico panel")
            request = validate_request({**request, "wifi": saved}, self.config)
        if "wiring" not in request and inspected.get("wiring") is not None:
            previous = installed_state(inspected, self.config).get("wiring")
            if previous is not None:
                connections = image_wiring(request, self.config, stream_settings(self.config), previous)
                request = {**request, "wiring": connections}
        return request, inspected["config"]

    def _volume(self, target):
        connected = self._inventory()
        volumes = boot_volumes(connected)
        if Connection.RUNTIME.matches(target):
            current = next((x for x in connected if x["id"] == target["id"]), None)
            if current is None:
                raise ImageError("The selected Pico disconnected before BOOTSEL; no firmware was written")
            if volumes:
                raise ImageError("Disconnect other BOOTSEL boards before flashing this runtime Pico")
            self.wifi.enter_bootsel(current["port"], timeout=self.timeout)
            self.host.console_uid = None
            volumes = boot_volumes(self._inventory())
        if len(volumes) != 1 or (Connection.BOOTSEL.matches(target) and volumes[0]["id"] != target["id"]):
            raise ImageError("Connect exactly the selected BOOTSEL board; multiple targets cannot be flashed safely")
        volume = volumes[0]
        if "usbLocation" in target and volume.get("usbLocation") != target["usbLocation"]:
            raise ImageError("The selected Pico changed USB connections; no firmware was written")
        return self.host.mount(volume["device"], volume["mount"])

    def _firmware(self, target, existing):
        Stage.DOWNLOAD.announce(self.emit)
        payload = self.wifi.verified_download()
        volume = self._volume(target)
        Stage.FLASH.announce(self.emit)
        self.wifi.flash(volume, payload)
        uid, port = self.wifi.returning_port(existing, timeout=self.timeout)
        if target["uniqueId"] is not None and uid != target["uniqueId"]:
            raise ImageError("Returning USB identity did not match; its console and filesystem were preserved")
        if Connection.BOOTSEL.matches(target):
            returned = next((x for x in self._inventory() if x["uniqueId"] == uid), None)
            if returned is None or returned["usbLocation"] != target["usbLocation"]:
                raise ImageError("The runtime Pico returned on a different USB connection; its filesystem was preserved")
        actual = self._inspect(port, uid)
        Stage.RUNTIME.announce(self.emit, Connection.RUNTIME.target_id(uid))
        return uid, port, actual

    def _install(self, output, port):
        Stage.INSTALL.announce(self.emit)
        self.host.usb(port, "resume", "exec", self.wifi.ERASE_FILESYSTEM)
        for file in sorted(output.iterdir(), key=lambda file: file.name == "main.py"):
            if file.name == pinout.PINOUT_FILE:
                continue
            self.host.usb(port, "resume", "fs", "cp", str(file), ":" + file.name)

    def run(self, target, request, directory):
        self.host.bootstrap(directory)
        existing = self.wifi.ports()
        request, previous = self._preserve(target, request)
        uid = target["uniqueId"]
        existing.pop(uid, None)
        reporting = Feature.HEALTH.value in request["features"]
        if reporting:
            self.host.authenticate()
            if uid:
                self.host.credential(uid, previous)
        uid, port, actual = self._firmware(target, existing)
        installed = previous if Connection.RUNTIME.matches(target) else actual["config"]
        credentials = self.host.credential(uid, installed) if reporting else None
        output = directory / "prepared"
        image = prepare(output, request, self.config, credentials, self.host.root)
        self._install(output, port)
        Stage.VERIFY.announce(self.emit)
        self.host.usb(port, "resume", "reset")
        self.host.console_uid = None
        self.host.verify(port, uid, image, self.emit)
