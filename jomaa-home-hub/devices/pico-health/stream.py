"""Continuous active I²C reads with bounded per-bus buffers."""
import _thread
import binascii
import time

READ_ERROR_LENGTH = 0xffff
READ_ERROR = 1
SCAN_ERROR = 2


class BusWindow:
    """The writer owns one continuous, bounded time window per bus."""
    def __init__(self, limit):
        self.limit = limit
        self.sequence = 0
        self.start = self.end = self.dropped = 0
        self.data = bytearray()

    def record(self, end, data, dropped):
        self.end = end
        self.dropped += dropped
        if len(data) > self.limit - len(self.data):
            self.dropped += 1
        else:
            self.data.extend(data)

    def detach(self):
        if self.start >= self.end:
            return None
        result = (self.sequence, self.start, self.end, self.data, self.dropped)
        self.data = bytearray()
        self.start = self.end
        self.dropped = 0
        self.sequence += 1
        return result


class CaptureBuffer:
    """Detach each frame under lock, leaving the sampler free during encoding."""
    def __init__(self, settings):
        self.lock = _thread.allocate_lock()
        self.windows = {bus["id"]: BusWindow(settings["maxDataBytes"]) for bus in settings["buses"]}

    def append(self, bus, end, data, dropped):
        window = self.windows[bus]
        with self.lock:
            window.record(end, data, dropped)

    def take(self, bus, boot_id):
        with self.lock:
            sample = self.windows[bus].detach()
        if sample is None:
            return None
        sequence, start, end, data, dropped = sample
        return {"bootId": boot_id, "bus": bus, "sequence": sequence, "startUs": start,
                "endUs": end, "data": binascii.hexlify(data).decode(), "dropped": dropped}


class BusSampler:
    """The bus that hosts the temperature sensor also uses its controller and lock."""
    def __init__(self, bus, factory, sensor, settings):
        self.id = bus["id"]
        self.registers = bus["registers"]
        self.length = settings["readBytes"]
        self.interval = settings["scanMilliseconds"]
        self.scanned = -self.interval
        self.addresses = []
        if sensor is not None and self.id == sensor.bus_id:
            self.sensor = sensor
            self.controller, self.lock = sensor.bus, sensor.lock
        else:
            self.sensor = None
            self.controller, self.lock = factory(bus), _thread.allocate_lock()

    def _read(self, address):
        if self.sensor is not None and address == self.sensor.address:
            return self.sensor.capture()
        register = self.registers.get(hex(address))
        with self.lock:
            if register is None:
                return self.controller.readfrom(address, self.length)
            return self.controller.readfrom_mem(address, register, self.length)

    def sample(self, elapsed_us, buffer):
        data = bytearray()
        dropped = 0
        now = elapsed_us // 1000
        if now - self.scanned >= self.interval:
            try:
                with self.lock:
                    self.addresses = self.controller.scan()
            except OSError:
                self.addresses = []
                data.extend(bytes((0, READ_ERROR_LENGTH >> 8, READ_ERROR_LENGTH & 255, SCAN_ERROR)))
                dropped += 1
            self.scanned = now
        for address in self.addresses:
            try:
                raw = self._read(address)
                data.extend(bytes((address, len(raw) >> 8, len(raw) & 255)))
                data.extend(raw)
            except OSError:
                data.extend(bytes((address, READ_ERROR_LENGTH >> 8, READ_ERROR_LENGTH & 255, READ_ERROR)))
                dropped += 1
        buffer.append(self.id, elapsed_us, data, dropped)


def _controller_factory(settings):
    from machine import I2C, Pin
    frequency = settings["frequencyHz"]
    timeout = settings["timeoutUs"]

    def controller(bus):
        data, clock = Pin(bus["sda"]), Pin(bus["scl"])
        return I2C(bus["id"], sda=data, scl=clock, freq=frequency, timeout=timeout)

    return controller


class I2CCapture:
    def __init__(self, settings, factory=None, sensor=None):
        open_bus = factory if factory is not None else _controller_factory(settings)
        self.buffer = CaptureBuffer(settings)
        self.buses = []
        for bus in settings["buses"]:
            self.buses.append(BusSampler(bus, open_bus, sensor, settings))
        self.running = False
        self.stopped = True
        self.period = settings["sampleMilliseconds"]
        self.idle = settings["idleMilliseconds"]

    def sample(self, elapsed_us):
        for bus in self.buses:
            bus.sample(elapsed_us, self.buffer)

    def start(self):
        if not self.stopped:
            return
        self.running, self.stopped = True, False
        try:
            _thread.start_new_thread(self._run, ())
        except Exception:
            self._finished()
            raise

    def _finished(self):
        self.running, self.stopped = False, True

    def _run(self):
        try:
            previous = time.ticks_us()
            uptime = 0
            while self.running:
                sample_at = time.ticks_us()
                uptime += time.ticks_diff(sample_at, previous)
                previous = sample_at
                self.sample(uptime or 1)
                time.sleep_ms(self.period)
        finally:
            self._finished()

    def stop(self):
        self.running = False
        while not self.stopped:
            time.sleep_ms(self.idle)
