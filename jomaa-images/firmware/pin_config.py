"""Exchange wiring and bounded live samples on the authenticated hub connection."""
import json
import machine
import os
import time

WIRING_FILE = "wiring.json"
REPORT_ACTION = "configuration/report"


class Capture:
    """A lease owns its timer, bounded sample queue and one unacknowledged batch."""
    def __init__(self):
        self.timer = self.session = self.pending = None
        self.samples = []

    @property
    def capturing(self):
        return self.timer is not None

    def stop(self):
        if self.timer is not None:
            self.timer.deinit()
        self.timer = self.pending = None
        self.samples = []

    def renew(self, session, status):
        if session != self.session:
            self.stop()
            self.session = session
            self.sequence = 0
            self.elapsed = 0
            self.last = time.ticks_ms()
        if session is None:
            return
        self.settings = status.settings["debug"]
        now = time.ticks_ms()
        self.deadline = time.ticks_add(now, self.settings["leaseMilliseconds"])
        if self.capturing:
            return
        self.status = status
        self.timer = machine.Timer(-1)
        self.timer.init(period=self.settings["sampleMilliseconds"], mode=machine.Timer.PERIODIC,
                        callback=self.sample, hard=False)

    def sample(self, timer):
        if timer is not self.timer:
            return
        now = time.ticks_ms()
        if time.ticks_diff(now, self.deadline) >= 0:
            self.stop()
            return
        self.elapsed += time.ticks_diff(now, self.last)
        self.last = now
        status = self.status
        raw = celsius = error = duty = frequency = edges = level = None
        if status.sensor is not None:
            try:
                celsius = status.sensor.read()
                raw = status.sensor.raw
            except OSError:
                error = "No response"
            except ValueError:
                error = "Unexpected device"
            status.sensor_celsius, status.sensor_error = celsius, error
        if status.fan is not None:
            fan = status.fan
            duty = fan.pwm.duty_u16()
            frequency = fan.pwm.freq()
            if fan.tach is not None:
                edges = fan.tach.edges
                level = fan.tach.pin.value()
        if len(self.samples) >= self.settings["bufferSamples"]:
            self.samples.pop(0)
        sample = (self.sequence, self.elapsed, raw, celsius, error, duty, frequency, edges, level)
        if status.encoder is not None:
            sample += (status.encoder.state(),)
        self.samples.append(sample)
        self.sequence += 1

    def attach(self, report, boot_id):
        if self.pending is None and self.samples:
            batch, self.samples = self.samples, []
            self.pending = {"session": self.session, "bootId": boot_id, "samples": batch}
        if self.pending is not None:
            report["debug"] = self.pending


def check_outputs(wiring, settings):
    # The host supplies the installed module list and permitted outputs.
    if "installedModules" not in settings:
        return
    for group, connections in wiring.items():
        if connections.get("enabled", True) and group not in settings["installedModules"]:
            raise ValueError("Module is not installed")
        if "target" in connections:
            if "sw" not in connections and "gpio" not in connections:
                raise ValueError("Connect a switch before choosing its target")
            target = connections["target"]
            if target not in settings["buttonTargets"] or not wiring[target]["enabled"]:
                raise ValueError("Button requires an installed output")


def color_only(previous, wiring):
    comparable = wiring.copy()
    comparable["strip"] = wiring["strip"].copy()
    comparable["strip"]["color"] = previous["strip"]["color"]
    return previous == comparable


def persist(update):
    with open(WIRING_FILE + ".new", "w") as output:
        json.dump(update, output)
        output.flush()
    os.rename(WIRING_FILE + ".new", WIRING_FILE)
    os.sync()


class PinConfiguration:
    def __init__(self):
        with open(WIRING_FILE) as source:
            self.saved = json.load(source)
        self.capture = Capture()
        self.due = time.ticks_ms()

    @property
    def capturing(self):
        return self.capture.capturing

    @property
    def samples(self):
        return self.capture.samples

    def _report(self, status):
        with open("device_config.json") as source:
            device = json.load(source)
        report = {"features": status.image["features"], "installId": status.image["installId"],
                  "uniqueId": status.unique_id, "transport": device["wifi_transport"],
                  "appliedRevision": self.saved["revision"], "wiring": self.saved["wiring"],
                  "celsius": status.sensor_celsius, "sensorError": status.sensor_error}
        if self.capturing:
            self.capture.attach(report, status.boot_id)
        return report

    def _apply(self, client, status, update, now):
        wiring = update["wiring"]
        check_outputs(wiring, status.settings)
        self.capture.stop()
        live = status.strip is not None and color_only(self.saved["wiring"], wiring)
        persist(update)
        if live:
            status.strip.set_color(wiring["strip"]["color"])
            self.saved = update
            self.capture.session = None
            self.due = now
            return
        client.close()
        machine.reset()

    def exchange(self, client, status):
        now = time.ticks_ms()
        if time.ticks_diff(now, self.due) < 0:
            return
        response = client.post(self._report(status), REPORT_ACTION)
        self.capture.pending = None
        revision = response["revision"]
        if type(revision) is not int or revision < self.saved["revision"]:
            raise ValueError("Invalid wiring revision")
        if revision != self.saved["revision"]:
            self._apply(client, status, {"revision": revision, "wiring": response["wiring"]}, now)
            return
        self.capture.renew(response["debug"], status)
        interval = self.capture.settings["reportMilliseconds"] if self.capturing else status.settings["sampleMilliseconds"]
        self.due = time.ticks_add(now, interval)
