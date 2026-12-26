"""Debounce an active-low momentary GPIO and act on a complete click."""
import machine
import time
from micropython import schedule


class MomentaryButton:
    def __init__(self, gpio, settings, clicked):
        self.pin = machine.Pin(gpio, machine.Pin.IN, machine.Pin.PULL_UP)
        self.clicked = clicked
        self.debounce = settings["debounceMilliseconds"]
        self.stable = self.candidate = self.pin.value()
        self.since = time.ticks_ms()
        self.pressed = False
        self.pending = False
        self.scheduled = False
        self.dispatch = self._dispatch
        self.timer = machine.Timer(-1)
        self.timer.init(period=settings["sampleMilliseconds"], mode=machine.Timer.PERIODIC,
                        callback=self.sample, hard=True)

    def sample(self, _):
        level = self.pin.value()
        now = time.ticks_ms()
        if level != self.candidate:
            self.candidate = level
            self.since = now
        elif level != self.stable and time.ticks_diff(now, self.since) >= self.debounce:
            self.stable = level
            if level == 0:
                self.pressed = True
            elif self.pressed:
                self.pressed = False
                self.pending = not self.pending
        if self.pending and not self.scheduled:
            try:
                schedule(self.dispatch, None)
            except RuntimeError:
                return
            self.scheduled = True

    def _dispatch(self, _):
        interrupts = machine.disable_irq()
        try:
            pending = self.pending
            self.pending = False
            self.scheduled = False
        finally:
            machine.enable_irq(interrupts)
        if pending:
            self.clicked()
