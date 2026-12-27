"""Translate CLK and DT transitions into a signed position."""
import machine

TRANSITIONS = (0, -1, 1, 0, 1, 0, 0, -1, -1, 0, 0, 1, 0, 1, -1, 0)
TRANSITIONS_PER_CYCLE = 4
POSITION_LIMIT = (1 << 29) - 1


class RotaryEncoder:
    def __init__(self, wiring):
        self.clk = machine.Pin(wiring["clk"], machine.Pin.IN, machine.Pin.PULL_UP)
        self.dt = machine.Pin(wiring["dt"], machine.Pin.IN, machine.Pin.PULL_UP)
        self.phase = self.clk.value() << 1 | self.dt.value()
        self.partial = 0
        self.position = 0
        for pin in (self.clk, self.dt):
            pin.irq(trigger=machine.Pin.IRQ_RISING | machine.Pin.IRQ_FALLING, handler=self.edge, hard=True)

    def edge(self, _):
        phase = self.clk.value() << 1 | self.dt.value()
        previous = self.phase
        self.phase = phase
        if previous ^ phase == 3:
            self.partial = 0
            return
        # The hard interrupt handles a full cycle without allocating objects.
        partial = self.partial + TRANSITIONS[previous << 2 | phase]
        if -TRANSITIONS_PER_CYCLE < partial < TRANSITIONS_PER_CYCLE:
            self.partial = partial
            return
        self.partial = 0
        if partial > 0:
            if self.position < POSITION_LIMIT:
                self.position += 1
        elif self.position > -POSITION_LIMIT:
            self.position -= 1

    def state(self):
        irq = machine.disable_irq()
        try:
            position = self.position
            phase = self.phase
        finally:
            machine.enable_irq(irq)
        return {"position": position, "clk": phase >> 1, "dt": phase & 1}
