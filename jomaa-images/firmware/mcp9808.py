"""Read the MCP9808 ambient temperature register over hardware I²C."""
import _thread
import machine

AMBIENT_REGISTER = 0x05
MANUFACTURER_REGISTER = 0x06
DEVICE_REGISTER = 0x07
MANUFACTURER_ID = 0x0054
DEVICE_ID = 0x04


def celsius(raw):
    value = raw & 0x1fff
    return (value & 0x0fff) / 16 - (256 if value & 0x1000 else 0)


class MCP9808:
    def __init__(self, settings, runtime):
        self.address = settings["address"]
        self.bus_id = settings["bus"]
        self.lock = _thread.allocate_lock()
        self.bus = machine.I2C(self.bus_id, sda=machine.Pin(settings["sda"]),
                               scl=machine.Pin(settings["scl"]), freq=runtime["frequencyHz"],
                               timeout=runtime["timeoutUs"])

    def capture(self):
        with self.lock:
            return self._ambient()

    def _ambient(self):
        return self.bus.readfrom_mem(self.address, AMBIENT_REGISTER, 2)

    def _check_identity(self):
        manufacturer = self.bus.readfrom_mem(self.address, MANUFACTURER_REGISTER, 2)
        device = self.bus.readfrom_mem(self.address, DEVICE_REGISTER, 2)
        if (manufacturer[0] << 8 | manufacturer[1]) != MANUFACTURER_ID or device[0] != DEVICE_ID:
            raise ValueError("No MCP9808 at the selected address")

    def read(self):
        with self.lock:
            self._check_identity()
            raw = self._ambient()
        self.raw = raw[0] << 8 | raw[1]
        return celsius(self.raw)
