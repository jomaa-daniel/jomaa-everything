"""Continuous active I²C reads with bounded per-bus buffers."""
import _thread
import binascii
import time

READ_ERROR_LENGTH = 0xffff
READ_ERROR = 1
SCAN_ERROR = 2


class CaptureBuffer:
    def __init__(self, settings):
        self.limit = settings["maxDataBytes"]
        self.lock = _thread.allocate_lock()
        self.pending = {}
        self.sequences = {}
        for bus in settings["buses"]:
            self.pending[bus["id"]] = self._empty(0)
            self.sequences[bus["id"]] = 0

    def _empty(self, start):
        return {"startUs": start, "endUs": start, "data": bytearray(), "dropped": 0}

    def append(self, bus, end, data, dropped):
        with self.lock:
            frame = self.pending[bus]
            frame["endUs"] = end
            frame["dropped"] += dropped
            if len(frame["data"]) + len(data) <= self.limit:
                frame["data"].extend(data)
            elif data:
                frame["dropped"] += 1

    def take(self, bus, boot_id):
        with self.lock:
            frame = self.pending[bus]
            if frame["endUs"] <= frame["startUs"]:
                return None
            self.pending[bus] = self._empty(frame["endUs"])
            sequence = self.sequences[bus]
            self.sequences[bus] += 1
        frame["data"] = binascii.hexlify(frame["data"]).decode()
        frame.update({"bootId": boot_id, "sequence": sequence, "bus": bus})
        return frame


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


class I2CCapture:
    def __init__(self, settings, factory=None, sensor=None):
        if factory is None:
            from machine import I2C, Pin
            def factory(bus):
                return I2C(bus["id"], sda=Pin(bus["sda"]), scl=Pin(bus["scl"]),
                           freq=settings["frequencyHz"], timeout=settings["timeoutUs"])
        self.settings = settings
        self.buffer = CaptureBuffer(settings)
        self.buses = [BusSampler(bus, factory, sensor, settings) for bus in settings["buses"]]
        self.running = False
        self.stopped = True

    def sample(self, elapsed_us):
        for bus in self.buses:
            bus.sample(elapsed_us, self.buffer)

    def start(self):
        self.running = True
        self.stopped = False
        try:
            _thread.start_new_thread(self._run, ())
        except Exception:
            self.running = False
            self.stopped = True
            raise

    def _run(self):
        elapsed = 0
        last = time.ticks_us()
        try:
            while self.running:
                now = time.ticks_us()
                elapsed += time.ticks_diff(now, last)
                last = now
                self.sample(max(1, elapsed))
                time.sleep_ms(self.settings["sampleMilliseconds"])
        finally:
            self.stopped = True

    def stop(self):
        self.running = False
        while not self.stopped:
            time.sleep_ms(self.settings["idleMilliseconds"])
