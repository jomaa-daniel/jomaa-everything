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
        sensor = module["MCP9808"](self.wiring["sensor"], self.runtime)
        self.assertEqual(sensor.read(), 25.5)
        responses[5] = b"\x1f\x58"
        self.assertEqual(sensor.read(), -10.5)
        responses[6] = b"\x00\x00"
        with self.assertRaises(ValueError):
            sensor.read()
        self.assertEqual(calls[0][1]["sda"], self.wiring["sensor"]["sda"])

    def test_wiring_command_is_persisted_before_restart(self):
        import io
        from unittest.mock import Mock
        saved = {"revision": 0, "wiring": self.wiring}
        desired = {"revision": 1, "wiring": {**self.wiring, "fan": {"enabled": True, "pwm": 22, "tach": None}}}
        output = io.StringIO()
        machine = SimpleNamespace(reset=Mock())
        clock = SimpleNamespace(ticks_ms=lambda: 0, ticks_diff=lambda a, b: a-b, ticks_add=lambda a, b: a+b)
        os = SimpleNamespace(rename=Mock(), sync=Mock())
        def open_file(name, mode="r"):
            if name == "wiring.json": return io.StringIO(json.dumps(saved))
            if name == "device_config.json": return io.StringIO(json.dumps({"wifi_transport": "esp8285"}))
            return output
        with patch.dict(sys.modules, {"machine": machine, "time": clock, "os": os, "image_boot": SimpleNamespace(file=lambda name: name)}), patch("builtins.open", open_file):
            module = runpy.run_path(str(HERE / "firmware/pin_config.py"))
            config = module["PinConfiguration"]()
            status = SimpleNamespace(unique_id="0123456789abcdef", image={"installId": "a"*32, "features": ["wifi", "health", "mcp9808", "fan"]}, sensor_celsius=24.5, sensor_error=None, hardware=lambda: {"pwm": None, "sensor": None}, settings={"sampleMilliseconds":1000})
            client = SimpleNamespace(post=Mock(return_value=desired), close=Mock())
            machine.reset.side_effect = lambda: self.assertTrue(client.close.called)
            config.exchange(client, status)
        os.rename.assert_called_once_with("wiring.json.new", "wiring.json")
        os.sync.assert_called_once()
        machine.reset.assert_called_once()
        client.close.assert_called_once()
        self.assertEqual(client.post.call_args.args[0]["appliedRevision"], 0)


class UsbConfigurationTests(unittest.TestCase):
    def test_usb_configuration_preserves_image_features_credentials_and_files(self):
        from unittest.mock import Mock
        config = images.load_config()
        _, setup = images.helpers(config)
        runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
        connections = wiring.defaults(config, runtime)
        desired = {**connections, "sensor": {**connections["sensor"], "enabled": True, "sda": 8, "scl": 9}}
        uid = "0123456789abcdef"
        target = {"id": "selected", "mode": "runtime", "uniqueId": uid, "available": True, "port": "selected-port"}
        with tempfile.TemporaryDirectory() as temp:
            files = {"image.json": {"installId": "a"*32, "features": ["wifi", "health", "mcp9808"]},
                     "wiring.json": {"revision": 0, "wiring": connections},
                     "device_config.json": {"wifi_ssid": "fixture", "wifi_password": "private-fixture", "wifi_transport": "native"},
                     "notes.txt": "keep my file", "image_boot.json": {"active": ".", "pending": False, "transfer": None}}
            class File:
                def __init__(self, name): self.name, self.text = name, ""
                def write(self, value): self.text += value
                def flush(self): pass
                def __enter__(self): return self
                def __exit__(self, *args): files[self.name] = json.loads(self.text)
            def open_file(name, mode="r"):
                if mode == "w": return File(name)
                import io
                return io.StringIO(json.dumps(files[name]))
            os = SimpleNamespace(rename=lambda source, destination: files.__setitem__(destination, files.pop(source)), sync=lambda: None, listdir=lambda: list(files), chdir=lambda path: None)
            host = Mock()
            host.wifi.ports.return_value = {uid: "selected-port"}
            host.wifi.stable_port.return_value = "selected-port"
            def inspect(port):
                return {"uniqueId": uid, "features": files["image.json"]["features"], "wiring": files["wiring.json"],
                        "config": files["device_config.json"], "configFile": images.DEVICE_CONFIG_FILE, "files": list(files), "boot": files["image_boot.json"]}
            def usb(port, *args):
                if args[:2] == ("resume", "exec"):
                    with patch.dict(sys.modules, {"os": os}): exec(args[2], {"open": open_file})
            host.inspect.side_effect = inspect
            host.usb.side_effect = usb
            host.observe_configuration.return_value = {"pwm": None, "sensor": {key: desired["sensor"][key] for key in ("bus", "sda", "scl", "address")}}
            with patch.object(images, "ROOT", Path(temp)), patch.object(images, "discover", return_value=[target]):
                result = images.configure("selected", desired, config, host)
                self.assertEqual(set(result["features"]), {"wifi", "health", "mcp9808"})
                self.assertEqual(files["image.json"]["features"], ["wifi", "health", "mcp9808"])
                self.assertEqual(result["wiring"], desired)
                self.assertEqual(files["notes.txt"], "keep my file")
                self.assertEqual(files["device_config.json"]["wifi_password"], "private-fixture")
                self.assertNotEqual(files["image.json"]["installId"], "a"*32)
                host.reimage.assert_not_called()
                self.assertEqual(host.usb.call_args.args, ("selected-port", "resume", "reset"))
                unsupported = {**desired, "fan": {**desired["fan"], "enabled": True}}
                host.usb.reset_mock()
                with self.assertRaisesRegex(images.ImageError, "only functions imaged"):
                    images.configure("selected", unsupported, config, host)
                self.assertFalse(any(call.args[1:3] == ("resume", "exec") for call in host.usb.call_args_list))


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
