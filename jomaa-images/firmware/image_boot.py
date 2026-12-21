"""Select an application slot and roll back a boot that was not confirmed."""
import gc
import hashlib
import json
import machine
import os
import sys

STATE_FILE = "/image_boot.json"
SETTINGS_FILE = "/ota_boot_settings.json"
FILENAME_CHARACTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_."
FORBIDDEN = {"main.py", "image_boot.py", "image_boot.json", "ota_boot_settings.json", "device_config.json", "wifi_config.json", "health_ca.der"}
_timer = None
UNCONFIRMED_MESSAGE = "The new image did not confirm its boot"


def valid_id(value):
    return isinstance(value, str) and len(value) == 32 and all(char in "0123456789abcdef" for char in value)


def valid_name(value):
    return isinstance(value, str) and value not in FORBIDDEN and value.endswith((".py", ".json")) and all(char in FILENAME_CHARACTERS for char in value) and not value.startswith(".")


def valid_slot(value):
    return value == "." or isinstance(value, str) and value.startswith("ota_") and valid_id(value[4:])


def state():
    with open(STATE_FILE) as source:
        value = json.load(source)
    if not valid_slot(value["active"]) or (value["previous"] is not None and not valid_slot(value["previous"])):
        raise ValueError("Invalid application slot")
    return value


_active = state()["active"]
_pending = False


def root_file(name):
    return "/" + name.lstrip("/")


def file(name):
    return root_file(name if _active == "." else _active + "/" + name)


def save(value):
    global _pending
    with open(STATE_FILE + ".new", "w") as output:
        json.dump(value, output)
        output.flush()
    os.rename(STATE_FILE + ".new", STATE_FILE)
    os.sync()
    _pending = value["pending"]


def record_startup(stage=None, error=None):
    if not _pending:
        return
    value = state()
    if not value["pending"]:
        return
    previous = value["diagnostic"]
    diagnostic = dict(previous) if previous is not None else {"stage": "Starting application", "error": None}
    if stage is not None:
        diagnostic["stage"] = stage
    if error is not None:
        diagnostic["error"] = "%s: %s: %s" % (diagnostic["stage"], type(error).__name__, error)
    if diagnostic != previous:
        value["diagnostic"] = diagnostic
        save(value)


def begin(image_id):
    value = state()
    if value["pending"] or value["transfer"] is not None:
        raise ValueError("Another image update is active")
    value["transfer"] = image_id
    value["failure"] = None
    value["diagnostic"] = None
    save(value)


def finish_transfer(image_id):
    value = state()
    if value["transfer"] != image_id: raise ValueError("Transfer identity does not match")
    value["transfer"] = None
    save(value)


def fail(image_id, message):
    value = state()
    value["transfer"] = None
    value["failure"] = {"imageId": image_id, "message": message}
    save(value)


def clear_failure():
    value = state()
    value["failure"] = None
    value["diagnostic"] = None
    save(value)


def activate(image_id):
    value = state()
    if value["transfer"] != image_id or not valid_id(image_id):
        raise ValueError("Image activation does not match the transfer")
    value.update(previous=value["active"], active="ota_" + image_id, imageId=image_id,
                 pending=True, attempted=False, transfer=None, failure=None, diagnostic=None)
    save(value)
    machine.reset()


def confirm(image_id):
    global _timer
    value = state()
    if value["pending"] and value["imageId"] == image_id:
        value["pending"] = False
        value["attempted"] = False
        value["failure"] = None
        value["diagnostic"] = None
        save(value)
        if _timer is not None:
            _timer.deinit()
            _timer = None


def verify_slot(slot):
    with open(slot + "/ota_manifest.json") as source:
        manifest = json.load(source)
    with open(SETTINGS_FILE) as source:
        chunk_size = json.load(source)["chunkBytes"]
    for item in manifest["files"]:
        if not valid_name(item["name"]):
            raise ValueError("Invalid managed filename")
        digest = hashlib.sha256()
        size = 0
        with open(slot + "/" + item["name"], "rb") as source:
            while True:
                chunk = source.read(chunk_size)
                if not chunk:
                    break
                digest.update(chunk)
                size += len(chunk)
        import binascii
        if size != item["size"] or binascii.hexlify(digest.digest()).decode() != item["sha256"]:
            raise ValueError("Application file checksum mismatch")


def start():
    global _active, _timer, _pending
    value = state()
    if value["pending"] and value["attempted"]:
        diagnostic = value["diagnostic"]
        message = UNCONFIRMED_MESSAGE
        if diagnostic is not None:
            message += "; last stage: " + diagnostic["stage"]
            if diagnostic["error"] is not None:
                message += "; last error: " + diagnostic["error"]
        value.update(active=value["previous"], previous=None, pending=False, attempted=False,
                     failure={"imageId": value["imageId"], "message": message}, diagnostic=None)
        save(value)
    elif value["transfer"] is not None:
        fail(value["transfer"], "The image download was interrupted")
        value = state()
    _active = value["active"]
    _pending = value["pending"]
    if _pending:
        record_startup("Verifying application files")
        try:
            verify_slot(_active)
        except Exception as error:
            record_startup(error=error)
            value = state()
            value["attempted"] = True
            save(value)
            machine.reset()
            return
        value = state()
        value["attempted"] = True
        save(value)
        with open(SETTINGS_FILE) as source:
            timeout = json.load(source)["bootConfirmationMilliseconds"]
        _timer = machine.Timer(-1)
        _timer.init(mode=machine.Timer.ONE_SHOT, period=timeout, callback=lambda timer: machine.reset())
    if _active != ".":
        sys.path.insert(0, _active)


def run():
    try:
        start()
        gc.collect()
        record_startup("Loading application")
        import app
        app.run()
    except Exception as error:
        value = state()
        if value["pending"] and value["previous"] is not None:
            record_startup(error=error)
            machine.reset()
        raise
