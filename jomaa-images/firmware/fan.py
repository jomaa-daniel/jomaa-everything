"""Hardware PWM fan output and tachometer pulse acquisition."""
import machine
import time

MAX_PERCENT = 100
MAX_DUTY = 65535
REPORT_ACTION = "fan/report"
MAX_IRQ_COUNT = (1 << 30) - 1  # Largest immediate integer on 32-bit MicroPython.


class Tachometer:
    def __init__(self, gpio, pulses_per_revolution):
        self.gpio = gpio
        self.pulses_per_revolution = pulses_per_revolution
        self.pin = machine.Pin(gpio, machine.Pin.IN, machine.Pin.PULL_UP)
        self.count = 0
        self.start = time.ticks_ms()
        self.pin.irq(trigger=machine.Pin.IRQ_FALLING, handler=self._edge, hard=True)

    def _edge(self, pin):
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


class Fan:
    def __init__(self, boot_id, install_id, settings):
        self.settings = dict(settings)
        self.boot_id = boot_id
        self.install_id = install_id
        self.revision = None
        self.sequence = 0
        self.pending = None
        self.due = time.ticks_ms()
        duty = self._duty(self.settings["startupPercent"])
        self.pwm = machine.PWM(machine.Pin(self.settings["gpio"]),
                               freq=self.settings["frequencyHz"], duty_u16=duty)
        self.percent = self.settings["startupPercent"]
        gpio = self.settings["tachGpio"]
        self.tach = Tachometer(gpio, self.settings["pulsesPerRevolution"]) if gpio is not None else None
        self.measurement = None

    def _duty(self, percent):
        duty = (percent * MAX_DUTY + MAX_PERCENT // 2) // MAX_PERCENT
        return MAX_DUTY - duty if self.settings["inverted"] else duty

    def hardware(self):
        return {"gpio": self.settings["gpio"], "frequencyHz": self.pwm.freq(),
                "dutyU16": self.pwm.duty_u16(), "tachGpio": self.tach.gpio if self.tach is not None else None}

    def state(self):
        duty = self.pwm.duty_u16()
        logical = MAX_DUTY - duty if self.settings["inverted"] else duty
        report = {"bootId": self.boot_id, "installId": self.install_id,
                  "sequence": self.sequence, "appliedRevision": self.revision,
                  "percentCurrent": (logical * MAX_PERCENT + MAX_DUTY // 2) // MAX_DUTY,
                  "gpio": self.settings["gpio"], "frequencyHz": self.pwm.freq(),
                  "inverted": self.settings["inverted"]}
        if self.measurement is not None:
            report["tach"] = self.measurement
        return report

    def command(self, command):
        revision, percent = command["revision"], command["percentSetting"]
        if (type(revision) is not int or revision < 0 or
                (self.revision is not None and revision < self.revision) or
                type(percent) is not int or not 0 <= percent <= MAX_PERCENT or
                (revision == self.revision and percent != self.percent)):
            raise ValueError("Invalid fan command")
        self.pwm.duty_u16(self._duty(percent))
        self.percent = percent
        self.revision = revision

    def close(self):
        if self.tach is not None: self.tach.pin.irq(handler=None)
        self.pwm.deinit()
