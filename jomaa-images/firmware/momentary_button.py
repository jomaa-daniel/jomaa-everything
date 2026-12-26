"""Debounce an active-low GPIO and act on a complete press and release."""
import machine
import time


class MomentaryButton:
    def __init__(self, gpio, settings, clicked):
        self.pin = machine.Pin(gpio, machine.Pin.IN, machine.Pin.PULL_UP)
        self.clicked = clicked
        self.debounce = settings["debounceMilliseconds"]
        self.stable = self.candidate = self.pin.value()
        self.since = time.ticks_ms()
        self.pressed = False
        self.timer = machine.Timer(-1)
        self.pin.irq(trigger=machine.Pin.IRQ_FALLING | machine.Pin.IRQ_RISING,
                     handler=self.edge, hard=False)

    def edge(self, pin):
        level = pin.value()
        if level == self.candidate:
            return
        self.candidate = level
        self.since = time.ticks_ms()
        self.timer.init(period=self.debounce, mode=machine.Timer.ONE_SHOT,
                        callback=self.settle, hard=False)

    def settle(self, timer):
        if self.pin.value() != self.candidate or self.candidate == self.stable:
            return
        remaining = self.debounce - time.ticks_diff(time.ticks_ms(), self.since)
        if remaining > 0:
            timer.init(period=remaining, mode=machine.Timer.ONE_SHOT,
                       callback=self.settle, hard=False)
            return
        self.stable = self.candidate
        if self.stable == 0:
            self.pressed = True
        elif self.pressed:
            self.pressed = False
            self.clicked()
