"""Per-device wiring and MCP9808 readings with simulated I²C hardware."""
import json
from pathlib import Path
import runpy
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import images
import wiring


class WiringTests(unittest.TestCase):
    def setUp(self):
        self.config = images.load_config()
        _, setup = images.helpers(self.config)
        self.runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
        self.wiring = wiring.defaults(self.config, self.runtime)

    def test_custom_pins_are_written_to_the_image(self):
        self.wiring["sensor"].update(enabled=True, sda=8, scl=9)
        self.wiring["fan"].update(enabled=True, pwm=22, tach=14)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "image"
            images.prepare(output, {"features": ["mcp9808", "fan", "wifi", "health"],
                                   "wifi": {"ssid": "fixture", "password": "", "transport": "esp8285"},
                                   "wiring": self.wiring}, self.config)
            self.assertEqual(json.loads((output / "wiring.json").read_text())["wiring"], self.wiring)
            self.assertIn("MCP9808", (output / "pinout.html").read_text())
            self.assertTrue((output / "fan.py").is_file())
            self.assertTrue((output / "mcp9808.py").is_file())

    def test_invalid_wiring_is_rejected_before_preparing_files(self):
        for changes in ({"sda": 0, "scl": 1}, {"sda": 4, "scl": 7}, {"sda": 23}, {"address": 32}):
            invalid = {**self.wiring, "sensor": {**self.wiring["sensor"], "enabled": True, **changes}}
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                wiring.validate(invalid, "esp8285", self.runtime)
        invalid = {**self.wiring, "fan": {"enabled": True, "pwm": 14, "tach": 14}}
        with self.assertRaises(ValueError):
            wiring.validate(invalid, "native", self.runtime)

    def test_mcp9808_decodes_signed_temperature_and_checks_device_identity(self):
        responses = {6: b"\x00\x54", 7: b"\x04\x00", 5: b"\x01\x98"}
        bus = SimpleNamespace(readfrom_mem=lambda address, register, size: responses[register])
        calls = []
        machine = SimpleNamespace(Pin=lambda gpio: gpio, I2C=lambda *a, **kw: calls.append((a, kw)) or bus)
        with patch.dict(sys.modules, {"machine": machine}):
            module = runpy.run_path(str(HERE / "firmware/mcp9808.py"))
        sensor = module["MCP9808"](self.wiring["sensor"], bus)
        self.assertEqual(sensor.read(), 25.5)
        responses[5] = b"\x1f\x58"
        self.assertEqual(sensor.read(), -10.5)
        responses[6] = b"\x00\x00"
        with self.assertRaises(ValueError):
            sensor.read()
        self.assertEqual(sensor.hardware()["sda"], self.wiring["sensor"]["sda"])



class UsbConfigurationTests(unittest.TestCase):
    def test_usb_configuration_updates_the_module_without_reset_or_file_erasure(self):
        import contextlib
        import io
        import tempfile
        from unittest.mock import Mock
        config = images.load_config()
        _, setup = images.helpers(config)
        runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
        connections = wiring.defaults(config, runtime)
        desired = {**connections, "sensor": {**connections["sensor"], "enabled": True, "sda": 8, "scl": 9}}
        uid = "0123456789abcdef"
        target = {"id":"selected","mode":"runtime","uniqueId":uid,"available":True,"port":"selected-port"}
        saved = {"revision":0,"wiring":connections}
        hardware = {"pwm":None,"sensor":{key:desired["sensor"][key] for key in ("bus","sda","scl","address")}}
        status = SimpleNamespace(boot_id="unchanged-boot",saved_wiring=saved,hardware=lambda:hardware)
        kernel = SimpleNamespace(status=status,settings={"pollMilliseconds":1},specs={"mcp9808":{"enabled":True}},metadata=lambda:{},resume_console=Mock())
        kernel.accept_wiring = lambda response:setattr(status,'saved_wiring',response)
        host=Mock()
        host.inspect.return_value={"uniqueId":uid,"features":["wifi","health","mcp9808"],"modules":{"modules":{}},"wiring":saved,
            "config":{"id":"pico-test","wifi_ssid":"fixture","wifi_password":"private-fixture","wifi_transport":"native"},"configFile":images.DEVICE_CONFIG_FILE,"files":[]}
        host.client.request.return_value={"configuration":{"revision":1,"wiring":desired}}
        def usb(port,*args,**kwargs):
            output=io.StringIO()
            clock=SimpleNamespace(ticks_ms=lambda:0,ticks_add=lambda a,b:a+b,ticks_diff=lambda a,b:a-b,sleep_ms=lambda value:None)
            with patch.dict(sys.modules,{"module_runtime":SimpleNamespace(current=kernel),"time":clock}),contextlib.redirect_stdout(output):exec(args[2],{})
            return output.getvalue().encode()
        host.usb.side_effect=usb
        with tempfile.TemporaryDirectory() as temp,patch.object(images,'ROOT',Path(temp)),patch.object(images,'discover',return_value=[target]):
            result=images.configure('selected',desired,config,host)
        self.assertEqual(result['bootId'],'unchanged-boot')
        self.assertEqual(result['hardware'],hardware)
        self.assertEqual(result['wiring'],desired)
        kernel.resume_console.assert_called_once()
        self.assertFalse(any('reset' in call.args for call in host.usb.call_args_list))



class StartupDiagnosticsTests(unittest.TestCase):
    def test_confirmed_boot_reports_do_not_open_flash(self):
        import io
        state = {"active": ".", "previous": None, "pending": False, "transfer": None}
        with patch.dict(sys.modules, {"machine": SimpleNamespace()}), patch("builtins.open", lambda *args: io.StringIO(json.dumps(state))):
            module = runpy.run_path(str(HERE / "firmware/image_boot.py"))
            module["start"]()
        with patch("builtins.open", side_effect=AssertionError("Unexpected flash access")):
            module["record_startup"]("Request health")


class ApplicationFilenameTests(unittest.TestCase):
    def test_filenames_validate_without_micropython_character_methods(self):
        import io
        from pico_runtime import PicoFilename
        state = {"active": ".", "previous": None}
        with patch.dict(sys.modules, {"machine": SimpleNamespace()}), patch("builtins.open", lambda *args: io.StringIO(json.dumps(state))):
            module = runpy.run_path(str(HERE / "firmware/image_boot.py"))
        for name, allowed in [("app.py", True), ("ota_settings.json", True), ("Driver2.py", True),
                              ("main.py", False), ("device_config.json", False), ("../app.py", False),
                              ("dir/app.py", False), ("café.py", False), ("app.txt", False), (None, False), (b"app.py", False)]:
            with self.subTest(name=name):
                value = PicoFilename(name) if isinstance(name, str) else name
                self.assertEqual(module["valid_name"](value), allowed)
