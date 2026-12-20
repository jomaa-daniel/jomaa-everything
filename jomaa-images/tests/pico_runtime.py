"""Run the Pico application with MCU emulation and the real HTTPS transport."""
import argparse
import binascii
import importlib
import json
import os
from pathlib import Path
import shutil
import socket
import ssl as real_ssl
import sys
import threading
import time as real_time
from types import SimpleNamespace

HERE = Path(__file__).resolve().parents[1]


class ResetRequested(BaseException):
    pass


class Finished(BaseException):
    pass


class RuntimeFailed(BaseException):
    pass


class Clock:
    now = 0
    cycles = 0
    finished = False
    def ticks_ms(self): return self.now
    def ticks_us(self): return self.now * 1000
    def ticks_diff(self, a, b): return a-b
    def ticks_add(self, a, b): return a+b
    def sleep_ms(self, value):
        if threading.current_thread() is not threading.main_thread() or self.finished:
            real_time.sleep(value / 1000)
            return
        self.cycles += 1
        self.now += 5000
        real_time.sleep(0.02)
        if self.cycles >= 2:
            self.finished = True
            raise Finished()
    def sleep(self, value):
        if PHASE != "startup-error":
            raise RuntimeFailed("Firmware entered network retry")
        self.cycles += 1
        self.now += value * 1000
        if self.cycles >= 2:
            raise Finished()


class Pin:
    IN, PULL_UP, IRQ_FALLING = range(3)
    def __init__(self, gpio, *args): self.gpio = gpio
    def irq(self, **args): self.irq_settings = args


class PWM:
    def __init__(self, pin, freq, duty_u16): self.pin, self.frequency, self.duty = pin, freq, duty_u16
    def freq(self): return self.frequency
    def duty_u16(self, value=None):
        if value is not None: self.duty = value
        return self.duty


class ADC:
    def __init__(self, channel): self.channel = channel
    def read_u16(self): return 14020


class I2C:
    def __init__(self, bus, sda, scl, **args): self.id, self.sda, self.scl = bus, sda, scl
    def scan(self): return [0x48]
    def readfrom(self, address, length): return bytes(range(length))
    def readfrom_mem(self, address, register, length):
        if address != 0x18 or length != 2: raise OSError("Unexpected sensor address")
        return {6: b"\x00\x54", 7: b"\x04\x00", 5: b"\x01\x98"}[register]


class Timer:
    ONE_SHOT = 0
    latest = None
    def __init__(self, id): Timer.latest = self
    def init(self, **args): self.args = args; self.active = True
    def deinit(self): self.active = False


def reset():
    boot = sys.modules.get("image_boot")
    status = sys.modules.get("image_status")
    if boot is not None and status is not None:
        state = boot.state()
        if state["pending"] and status.image["installId"] != state["imageId"] and Stream.active:
            raise RuntimeFailed("OTA activation attempted with an open TLS connection")
    raise ResetRequested()


class WLAN:
    def __init__(self, *args): self.connected = True
    def active(self, value): pass
    def disconnect(self): self.connected = False
    def connect(self, *args): self.connected = True
    def isconnected(self): return self.connected
    def ifconfig(self): return ("192.0.2.44", "255.255.255.0", "192.0.2.1", "192.0.2.1")
    def status(self, key): return -40


class PicoCharacter(str):
    def __getattribute__(self, name):
        if name == "isalnum":
            raise AttributeError("'str' object has no attribute 'isalnum'")
        return super().__getattribute__(name)


class PicoFilename(str):
    def __iter__(self):
        return (PicoCharacter(char) for char in super().__iter__())


class Stream:
    active = set()
    def __init__(self, connection):
        self.connection = connection
        self.file = connection.makefile("rwb", buffering=0)
        Stream.active.add(self)
    def read(self, length): return self.file.read(length)
    def readline(self): return self.file.readline()
    def write(self, data):
        if PHASE == "transport-error" and b"/image/file HTTP" in data:
            raise OSError("incomplete HTTP write")
        return self.file.write(data)
    def close(self):
        self.file.close()
        self.connection.close()
        Stream.active.discard(self)


class TLSContext:
    def __init__(self, protocol): self.context = real_ssl.SSLContext(protocol)
    @property
    def verify_mode(self): return self.context.verify_mode
    @verify_mode.setter
    def verify_mode(self, value): self.context.verify_mode = value
    def load_verify_locations(self, **args): self.context.load_verify_locations(**args)
    def wrap_socket(self, raw, **args):
        if PHASE == "startup-error" and sys.modules["image_boot"].state()["pending"]:
            raise OSError("TLS startup connection failed")
        return Stream(self.context.wrap_socket(raw, **args))


def install(root):
    sys.path.insert(0, str(HERE))
    import images
    config = images.load_config()
    features = ["health", "wifi", "ota"]
    _, setup = images.helpers(config)
    runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
    import wiring
    files, _ = images.application_files(features, wiring.defaults(config, runtime), config, "d"*32)
    for name, data in files.items(): (root/name).write_bytes(data)
    shutil.copyfile(HERE/"firmware/image_boot.py", root/"image_boot.py")
    shutil.copyfile(HERE/"firmware/boot_main.py", root/"main.py")
    (root/"image_boot.json").write_text(json.dumps({"active":".","previous":None,"pending":False,"attempted":False,"transfer":None,"failure":None,"imageId":None,"diagnostic":None}))
    (root/"ota_boot_settings.json").write_text(json.dumps({key:config["ota"][key] for key in ("bootConfirmationMilliseconds","chunkBytes")}))
    health = root/"health.py"
    health.write_text(health.read_text().replace('FIRMWARE = "jomaa-pico-health/1.7.0"', 'FIRMWARE = "jomaa-pico-health/old-fixture"'))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--phase", choices=("install","run","corrupt","unconfirmed","transport-error","startup-error"), required=True)
    args = parser.parse_args()
    global PHASE
    PHASE = args.phase
    root = args.root.resolve()
    if args.phase == "install":
        install(root)
        print("RESULT:"+json.dumps({"installed":True}))
        return
    os.chdir(root)
    sys.path.insert(0, str(root))
    clock = Clock()
    import gc
    gc.mem_free = lambda: 128000
    sys.modules.update({"machine":SimpleNamespace(Pin=Pin,PWM=PWM,ADC=ADC,I2C=I2C,Timer=Timer,
        unique_id=lambda:binascii.unhexlify("0123456789abcdef"),reset=reset,disable_irq=lambda:1,enable_irq=lambda value:None),
        "time":clock, "network":SimpleNamespace(WLAN=WLAN,STA_IF=0),
        "ntptime":SimpleNamespace(settime=lambda:None),
        "ssl":SimpleNamespace(SSLContext=TLSContext,PROTOCOL_TLS_CLIENT=real_ssl.PROTOCOL_TLS_CLIENT,CERT_REQUIRED=real_ssl.CERT_REQUIRED)})
    import image_boot
    validate_name = image_boot.valid_name
    image_boot.valid_name = lambda value: validate_name(PicoFilename(value) if isinstance(value, str) else value)
    reset_seen = False
    if args.phase == "unconfirmed":
        try:
            image_boot.start()
            if Timer.latest is None: raise RuntimeFailed("The pending boot had no confirmation timer")
            Timer.latest.args["callback"](Timer.latest)
        except ResetRequested:
            reset_seen = True
    else:
        if args.phase == "corrupt":
            import health
            original = health.HTTPSClient.post
            corrupted = [False]
            def post(client, payload, action):
                response = original(client, payload, action)
                if action == "image/file" and not corrupted[0]:
                    response["data"] = ("0" if response["data"][0] != "0" else "1") + response["data"][1:]
                    corrupted[0] = True
                return response
            health.HTTPSClient.post = post
        try:
            image_boot.run()
        except ResetRequested:
            reset_seen = True
        except Finished:
            pass
        if args.phase == "startup-error" and image_boot.state()["pending"]:
            try:
                Timer.latest.args["callback"](Timer.latest)
            except ResetRequested:
                reset_seen = True
    state = image_boot.state()
    active = root if state["active"] == "." else root/state["active"]
    image = json.loads((active/"image.json").read_text())
    status = sys.modules.get("image_status")
    result = {"active":state["active"],"pending":state["pending"],"attempted":state["attempted"],"reset":reset_seen,
              "features":image["features"],"installId":image["installId"],"failure":state["failure"]}
    if status is not None:
        result["hardware"] = status.hardware()
        result["celsius"] = status.sensor_celsius
        result["firmware"] = sys.modules["health"].FIRMWARE
        if status.fan is not None:
            result["nativePwmPin"] = status.fan.pwm.pin.gpio
            result["nativeDutyU16"] = status.fan.pwm.duty_u16()
            result["percentCurrent"] = status.fan.state()["percentCurrent"]
        if status.sensor is not None:
            result["nativeI2CPins"] = [status.sensor.bus.id,status.sensor.bus.sda.gpio,status.sensor.bus.scl.gpio]
    print("RESULT:"+json.dumps(result))


if __name__ == "__main__":
    main()
