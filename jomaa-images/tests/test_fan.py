"""PWM readback, command acknowledgment, retries and imaging dependencies."""
import contextlib
import asyncio
import io
import json
from pathlib import Path
import runpy
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import images


class PWM:
    def __init__(self, pin, freq, duty_u16):
        self.pin, self.frequency, self.duty = pin, freq, duty_u16
    def deinit(self): self.closed = True
    def freq(self):
        return self.frequency
    def duty_u16(self, value=None):
        if value is not None:
            self.duty = value
        return self.duty


class Pin:
    IN, PULL_UP, IRQ_FALLING = range(3)
    def __init__(self, gpio, mode=None, pull=None):
        self.gpio, self.mode, self.pull = gpio, mode, pull

    def irq(self, *, trigger=None, handler=None, hard=False):
        self.trigger, self.handler, self.hard = trigger, handler, hard


class FanTests(unittest.TestCase):
    def setUp(self):
        self.config = images.load_config()
        self.now = 0
        clock = SimpleNamespace(ticks_ms=lambda: self.now, ticks_diff=lambda a, b: a-b,
                                ticks_add=lambda a, b: a+b)
        self.machine = SimpleNamespace(PWM=PWM, Pin=Pin, disable_irq=lambda: True, enable_irq=self.assertTrue)
        with patch.dict(sys.modules, {"machine": self.machine, "time": clock, "image_boot": SimpleNamespace(file=lambda name: name)}):
            self.firmware = runpy.run_path(str(HERE / "firmware/fan.py"))

    def fan(self, **settings):
        return self.firmware["Fan"]("a" * 16, "b" * 32, {**self.config["fan"], **settings})

    def test_pwm_only_image_omits_tach(self):
        self.assertNotIn("tach", self.fan(tachGpio=None, pulsesPerRevolution=None).state())

    def test_tach_samples_are_independent_of_received_commands(self):
        fan = self.fan()
        pin = fan.tach.pin
        self.assertEqual((pin.gpio, pin.mode, pin.pull, pin.trigger, pin.hard),
            (self.config["fan"]["tachGpio"], Pin.IN, Pin.PULL_UP, Pin.IRQ_FALLING, True))
        pin.handler(pin)
        self.now += 1500
        fan.measurement = fan.tach.sample()
        first = fan.state()["tach"]
        self.assertEqual(first, {"gpio": pin.gpio, "pulsesPerRevolution": 2, "pulses": 1, "elapsedMilliseconds": 1500})
        fan.command({"revision":0,"percentSetting":50})
        pin.handler(pin)
        pin.handler(pin)
        self.now += 300
        fan.measurement = fan.tach.sample()
        self.assertEqual(fan.state()["tach"], {**first,"pulses":2,"elapsedMilliseconds":300})
        self.assertEqual(fan.state()["percentCurrent"],50)
        fan.tach.count = self.firmware["MAX_IRQ_COUNT"]
        self.now += 1000
        fan.measurement = fan.tach.sample()
        self.assertNotIn("tach",fan.state())

    def test_tach_settings_require_a_valid_pair_and_a_free_gpio(self):
        with tempfile.TemporaryDirectory() as temp:
            file = Path(temp) / "config.json"
            for gpio, pulses in [(None, 2), (14, None), (14, 0), (14, True), (23, 2), (self.config["fan"]["gpio"], 2)]:
                self.config["fan"].update(tachGpio=gpio, pulsesPerRevolution=pulses)
                file.write_text(json.dumps(self.config))
                with self.assertRaises(images.ImageError):
                    images.load_config(file)
            request = {"features": ["fan", "health", "wifi", "i2c"],
                       "wifi": {"ssid": "fixture", "password": "fixture", "transport": "esp8285"}}
            for gpio in (0, 4, 14):
                self.config["fan"].update(tachGpio=gpio, pulsesPerRevolution=2)
                file.write_text(json.dumps(self.config))
                config = images.load_config(file)
                if gpio == 14:
                    output = Path(temp) / "prepared"
                    images.prepare(output, request, config)
                    self.assertEqual(json.loads((output / "modules.json").read_text())["modules"]["fan"]["config"]["frequencyHz"], config["fan"]["frequencyHz"])
                    self.assertIn("Fan tach", (output / "pinout.html").read_text())
                else:
                    with self.assertRaises(images.ImageError):
                        images.validate_request(request, config)

    def test_readback_and_inverting_driver_match_logical_duty(self):
        for inverted in (False, True):
            for percent, duty in ((0, 0), (25, 16384), (50, 32768), (100, 65535)):
                with self.subTest(inverted=inverted, percent=percent):
                    fan = self.fan(inverted=inverted, startupPercent=percent)
                    self.assertEqual(fan.pwm.duty, 65535-duty if inverted else duty)
                    self.assertEqual(fan.state()["percentCurrent"], percent)
                    self.assertIsNone(fan.state()["appliedRevision"])
                    self.assertEqual(fan.state()["frequencyHz"], self.config["fan"]["frequencyHz"])

    def test_upload_retries_preserve_the_report_while_sampling_continues(self):
        async def sleep_ms(value): await asyncio.sleep(value/1000)
        asyncio.sleep_ms = sleep_ms
        code = runpy.run_path(str(HERE/"firmware/fan_task.py"))
        async def scenario():
            done = asyncio.Event()
            never = asyncio.Event()
            calls, states, children, cleanups = [], [], [], []
            config = {**self.config["fan"], "enabled":True,"pwm":15,"tach":14,"pollMilliseconds":1,"retrySeconds":0.001,"retryMaxSeconds":0.002}
            async def post(payload, action):
                calls.append(dict(payload))
                if len(calls)==1:
                    await asyncio.sleep(0.02)
                    raise OSError("connection lost")
                if len(calls)==2:return {"command":{"revision":2,"percentSetting":40}}
                done.set()
                await never.wait()
            def spawn(coroutine):
                task=asyncio.create_task(coroutine);children.append(task);return task
            context=SimpleNamespace(config=config,boot_id='a'*16,install_id='b'*32,runtime=SimpleNamespace(counters={}),
                load=lambda name:self.firmware,spawn=spawn,on_close=cleanups.append,ready=lambda state:states.append(state),post=post)
            task=asyncio.create_task(code['run'](context))
            try:
                await asyncio.wait_for(done.wait(),1)
                await asyncio.sleep(0.005)
                self.assertEqual(calls[0],calls[1])
                self.assertGreater(len(states),5)
                self.assertEqual(states[-1]['report']['percentCurrent'],40)
            finally:
                task.cancel()
                try:await task
                except asyncio.CancelledError:pass
                for callback in cleanups:callback()
        asyncio.run(scenario())

    def test_invalid_or_older_commands_never_change_pwm(self):
        fan = self.fan(startupPercent=50)
        fan.command({"revision":3,"percentSetting":50})
        for revision, percent in ((2, 0), (3, 25), (4, -1), (4, 101), (4, True), (True, 25), (4, None)):
            self.now += self.config["fan"]["pollMilliseconds"]
            with self.subTest(revision=revision, percent=percent), self.assertRaises(ValueError):
                fan.command({"revision":revision,"percentSetting":percent})
            self.assertEqual(fan.state()["percentCurrent"], 50)
            self.assertEqual(fan.revision, 3)

    def test_feature_requires_health_wifi_and_installs_pwm_before_health(self):
        request = {"features": ["fan", "health", "wifi"],
                   "wifi": {"ssid": "fixture", "password": "fixture", "transport": "esp8285"}}
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "prepared"
            image = images.prepare(output, request, self.config)
            self.assertIn("fan", image["features"])
            self.assertEqual(json.loads((output / "modules.json").read_text())["modules"]["fan"]["config"]["frequencyHz"], self.config["fan"]["frequencyHz"])
            self.assertTrue((output / "fan.py").exists())
            for features in (["fan"], ["fan", "wifi"]):
                selected = images.validate_request({**request, "features": features}, self.config)
                self.assertTrue({"health", "wifi", "ota", "fan"}.issubset(selected["features"]))
            for gpio, extra_features in ((0, []), (1, []), (4, ["i2c"]), (7, ["i2c"])):
                with self.subTest(gpio=gpio), self.assertRaises(images.ImageError):
                    images.validate_request({**request, "features": request["features"] + extra_features},
                                            {**self.config, "fan": {**self.config["fan"], "gpio": gpio}})


if __name__ == "__main__":
    unittest.main()
