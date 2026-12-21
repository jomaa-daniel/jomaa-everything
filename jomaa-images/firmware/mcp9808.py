"""Read the MCP9808 ambient temperature register over hardware I²C."""
import machine

AMBIENT_REGISTER = 0x05
MANUFACTURER_REGISTER = 0x06
DEVICE_REGISTER = 0x07
MANUFACTURER_ID = 0x0054
DEVICE_ID = 0x04


class MCP9808:
    def __init__(self, settings, runtime):
        self.settings = settings
        self.address = settings["address"]
        self.bus = machine.I2C(settings["bus"], sda=machine.Pin(settings["sda"]),
                               scl=machine.Pin(settings["scl"]), freq=runtime["frequencyHz"],
                               timeout=runtime["timeoutUs"])

    def hardware(self):
        return {key: self.settings[key] for key in ("bus", "sda", "scl", "address")}

    def read(self):
        manufacturer = self.bus.readfrom_mem(self.address, MANUFACTURER_REGISTER, 2)
        device = self.bus.readfrom_mem(self.address, DEVICE_REGISTER, 2)
        if (manufacturer[0] << 8 | manufacturer[1]) != MANUFACTURER_ID or device[0] != DEVICE_ID:
            raise ValueError("No MCP9808 at the selected address")
        raw = self.bus.readfrom_mem(self.address, AMBIENT_REGISTER, 2)
        value = (raw[0] << 8 | raw[1]) & 0x1fff
        return (value & 0x0fff) / 16 - (256 if value & 0x1000 else 0)
