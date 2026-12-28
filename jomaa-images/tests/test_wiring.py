"""Per-device wiring and MCP9808 readings with simulated I²C hardware."""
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
        self.wiring["encoder"].update(enabled=True, clk=18, dt=19, sw=26, target="fan")
        self.wiring["strip"].update(enabled=True, data=20, pixels=37, color="#d72946")
        self.wiring["button"] = {"gpio": 21, "target": "fan"}
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "image"
            features = [feature["id"] for feature in self.config["features"]]
            request = {"features": features, "wifi": {"ssid": "fixture", "password": "", "transport": "esp8285"}}
            default_image = images.prepare(Path(temp) / "defaults", request, self.config)
            self.assertEqual(default_image["features"], features)
            image = images.prepare(output, {**request, "wiring": self.wiring}, self.config)
            self.assertEqual(image["features"], features)
            self.assertEqual(json.loads((output / "wiring.json").read_text())["wiring"], self.wiring)
            self.assertIn("MCP9808", (output / "pinout.html").read_text())
            self.assertTrue((output / "fan.py").is_file())
            self.assertTrue((output / "mcp9808.py").is_file())
            self.assertTrue((output / "stream.py").is_file())
            self.assertTrue((output / "rotary_encoder.py").is_file())
            self.assertTrue((output / "ws2815.py").is_file())
            sheet = (output / "pinout.html").read_text()
            self.assertIn("I²C0 · sensor data", sheet)
            self.assertIn("I²C1 · sensor data", sheet)
            self.assertNotIn("Conflict", sheet)
            self.assertIn("Rotary encoder · CLK", sheet)
            self.assertIn("Rotary encoder · DT", sheet)
            self.assertIn("Rotary encoder · SW", sheet)
            self.assertIn("WS2815 · DIN", sheet)
            self.assertIn("Momentary button", sheet)
            self.assertTrue((output / "momentary_button.py").is_file())

    def test_encoder_switch_needs_a_free_gpio_and_works_without_a_standalone_button(self):
        self.wiring["encoder"].update(enabled=True, sw=18)
        request = {"features": ["encoder"], "wifi": None, "wiring": self.wiring}
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp) / "image"
            images.prepare(image, request, self.config)
            self.assertTrue((image / "momentary_button.py").is_file())
        for pin in (0, 1, self.wiring["encoder"]["clk"], self.wiring["encoder"]["dt"]):
            self.wiring["encoder"]["sw"] = pin
            with self.subTest(pin=pin), self.assertRaises(images.ImageError):
                images.validate_request(request, self.config)

    def test_encoder_switch_target_requires_a_pin_and_an_enabled_output(self):
        self.wiring["encoder"]["enabled"] = True
        self.wiring["strip"]["enabled"] = True
        request = {"features": ["encoder", "ws2815"], "wifi": None, "wiring": self.wiring}
        encoder = self.wiring["encoder"].copy()
        for control in ({"target": "strip"}, {"sw": 19, "target": "fan"}, {"sw": 19, "target": "unknown"}):
            self.wiring["encoder"] = {**encoder, **control}
            with self.subTest(control=control), self.assertRaises(images.ImageError):
                images.validate_request(request, self.config)
        self.wiring["encoder"] = {**encoder, "sw": 19, "target": "strip"}
        self.assertEqual(images.validate_request(request, self.config)["wiring"], self.wiring)

    def test_adding_button_retains_installed_fan_gpio_assignments(self):
        self.wiring["fan"].update(enabled=True, pwm=10, tach=9)
        request = {"features": ["health", "wifi", "fan", "button"],
                   "wifi": {"ssid": "fixture", "password": "", "transport": "esp8285"}}
        result = images.image_wiring(request, self.config, self.runtime, self.wiring)
        self.assertEqual(result["fan"], self.wiring["fan"])
        self.assertEqual(result["button"], {key: self.config["button"][key] for key in ("gpio", "target")})
        for gpio in (10, 0):
            with self.subTest(gpio=gpio), self.assertRaises(ValueError):
                wiring.validate({**result, "button": {"gpio": gpio, "target": "fan"}}, "esp8285",
                                self.runtime, self.config["strip"]["maxPixels"])

    def test_button_can_target_a_strip_without_a_fan(self):
        request = {"features": ["button", "ws2815"], "wifi": None}
        self.wiring["button"] = {"gpio": 21, "target": "fan"}
        images.validate_request(request, self.config)
        result = images.image_wiring(request, self.config, self.runtime, self.wiring)
        self.assertEqual(result["button"], {**self.wiring["button"], "target": "strip"})
        self.assertFalse(result["fan"]["enabled"])
        with self.assertRaisesRegex(images.ImageError, "Select an output for Momentary button"):
            images.validate_request({"features": ["button"], "wifi": None}, self.config)
        with self.assertRaisesRegex(images.ImageError, "Choose an enabled button target"):
            images.validate_request({**request, "wiring": {**result, "button": self.wiring["button"]}}, self.config)

    def test_invalid_wiring_is_rejected_before_preparing_files(self):
        for changes in ({"sda": 0, "scl": 1}, {"sda": 4, "scl": 7}, {"sda": 23}, {"address": 32}):
            invalid = {**self.wiring, "sensor": {**self.wiring["sensor"], "enabled": True, **changes}}
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                wiring.validate(invalid, "esp8285", self.runtime, self.config["strip"]["maxPixels"])
        invalid = {**self.wiring, "fan": {"enabled": True, "pwm": 14, "tach": 14}}
        with self.assertRaises(ValueError):
            wiring.validate(invalid, "native", self.runtime, self.config["strip"]["maxPixels"])

    def test_capture_and_temperature_share_the_rewired_hardware_controller(self):
        self.wiring["sensor"].update(enabled=True, sda=8, scl=9)
        sensor_pins = self.wiring["sensor"]
        other_pins = self.runtime["buses"][1]
        primary, secondary = Mock(), Mock()
        primary.scan.return_value = [sensor_pins["address"], 0x48]
        primary.readfrom.return_value = b"\x01" * self.runtime["readBytes"]
        secondary.scan.return_value = []
        factory = Mock(side_effect=lambda bus, **pins: (primary, secondary)[bus])
        machine = SimpleNamespace(Pin=lambda gpio: gpio, I2C=factory)
        self.runtime["maxDataBytes"] = 100
        with patch.dict(sys.modules, {"machine": machine}):
            sensor = runpy.run_path(str(HERE / "firmware/mcp9808.py"))["MCP9808"](sensor_pins, self.runtime)
            stream = HERE.parent / "jomaa-home-hub/devices/pico-health/stream.py"
            capture = runpy.run_path(str(stream))["I2CCapture"](self.runtime, sensor=sensor)

        def register_read(address, register, length):
            self.assertTrue(sensor.lock.locked())
            self.assertEqual(address, sensor_pins["address"])
            self.assertEqual(length, 2)
            return {5: b"\x01\x98", 6: b"\x00\x54", 7: b"\x04\x00"}[register]

        primary.readfrom_mem.side_effect = register_read
        self.assertEqual(sensor.read(), 25.5)
        capture.sample(1000)
        self.assertEqual(sensor.read(), 25.5)
        self.assertEqual(factory.call_count, 2)
        self.assertEqual([(call.args[0], call.kwargs["sda"], call.kwargs["scl"]) for call in factory.call_args_list],
                         [(0, 8, 9), (1, other_pins["sda"], other_pins["scl"])])
        boot_id = "a" * 16
        frame = capture.buffer.take(sensor_pins["bus"], boot_id)
        self.assertEqual(frame["dropped"], 0)
        self.assertEqual(bytes.fromhex(frame["data"]), b"\x18\x00\x02\x01\x98" +
                         bytes((0x48, 0, self.runtime["readBytes"])) + b"\x01" * self.runtime["readBytes"])
        self.assertEqual(capture.buffer.take(other_pins["id"], boot_id)["data"], "")
        primary.readfrom.assert_called_once_with(0x48, self.runtime["readBytes"])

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
        self.assertEqual(sensor.raw, 0x1f58)
        responses[6] = b"\x00\x00"
        with self.assertRaises(ValueError):
            sensor.read()
        self.assertEqual(calls[0][1]["sda"], self.wiring["sensor"]["sda"])

    def test_wiring_command_is_persisted_before_restart(self):
        import io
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
        with patch.dict(sys.modules, {"machine": machine, "time": clock, "os": os}), patch("builtins.open", open_file):
            module = runpy.run_path(str(HERE / "firmware/pin_config.py"))
            config = module["PinConfiguration"]()
            status = SimpleNamespace(unique_id="0123456789abcdef", image={"installId": "a"*32, "features": ["wifi", "health", "mcp9808", "fan"]}, sensor_celsius=24.5, sensor_error=None, strip=None, settings={"sampleMilliseconds":1000})
            client = SimpleNamespace(post=Mock(return_value=desired), close=Mock())
            config.exchange(client, status)
        os.rename.assert_called_once_with("wiring.json.new", "wiring.json")
        os.sync.assert_called_once()
        client.close.assert_called_once()
        machine.reset.assert_called_once()
        self.assertEqual(client.post.call_args.args[0]["appliedRevision"], 0)

    def test_strip_color_is_persisted_and_applied_without_restart(self):
        self.wiring["strip"]["enabled"] = True
        color = "#23aef1"
        desired = {**self.wiring, "strip": {**self.wiring["strip"], "color": color}}
        saved = {"revision": 0, "wiring": self.wiring}
        machine = SimpleNamespace(reset=Mock())
        clock = SimpleNamespace(ticks_ms=lambda: 0, ticks_diff=lambda a, b: a-b, ticks_add=lambda a, b: a+b)
        status = SimpleNamespace(unique_id="0123456789abcdef", image={"installId": "a"*32, "features": ["wifi", "health", "ws2815"]},
                                 sensor_celsius=None, sensor_error=None, settings=self.config["telemetry"], strip=Mock())
        command = {"revision": 1, "wiring": desired, "debug": None}
        client = SimpleNamespace(post=Mock(return_value=command), close=Mock())
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / "wiring.json").write_text(json.dumps(saved))
            (path / "device_config.json").write_text(json.dumps({"wifi_transport": "native"}))
            real_open = open
            os = SimpleNamespace(
                rename=lambda source, destination: (path / source).replace(path / destination), sync=lambda: None)
            with patch.dict(sys.modules, {"machine": machine, "time": clock, "os": os}):
                module = runpy.run_path(str(HERE / "firmware/pin_config.py"))
            with patch("builtins.open", lambda name, mode="r": real_open(path / name, mode)):
                config = module["PinConfiguration"]()
                config.exchange(client, status)
                self.assertEqual(json.loads((path / "wiring.json").read_text()), {"revision": 1, "wiring": desired})
                config.exchange(client, status)
        status.strip.set_color.assert_called_once_with(color)
        machine.reset.assert_not_called()
        client.close.assert_not_called()
        self.assertEqual(client.post.call_args.args[0]["appliedRevision"], 1)

    def test_debug_buffer_retries_expires_and_keeps_raw_samples(self):
        import io
        now = 0
        clock = SimpleNamespace(ticks_ms=lambda: now, ticks_diff=lambda a, b: a-b, ticks_add=lambda a, b: a+b)
        timer = Mock()
        machine = SimpleNamespace(Timer=Mock(return_value=timer))
        debug = self.config["debug"]
        settings = {**self.config["telemetry"], "debug": debug}
        status = SimpleNamespace(settings=settings, sensor_celsius=None, sensor_error=None,
            encoder=SimpleNamespace(state=lambda: {"position": -6, "clk": 0, "dt": 1}),
            sensor=SimpleNamespace(read=Mock(return_value=25.5), raw=0x0198),
            fan=SimpleNamespace(pwm=SimpleNamespace(duty_u16=lambda:1000, freq=lambda:25000),
                                tach=SimpleNamespace(edges=8, pin=SimpleNamespace(value=lambda:1))),
            boot_id="f"*32, unique_id="0123456789abcdef", image={"installId":"a"*32, "features":["health","wifi","fan","mcp9808"]})
        command = {"revision":0, "wiring":self.wiring, "debug":"capture"}
        def open_file(name):
            return io.StringIO(json.dumps(command if name=="wiring.json" else {"wifi_transport":"esp8285"}))
        client = SimpleNamespace(post=Mock(return_value=command))
        with patch.dict(sys.modules, {"machine": machine, "time": clock}), patch("builtins.open", open_file):
            module = runpy.run_path(str(HERE / "firmware/pin_config.py"))
            config = module["PinConfiguration"]()
            config.exchange(client, status)
            self.assertTrue(config.capturing)
            tick = timer.init.call_args.kwargs["callback"]
            for _ in range(debug["bufferSamples"]+2):
                now += debug["sampleMilliseconds"]
                tick(timer)
            self.assertEqual(len(config.samples), debug["bufferSamples"])
            self.assertEqual(config.samples[0][0],2)
            self.assertEqual(config.samples[0][2:],(0x0198,25.5,None,1000,25000,8,1,{"position": -6, "clk": 0, "dt": 1}))
            client.post.side_effect=OSError("network")
            with self.assertRaises(OSError): config.exchange(client,status)
            pending = client.post.call_args.args[0]["debug"]
            status.sensor.read.side_effect = OSError("missing sensor")
            now += debug["sampleMilliseconds"]
            tick(timer)
            self.assertEqual(config.samples[0][2:5], (None,None,"No response"))
            client.post.side_effect=None
            config.exchange(client,status)
            self.assertEqual(client.post.call_args.args[0]["debug"],pending)
            now += debug["leaseMilliseconds"]
            tick(timer)
            self.assertFalse(config.capturing)
            timer.deinit.assert_called_once()
            self.assertEqual(config.samples,[])


class UsbConfigurationTests(unittest.TestCase):
    def test_usb_configuration_preserves_image_features_credentials_and_files(self):
        from unittest.mock import Mock
        config = images.load_config()
        _, setup = images.helpers(config)
        runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
        connections = wiring.defaults(config, runtime)
        desired = {**connections, "sensor": {**connections["sensor"], "enabled": True, "sda": 8, "scl": 9},
                   "encoder": {"enabled": True, "clk": 20, "dt": 21}}
        features = ["wifi", "health", "mcp9808", "encoder"]
        uid = "0123456789abcdef"
        target = {"id": "selected", "mode": "runtime", "uniqueId": uid, "available": True, "port": "selected-port"}
        with tempfile.TemporaryDirectory() as temp:
            files = {"image.json": {"installId": "a"*32, "features": features},
                     "wiring.json": {"revision": 0, "wiring": connections},
                     "device_config.json": {"wifi_ssid": "fixture", "wifi_password": "private-fixture", "wifi_transport": "native"},
                     "notes.txt": "keep my file"}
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
            os = SimpleNamespace(rename=lambda source, destination: files.__setitem__(destination, files.pop(source)), sync=lambda: None)
            host = Mock()
            host.wifi.ports.return_value = {uid: "selected-port"}
            host.wifi.stable_port.return_value = "selected-port"
            def inspect(port, uid):
                return {"uniqueId": uid, "features": files["image.json"]["features"], "wiring": files["wiring.json"],
                        "config": files["device_config.json"], "configFile": images.DEVICE_CONFIG_FILE, "files": list(files)}
            def usb(port, *args):
                if args[:2] == ("resume", "exec"):
                    with patch.dict(sys.modules, {"os": os}): exec(args[2], {"open": open_file})
            host.inspect.side_effect = inspect
            host.usb.side_effect = usb
            with patch.object(images, "ROOT", Path(temp)), patch.object(images, "discover", return_value=[target]):
                result = images.configure("selected", desired, config, host)
                self.assertEqual(set(result["features"]), set(features))
                self.assertEqual(files["image.json"]["features"], features)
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
