"""Persist wiring commands received on the Pico's authenticated hub connection."""
import json
import machine
import os
import time
import image_boot

WIRING_FILE = "wiring.json"
REPORT_ACTION = "configuration/report"


class PinConfiguration:
    def __init__(self):
        with open(image_boot.file(WIRING_FILE)) as source:
            self.saved = json.load(source)
        self.due = time.ticks_ms()

    def exchange(self, client, status):
        now = time.ticks_ms()
        if time.ticks_diff(now, self.due) < 0:
            return
        with open("device_config.json") as source:
            device = json.load(source)
        response = client.post({"features": status.image["features"], "installId": status.image["installId"], "uniqueId": status.unique_id, "transport": device["wifi_transport"],
                                "appliedRevision": self.saved["revision"], "wiring": self.saved["wiring"],
                                "celsius": status.sensor_celsius, "sensorError": status.sensor_error, "hardware": status.hardware()}, REPORT_ACTION)
        if type(response["revision"]) is not int or response["revision"] < self.saved["revision"]:
            raise ValueError("Invalid wiring revision")
        if response["revision"] != self.saved["revision"]:
            with open(image_boot.file(WIRING_FILE + ".new"), "w") as output:
                json.dump(response, output)
                output.flush()
            os.rename(image_boot.file(WIRING_FILE + ".new"), image_boot.file(WIRING_FILE))
            os.sync()
            client.close()
            machine.reset()
        self.due = time.ticks_add(now, status.settings["sampleMilliseconds"])
