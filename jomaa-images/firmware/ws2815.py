"""Send a uniform RGB color to the WS2815 strip in GRB wire order."""
import machine
import time

OFF_COLOR = "#000000"


class WS2815:
    def __init__(self, wiring, settings):
        self.gpio = wiring["data"]
        self.pixels = wiring["pixels"]
        self.pin = machine.Pin(self.gpio, machine.Pin.OUT)
        self.pin.value(0)
        self.timing = tuple(settings["bitTimingNanoseconds"])
        self.reset_us = settings["resetMicroseconds"]
        self.color = None
        self.paused = False
        self.set_color(wiring["color"])

    def toggle_pause(self):
        self.paused = not self.paused
        self._apply()

    def set_color(self, color):
        self.configured_color = color
        self._apply()

    def _apply(self):
        color = OFF_COLOR if self.paused else self.configured_color
        if color == self.color:
            return
        red, green, blue = (int(color[index:index + 2], 16) for index in (1, 3, 5))
        time.sleep_us(self.reset_us)
        machine.bitstream(self.pin, 0, self.timing, bytes((green, red, blue)) * self.pixels)
        time.sleep_us(self.reset_us)
        self.color = color

    def state(self):
        return {"gpio": self.gpio, "pixels": self.pixels, "color": self.color}
