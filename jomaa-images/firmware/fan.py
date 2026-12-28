"""Hardware PWM fan output and tachometer pulse acquisition."""
import json
import machine
import time

SETTINGS_FILE = "fan_settings.json"
MAX_PERCENT = 100
MAX_DUTY = 65535
REPORT_ACTION = "fan/report"
MAX_IRQ_COUNT = (1 << 30) - 1  # Largest immediate integer on 32-bit MicroPython.


def duty_percent(duty):
    return (duty * MAX_PERCENT + MAX_DUTY // 2) // MAX_DUTY


class Tachometer:
    def __init__(self, gpio, pulses_per_revolution):
        self.gpio = gpio
        self.pulses_per_revolution = pulses_per_revolution
        self.pin = machine.Pin(gpio, machine.Pin.IN, machine.Pin.PULL_UP)
        self.count = 0
        self.edges = 0
        self.start = time.ticks_ms()
        self.pin.irq(trigger=machine.Pin.IRQ_FALLING, handler=self._edge, hard=True)

    def _edge(self, pin):
        self.edges = 0 if self.edges == MAX_IRQ_COUNT else self.edges + 1
        if self.count < MAX_IRQ_COUNT:
            self.count += 1

    def sample(self):
        interrupts = machine.disable_irq()
        try:
            now = time.ticks_ms()
            count = self.count
            self.count = 0
        finally:
            machine.enable_irq(interrupts)
        elapsed = time.ticks_diff(now, self.start)
        self.start = now
        if elapsed <= 0 or count == MAX_IRQ_COUNT:
            return None
        return {"gpio": self.gpio, "pulsesPerRevolution": self.pulses_per_revolution,
                "pulses": count, "elapsedMilliseconds": elapsed}


class DutySetting:
    """Keep the last accepted command independent of a local pause."""
    def __init__(self, settings):
        self.percent = settings["startupPercent"]
        self.inverted = settings["inverted"]
        self.revision = None
        self.paused = False

    def duty(self):
        percent = 0 if self.paused else self.percent
        duty = (percent * MAX_DUTY + MAX_PERCENT // 2) // MAX_PERCENT
        return MAX_DUTY - duty if self.inverted else duty

    def update(self, command, pwm):
        revision, percent = command["revision"], command["percentSetting"]
        if (type(revision) is not int or revision < 0 or
                (self.revision is not None and revision < self.revision) or
                type(percent) is not int or not 0 <= percent <= MAX_PERCENT or
                (revision == self.revision and percent != self.percent)):
            raise ValueError("Invalid fan command")
        interrupts = machine.disable_irq()
        try:
            self.percent = percent
            pwm.duty_u16(self.duty())
            self.revision = revision
        finally:
            machine.enable_irq(interrupts)


class Fan:
    def __init__(self, boot_id, install_id, wiring=None):
        with open(SETTINGS_FILE) as source:
            self.settings = json.load(source)
        if wiring is not None:
            self.settings["gpio"] = wiring["pwm"]
            self.settings["tachGpio"] = wiring["tach"]
        self.boot_id = boot_id
        self.install_id = install_id
        self.setting = DutySetting(self.settings)
        self.sequence = 0
        self.pending = None
        self.due = time.ticks_ms()
        self.pwm = machine.PWM(machine.Pin(self.settings["gpio"]),
                               freq=self.settings["frequencyHz"], duty_u16=self.setting.duty())
        gpio = self.settings["tachGpio"]
        self.tach = Tachometer(gpio, self.settings["pulsesPerRevolution"]) if gpio is not None else None
        self.measurement = None

    @property
    def revision(self):
        return self.setting.revision

    def state(self):
        interrupts = machine.disable_irq()
        try:
            duty = self.pwm.duty_u16()
            paused = self.setting.paused
        finally:
            machine.enable_irq(interrupts)
        logical = MAX_DUTY - duty if self.settings["inverted"] else duty
        report = {"bootId": self.boot_id, "installId": self.install_id,
                  "sequence": self.sequence, "appliedRevision": self.revision,
                  "percentCurrent": duty_percent(logical),
                  "gpio": self.settings["gpio"], "frequencyHz": self.pwm.freq(),
                  "inverted": self.settings["inverted"]}
        if paused:
            report["pausedByButton"] = True
        if self.measurement is not None:
            report["tach"] = self.measurement
        return report

    def toggle_pause(self):
        self.setting.paused = not self.setting.paused
        self.pwm.duty_u16(self.setting.duty())

    def exchange(self, client):
        if time.ticks_diff(time.ticks_ms(), self.due) < 0:
            return
        if self.pending is None:
            if self.tach is not None:
                self.measurement = self.tach.sample()
            self.pending = self.state()
        response = client.post(self.pending, REPORT_ACTION)
        self.setting.update(response["command"], self.pwm)
        self.pending = None
        self.sequence += 1
        self.due = time.ticks_add(time.ticks_ms(), self.settings["pollMilliseconds"])
