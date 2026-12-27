"""Simulate pins, interrupts, sensor registers and PWM using the deployed drivers."""
from types import SimpleNamespace

class Pin:
    IN, PULL_UP, OUT = range(3)
    IRQ_FALLING, IRQ_RISING = 1, 2
    by_gpio = {}

    def __init__(self, gpio, *args):
        self.gpio = gpio
        self.level = 1
        self.trigger = 0
        self.by_gpio[gpio] = self

    def irq(self, *, trigger, handler, hard):
        self.trigger = trigger
        self.edge = handler

    def value(self, level=None):
        if level is not None:
            self.drive(level)
        return self.level

    def drive(self, level):
        if level == self.level:
            return
        self.level = level
        if self.trigger & (self.IRQ_RISING if level else self.IRQ_FALLING):
            self.edge(self)


def rotate(connection, steps):
    clock = Pin.by_gpio[connection["clk"]]
    data = Pin.by_gpio[connection["dt"]]
    phases = ((0, 1), (0, 0), (1, 0)) if steps > 0 else ((1, 0), (0, 0), (0, 1))
    for _ in range(abs(steps)):
        for clk, dt in (*phases, (1, 1)):
            clock.drive(clk)
            data.drive(dt)


class PWM:
    def __init__(self, pin, freq, duty_u16):
        self.pin, self.frequency, self.duty = pin, freq, duty_u16

    def duty_u16(self, value=None):
        if value is not None:
            self.duty = value
        return self.duty

    def freq(self):
        return self.frequency


class Timer:
    ONE_SHOT = 0

    def __init__(self, _):
        pass

    def init(self, *, period, mode, callback, hard):
        self.callback = callback


class SensorBus:
    def __init__(self, machine, bus, sda, scl, freq, timeout):
        self.machine = machine
        self.bus, self.sda, self.scl = bus, sda.gpio, scl.gpio

    def readfrom_mem(self, address, register, length):
        from mcp9808 import (AMBIENT_REGISTER, DEVICE_ID, DEVICE_REGISTER,
                             MANUFACTURER_ID, MANUFACTURER_REGISTER)
        inputs = self.machine.inputs
        sensor = inputs["wiring"]["sensor"]
        if not inputs["sensorPowered"] or (address, self.bus, self.sda, self.scl) != (
                sensor["address"], sensor["bus"], sensor["sda"], sensor["scl"]):
            raise OSError("No response")
        value = {MANUFACTURER_REGISTER: MANUFACTURER_ID, DEVICE_REGISTER: DEVICE_ID << 8,
                 AMBIENT_REGISTER: round(inputs["temperature"] * 16) & 0x1fff}[register]
        data = value.to_bytes(length, "big")
        self.machine.transfers.append({"address": address, "register": register, "bytes": list(data)})
        return data


class FanBank:
    """Each output uses the firmware's Fan implementation and tach interrupt handler."""
    def __init__(self, status, inputs, model):
        self.inputs = inputs
        self.model = model
        from fan import Fan
        self.drivers = [Fan(status.boot_id, status.image["installId"], item) for item in inputs["fans"]]

    def state(self):
        return [driver.state() for driver in self.drivers]

    def motor_rpm(self, driver, item):
        from fan import MAX_DUTY
        pwm_fraction = driver.pwm.duty_u16() / MAX_DUTY
        voltage_fraction = item["supplyVolts"] / item["ratedVolts"]
        return self.model["maxRpm"] * pwm_fraction * voltage_fraction

    def exchange(self, client):
        for driver in self.drivers:
            driver.exchange(client)

    def toggle_pause(self):
        for driver in self.drivers:
            if driver.settings["gpio"] == self.inputs["wiring"]["fan"]["pwm"]:
                driver.toggle_pause()

    def advance(self, milliseconds):
        for driver, item in zip(self.drivers, self.inputs["fans"]):
            rpm = self.motor_rpm(driver, item)
            if driver.tach:
                pulses = round(rpm * driver.tach.pulses_per_revolution * milliseconds / 60000)
                for _ in range(pulses):
                    driver.tach.pin.drive(0)
                    driver.tach.pin.drive(1)


    def readings(self):
        readings = []
        from fan import duty_percent
        for driver, item in zip(self.drivers, self.inputs["fans"]):
            state = driver.state()
            tach = state.get("tach")
            rpm = (round(tach["pulses"] * 60000 / tach["pulsesPerRevolution"] / tach["elapsedMilliseconds"])
                   if tach else None)
            readings.append({"percent":state["percentCurrent"],"hz":state["frequencyHz"],"pwm":state["gpio"],
                             "powered":item["supplyVolts"] > 0,"rpm":rpm, "tach":tach,"inverted":state["inverted"],
                             "signalPercent":duty_percent(driver.pwm.duty_u16()),
                             "motorRpm":round(self.motor_rpm(driver, item)),
                             **({"pausedByButton": True} if state.get("pausedByButton") else {})})
        return readings


class Hardware:
    def __init__(self, inputs, config):
        self.inputs = inputs
        self.config = config
        self.transfers = []
        self.strip = None

    def machine(self):
        return SimpleNamespace(Pin=Pin, PWM=PWM, I2C=self.i2c, Timer=Timer, unique_id=lambda: bytes(8),
                               bitstream=self.bitstream, disable_irq=lambda: 0, enable_irq=lambda _: None)

    def i2c(self, *args, **kwargs):
        return SensorBus(self, *args, **kwargs)

    def bitstream(self, pin, encoding, timing, buffer):
        if encoding != 0 or timing != tuple(self.config["strip"]["bitTimingNanoseconds"]):
            raise ValueError("Unexpected WS2815 signal format")
        green, red, blue = buffer[:3]
        if buffer != buffer[:3] * self.inputs["wiring"]["strip"]["pixels"]:
            raise ValueError("Unexpected WS2815 pixel data")
        self.strip = {"gpio": pin.gpio, "pixels": len(buffer) // 3, "color": f"#{red:02x}{green:02x}{blue:02x}"}
