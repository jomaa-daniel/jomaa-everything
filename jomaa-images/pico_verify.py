"""Only the expected installation on the selected board can confirm startup."""
import json
import re
import time

from pico_catalog import ImageError

MARKER = b"JOMAA_IMAGE:"


def reports(config, port):
    import serial
    deadline = time.monotonic() + config["verificationSeconds"]
    interval = config["pollMilliseconds"] / 1000
    while time.monotonic() < deadline:
        try:
            with serial.Serial(port, config["telemetry"]["baud"], timeout=interval) as connection:
                buffer = b""
                while time.monotonic() < deadline:
                    buffer += connection.read(connection.in_waiting or 1)
                    if len(buffer) > config["maxOutputBytes"]:
                        raise ImageError("USB output exceeded its configured limit")
                    while b"\n" in buffer:
                        line, buffer = buffer.split(b"\n", 1)
                        line = line.strip()
                        if line.startswith(MARKER):
                            try:
                                status = json.loads(line[len(MARKER):])
                            except ValueError:
                                continue
                            if isinstance(status, dict):
                                yield status
        except OSError:
            time.sleep(interval)


class Startup:
    def __init__(self, uid, image):
        self.uid = uid
        self.install_id = image["installId"]
        self.features = image["features"]

    def verify(self, statuses, emit):
        for feature in self.features:
            emit({"type": "check", "check": {"feature": feature, "status": "running",
                  "message": "Waiting for the installed software to start", "evidence": None}})
        for status in statuses:
            if status.get("installId") != self.install_id:
                continue
            if status.get("uniqueId") != self.uid or status.get("features") != self.features:
                raise ImageError("The running image identity or selected software did not match")
            boot_id = status.get("bootId")
            if not isinstance(boot_id, str) or not re.fullmatch(r"[a-f0-9]{32}", boot_id):
                raise ImageError("The installed image reported an invalid boot ID")
            for feature in self.features:
                emit({"type": "check", "check": {"feature": feature, "status": "passed",
                      "message": "Confirmed in the running image", "evidence": {"bootId": boot_id}}})
            return
        raise ImageError("The installed software did not confirm startup over USB before the deadline")
