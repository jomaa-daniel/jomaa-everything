"""USB inventory, installed functions, and observed verification with simulated hardware."""
import contextlib
import io
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, patch

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import images


class ImagesTests(unittest.TestCase):
    def setUp(self):
        self.config = images.load_config()
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)

    def test_settings_documented_and_reject_bad_values(self):
        doc = (HERE / "config.md").read_text()
        def check(value, prefix=""):
            for key, item in value.items():
                name = prefix + key
                self.assertIn("`" + name + "`", doc)
                if isinstance(item, dict):
                    check(item, name + ".")
                elif isinstance(item, list) and item and isinstance(item[0], dict):
                    check(item[0], name + "[].")
        check(self.config)
        for key in ("usbTimeoutSeconds", "verificationSeconds", "healthReports"):
            invalid = {**self.config, key: 0}
            file = self.path / "config.json"
            file.write_text(json.dumps(invalid))
            with self.assertRaises(images.ImageError):
                images.load_config(file)

    def test_feature_dependencies_invalid_requests_have_no_outputs(self):
        for request in ({"features": [], "wifi": None}, {"features": ["temperature", "temperature"], "wifi": None},
                        {"features": ["unknown"], "wifi": None}, {"features": ["health"], "wifi": None}, {"features": ["i2c"], "wifi": None},
                        {"features": ["temperature"], "wifi": {}}, {"features": ["temperature"]},
                        {"features": ["wifi"], "wifi": {"ssid": "a" * 33, "password": "secret", "transport": "native"}}):
            with self.subTest(request=request), self.assertRaises(images.ImageError):
                images.prepare(self.path / "image", request, self.config)
            self.assertFalse((self.path / "image").exists())

    def test_preparation_installs_only_selected_modules_and_private_config(self):
        output = self.path / "temperature"
        image = images.prepare(output, {"features": ["temperature"], "wifi": {"ssid": "fixture", "password": "", "transport": "native"}}, self.config)
        self.assertEqual(image["features"], ["health", "wifi", "temperature", "ota"])
        self.assertEqual({p.name for p in output.iterdir()}, {"main.py", "image_status.py", "image.json", "image_settings.json", "pinout.html", "wiring.json", "app.py", "image_boot.py", "image_boot.json", "ota_boot_settings.json", "ota.py", "ota_settings.json", "device_config.json", "health_task.py", "module_settings.json", "temperature_task.py", "module_runtime.py", "module_update.py", "modules.json", "ota_task.py", "wifi.py"})
        request = {"features": ["wifi", "health"], "wifi": {"ssid": "test-network", "password": "private-fixture", "transport": "esp8285"}}
        output = self.path / "health"
        image = images.prepare(output, request, self.config)
        self.assertEqual(image["features"], ["health", "wifi", "ota"])
        self.assertTrue((output / "wifi.py").exists())
        self.assertFalse((output / "stream.py").exists())
        self.assertNotIn("private-fixture", (output / "image.json").read_text())
        for file in output.iterdir():
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)

    def test_inventory_uses_usb_identity_and_does_not_open_consoles(self):
        settings = self.config["discovery"].copy()
        for key in ("ttyDirectory", "blockDirectory", "deviceDirectory", "serialDirectory"):
            path = self.path / key
            path.mkdir()
            settings[key] = str(path)
        usb = self.path / "usb-identity"
        usb.mkdir()
        (usb / "idVendor").write_text(settings["vendorId"])
        (usb / "idProduct").write_text(settings["runtimeProductId"])
        (usb / "serial").write_text("5303284720e42a9c")
        tty = Path(settings["ttyDirectory"]) / "ttyACM0"
        tty.mkdir()
        (tty / "device").symlink_to(usb, target_is_directory=True)
        port = Path(settings["deviceDirectory"]) / "ttyACM0"
        port.touch()
        link = Path(settings["serialDirectory"]) / "pico-5303284720e42a9c"
        link.symlink_to(port)
        result = SimpleNamespace(stdout=json.dumps({"blockdevices": []}).encode())
        config = {**self.config, "discovery": settings}
        with patch.object(sys, "platform", "linux"), patch.object(images.subprocess, "run", return_value=result):
            first = images.discover(config)
            self.assertEqual(len(first), 1)
            self.assertEqual(first[0]["uniqueId"], "5303284720e42a9c")
            self.assertNotIn(str(port), json.dumps(first))
            tty.rename(tty.with_name("ttyACM9"))
            port.rename(port.with_name("ttyACM9"))
            link.unlink()
            link.symlink_to(port.with_name("ttyACM9"))
            second = images.discover(config)
            self.assertEqual(second[0]["id"], first[0]["id"])
            (usb / "idVendor").write_text("ffff")
            self.assertEqual(images.discover(config), [])

    def installed(self, config_file=images.DEVICE_CONFIG_FILE, features=None):
        return {"uniqueId": "5303284720e42a9c", "configFile": config_file,
                "config": {"wifi_ssid": "saved-network", "wifi_password": "private-saved-fixture",
                           "transport" if config_file == images.WIFI_CONFIG_FILE else "wifi_transport": "native",
                           "token": "private-device-token"},
                "features": features, "files": ["main.py", "stream.py"]}

    def test_state_reads_current_images_and_bench_installations_without_exposing_secrets(self):
        for source, features, expected in (
                (images.DEVICE_CONFIG_FILE, ["wifi", "temperature"], ["wifi", "temperature"]),
                (images.DEVICE_CONFIG_FILE, None, ["health", "wifi", "i2c"]),
                (images.WIFI_CONFIG_FILE, None, ["wifi"])):
            with self.subTest(source=source, features=features):
                state = images.installed_state(self.installed(source, features), self.config)
                self.assertEqual(state, {"features": expected, "wifi": {"ssid": "saved-network", "transport": "native"}})
                self.assertNotIn("private", json.dumps(state))

    def test_inspection_restarts_only_selected_board_and_cleans_temporary_tools_on_failure(self):
        target = {"id": "selected", "mode": "runtime", "uniqueId": "5303284720e42a9c",
                  "available": True, "port": "selected-port"}
        host = Mock()
        host.wifi.ports.return_value = {target["uniqueId"]: "selected-port", "other": "other-port"}
        host.wifi.stable_port.return_value = "selected-port"
        with patch.object(images, "ROOT", self.path), patch.object(images, "discover", return_value=[target]):
            host.inspect.return_value = self.installed(features=["wifi"])
            state = images.inspect_state(target["id"], self.config, host)
            self.assertEqual(state["features"], ["wifi"])
            host.usb.assert_called_once_with("selected-port", "resume", "reset")
            host.inspect.assert_called_once_with("selected-port")
            host.usb.reset_mock()
            host.inspect.side_effect = images.ImageError("Unresponsive console")
            with self.assertRaises(images.ImageError):
                images.inspect_state(target["id"], self.config, host)
            host.usb.assert_called_once_with("selected-port", "resume", "reset")
            self.assertEqual(list((self.path / self.config["runDirectory"]).iterdir()), [])
            with images.usb_lock(self.config), self.assertRaises(images.ImageError):
                images.inspect_state(target["id"], self.config, host)
            target["mode"] = "bootsel"
            host.reset_mock()
            self.assertEqual(images.inspect_state(target["id"], self.config, host), {"features": [], "wifi": None})
            host.bootstrap.assert_not_called()
            host.inspect.assert_not_called()

    def test_mount_failure_reports_bootsel_access_without_exposing_command_output(self):
        host = images.Host(self.config)
        command = [*self.config["discovery"]["mountCommand"], "selected-block"]
        error = subprocess.CalledProcessError(1, command, stderr=b"private mount diagnostics")
        with patch.object(images.subprocess, "run", side_effect=error) as run:
            with self.assertRaisesRegex(images.ImageError, "could not mount the selected BOOTSEL volume") as failure:
                host.mount("selected-block", None)
        run.assert_called_once_with(command, capture_output=True, check=True, timeout=self.config["commandTimeoutSeconds"])
        self.assertNotIn("private mount diagnostics", str(failure.exception))

    def test_saved_wifi_is_read_before_erasure_and_installed_with_original_password(self):
        installed = self.installed(features=["wifi"])
        uid = installed["uniqueId"]
        target = {"id": "selected", "mode": "runtime", "uniqueId": uid, "port": "selected-port"}
        bootsel = {"id": "boot", "mode": "bootsel", "device": "selected-block", "mount": str(self.path)}
        host = images.Host(self.config)
        host.bootstrap = Mock()
        host.inspect = Mock(return_value=installed)
        host.mount = Mock(return_value=self.path)
        host.verify = Mock()
        host.authenticate = Mock()
        host.credential = Mock(return_value={"id": "pico-fixture"})
        host.baseline = Mock(return_value={})
        erased = []
        def usb(port, *args):
            if args[0:2] == ("resume", "exec"):
                erased.append(port)
                installed["config"]["wifi_password"] = "erased"
        host.usb = Mock(side_effect=usb)
        request = {"features": ["wifi"], "wifi": {"ssid": "saved-network", "password": None, "transport": "native"}}
        with patch.object(host.wifi, "ports", return_value={uid: "selected-port"}), \
                patch.object(host.wifi, "download", return_value=b"firmware"), \
                patch.object(host.wifi, "validate_firmware"), patch.object(host.wifi, "enter_bootsel"), \
                patch.object(host.wifi, "flash"), patch.object(host.wifi, "returning_port", return_value=(uid, "selected-port")), \
                patch.object(images, "discover", side_effect=[[target], [bootsel]]):
            events = []
            host.reimage(target, request, self.path, events.append)
        self.assertEqual(erased, ["selected-port"])
        device = json.loads((self.path / "prepared/device_config.json").read_text())
        self.assertEqual(device["wifi_password"], "private-saved-fixture")
        self.assertEqual(device["wifi_ssid"], "saved-network")
        self.assertEqual(device["wifi_transport"], "native")
        self.assertTrue((self.path / "prepared/pinout.html").is_file())
        self.assertNotIn("pinout.html", str(host.usb.call_args_list))
        self.assertIsNone(request["wifi"]["password"])
        self.assertNotIn("private-saved-fixture", json.dumps(events))

    def test_changed_saved_wifi_is_refused_before_firmware_writes_or_erasure(self):
        host = images.Host(self.config)
        host.bootstrap = Mock()
        host.inspect = Mock(return_value=self.installed(features=["wifi"]))
        host.usb = Mock()
        request = {"features": ["wifi"], "wifi": {"ssid": "stale-network", "password": None, "transport": "native"}}
        target = {"uniqueId": "5303284720e42a9c", "port": "selected-port"}
        with patch.object(host.wifi, "ports", return_value={}), patch.object(host.wifi, "download") as download:
            with self.assertRaises(images.ImageError):
                host.reimage(target, request, self.path, lambda event: None)
            download.assert_not_called()
            host.usb.assert_not_called()
        with self.assertRaises(images.ImageError):
            images.prepare(self.path / "unresolved", request, self.config)
        self.assertFalse((self.path / "unresolved").exists())

    def test_disabled_i2c_is_not_an_installed_module(self):
        output = self.path / "without-i2c"
        images.prepare(output, {"features": ["health", "wifi"], "wifi": {"ssid": "fixture", "password": "", "transport": "native"}}, self.config)
        self.assertNotIn("i2c", json.loads((output / "modules.json").read_text())["modules"])
        self.assertFalse((output / "i2c_task.py").exists())

    def test_unselected_temperature_does_not_access_adc(self):
        machine = SimpleNamespace(ADC=Mock(), unique_id=lambda: b"12345678")
        clock = SimpleNamespace(ticks_ms=lambda: 0, ticks_diff=lambda a, b: a-b, ticks_add=lambda a, b: a+b)
        data = {"image.json": {"installId": "test", "features": ["wifi"]}, "image_settings.json": self.config["telemetry"], "wiring.json": {"revision": 0, "wiring": {"sensor": {"enabled": False}, "fan": {"enabled": False}}}, "ota_settings.json": self.config["ota"]}
        def fake_open(name, *args, **kwargs): return io.StringIO(json.dumps(data[name]))
        with patch.dict(sys.modules, {"machine": machine, "time": clock, "image_boot": SimpleNamespace(file=lambda name: name)}), patch("builtins.open", fake_open), contextlib.redirect_stdout(io.StringIO()):
            status = runpy.run_path(str(HERE / "firmware/image_status.py"))
            status["tick"]()
        machine.ADC.assert_not_called()

    def test_usb_configuration_requires_new_boot_peripheral_readback(self):
        config = {**self.config, "usbTimeoutSeconds": 1}
        host = images.Host(config)
        _, setup = images.helpers(config)
        import wiring
        connections = wiring.defaults(config, json.loads(setup.provisioner().STREAM_SETTINGS.read_text()))
        connections["fan"].update(enabled=True, pwm=22)
        hardware = {"pwm": {"gpio": 22, "frequencyHz": self.config["fan"]["frequencyHz"], "dutyU16": 0, "tachGpio": 14}, "sensor": None}
        uid, install_id, features = "0123456789abcdef", "a"*32, ["health", "wifi", "fan"]
        for gpio in (22, 15):
            frame = {"uniqueId": uid, "installId": install_id, "features": features, "wiring": connections,
                     "hardware": {**hardware, "pwm": {**hardware["pwm"], "gpio": gpio}}}
            console = SimpleNamespace(in_waiting=1, read=Mock(return_value=images.MARKER+json.dumps(frame).encode()+b"\n"))
            serial = MagicMock(); serial.Serial.return_value.__enter__.return_value = console
            with patch.dict(sys.modules, {"serial": serial}), patch.object(images.time, "monotonic", side_effect=[0, .5, 2]):
                if gpio == 22:
                    self.assertEqual(host.observe_configuration("port", uid, install_id, features, connections), hardware)
                else:
                    with self.assertRaisesRegex(images.ImageError, "did not confirm"):
                        host.observe_configuration("port", uid, install_id, features, connections)

    def verify(self, features, statuses, client=None, baseline=None):
        config = {**self.config, "verificationSeconds": 1, "pollMilliseconds": 1}
        host = images.Host(config)
        host.client = client
        image = {"installId": "installed", "features": features}
        uid = "5303284720e42a9c"
        lines = [images.MARKER + json.dumps({"installId": "installed", "uniqueId": uid,
                 "bootId": "abcdef0123456789", "features": features, **status}).encode() + b"\n" for status in statuses]
        stream = SimpleNamespace(in_waiting=1, read=lambda n: lines.pop(0) if lines else b"")
        serial = MagicMock()
        serial.return_value.__enter__.return_value = stream
        now = [0]
        def ticks(): now[0] += .01; return now[0]
        events = []
        request = {"features": features, "wifi": None}
        if "wifi" in features:
            request["wifi"] = {"ssid": "fixture", "password": "private", "transport": "esp8285"}
        with patch.dict(sys.modules, {"serial": SimpleNamespace(Serial=serial)}), patch.object(images.time, "monotonic", ticks):
            host.verify("fixture-port", uid, image, request, baseline, events.append)
        return events

    def test_verification_observes_all_functions_from_installed_boot(self):
        features = ["health", "wifi", "temperature", "i2c"]
        boot = "abcdef0123456789"
        reports = [{"id": i, "heartbeat": {"bootId": boot, "sequence": i, "ip": "192.0.2.1", "freeHeapBytes": 1234}} for i in range(1,4)]
        capture = {"bootId": boot, "bus": 0, "sequence": 4, "data": "000102", "dropped": 0}
        client = SimpleNamespace(request=lambda path: {"logs": [capture] if path.endswith("/i2c") else reports}
                    if path.endswith(("/i2c", "/logs")) else {"device": {"status": "online", "latest": {"bootId": boot}}})
        events = self.verify(features, [{"ip": "192.0.2.1", "celsius": 23.5}], client, {"id": "pico-test", "health": 0, "captures": {}})
        passed = {e["check"]["feature"]: e["check"]["evidence"] for e in events if e["check"]["status"] == "passed"}
        self.assertEqual(set(passed), set(features))
        self.assertEqual(passed["health"]["reports"], 3)
        self.assertEqual(passed["i2c"]["bytes"], 3)

    def test_old_reports_and_duplicate_sequences_never_pass(self):
        boot = "abcdef0123456789"
        reports = [{"id": i, "heartbeat": {"bootId": boot, "sequence": 1, "ip": "192.0.2.1", "freeHeapBytes": 1234}} for i in range(1,5)]
        client = SimpleNamespace(request=lambda path: {"logs": reports})
        for baseline in (0, 100):
            with self.subTest(baseline=baseline), self.assertRaises(images.ImageError):
                self.verify(["health", "wifi"], [{"ip": "192.0.2.1"}], client, {"id": "pico-test", "health": baseline, "captures": {}})

    def test_missing_or_mismatched_startup_is_a_failure(self):
        for statuses in ([], [{"installId": "old", "celsius": 20}], [{"uniqueId": "wrong", "celsius": 20}], [{"celsius": float("nan")}]):
            with self.subTest(statuses=statuses), self.assertRaises(images.ImageError):
                self.verify(["temperature"], statuses)

    def test_empty_capture_reports_no_sensor_data(self):
        capture = {"bootId": "abcdef0123456789", "bus": 0, "sequence": 1, "data": "", "dropped": 0}
        client = SimpleNamespace(request=lambda path: {"logs": [capture]})
        events = self.verify(["i2c"], [{}], client, {"id": "pico-test", "health": 0, "captures": {}})
        result = next(e["check"] for e in events if e["check"]["status"] == "passed")
        self.assertEqual(result["evidence"]["bytes"], 0)
        self.assertIn("no responding", result["message"])

    def test_capture_errors_do_not_pass_logging_verification(self):
        capture = {"bootId": "abcdef0123456789", "bus": 0, "sequence": 1, "data": "0001", "dropped": 1}
        client = SimpleNamespace(request=lambda path: {"logs": [capture]})
        with self.assertRaises(images.ImageError):
            self.verify(["i2c"], [{}], client, {"id": "pico-test", "health": 0, "captures": {}})

    def test_fan_verification_requires_fresh_acknowledgment_and_matching_readback(self):
        boot = "abcdef0123456789"
        pwm = {"bootId": boot, "installId": "installed", "gpio": self.config["fan"]["gpio"],
               "inverted": self.config["fan"]["inverted"], "frequencyHz": 25000,
               "percentCurrent": 50, "appliedRevision": 3}
        tach = {"gpio": self.config["fan"]["tachGpio"], "pulsesPerRevolution": self.config["fan"]["pulsesPerRevolution"],
                "pulses": 0, "elapsedMilliseconds": 1000}
        report = {**pwm, "tach": tach}
        fan = {"available": True, "pending": False, "report": report, "rpm": 0}
        baseline = {"id": "pico-test", "health": 0, "captures": {}}
        for result in ({**fan, "pending": True}, {**fan, "available": False},
                       {**fan, "report": {**report, "installId": "old"}},
                       {**fan, "report": {**report, "percentCurrent": 100}},
                       {**fan, "rpm": None}, {**fan, "report": pwm},
                       {**fan, "report": {**report, "tach": {**tach, "gpio": 13}}},
                       {**fan, "report": {**report, "tach": {**tach, "pulsesPerRevolution": 4}}}):
            client = SimpleNamespace(request=lambda path: {"fan": result})
            with self.subTest(result=result), self.assertRaises(images.ImageError):
                self.verify(["fan"], [{"fan": pwm}], client, baseline)
        client = SimpleNamespace(request=lambda path: {"fan": fan})
        events = self.verify(["fan"], [{"fan": pwm}], client, baseline)
        passed = next(e["check"] for e in events if e["check"]["status"] == "passed")
        self.assertEqual(passed["evidence"]["percentCurrent"], 50)
        self.assertEqual(passed["evidence"]["appliedRevision"], 3)
        self.config["fan"].update(tachGpio=None, pulsesPerRevolution=None)
        client = SimpleNamespace(request=lambda path: {"fan": {**fan, "report": pwm, "rpm": None}})
        self.verify(["fan"], [{"fan": pwm}], client, baseline)

    def test_wrong_returning_uid_preserves_the_returning_filesystem(self):
        host = images.Host(self.config)
        uid = "5303284720e42a9c"
        wrong = "530328472857581c"
        host.bootstrap = Mock()
        host.wifi = Mock()
        host.wifi.ports.return_value = {uid: "fixture-port"}
        host.wifi.returning_port.return_value = (wrong, "wrong-port")
        host.inspect = Mock(side_effect=[{"uniqueId": uid, "config": {}}, {"uniqueId": wrong, "config": {}}])
        host.mount = Mock(return_value=self.path)
        host.usb = Mock()
        bootsel = {"id": "bootsel-fixture", "mode": "bootsel", "device": "fixture-disk", "mount": str(self.path)}
        target = {"id": "runtime-fixture", "uniqueId": uid, "port": "fixture-port", "mode": "runtime"}
        with patch.object(images, "discover", side_effect=[[target], [bootsel]]), self.assertRaises(images.ImageError):
            host.reimage(target,
                         {"features": ["temperature"], "wifi": {"ssid": "fixture", "password": "", "transport": "native"}}, self.path, lambda value: None)
        host.usb.assert_not_called()
        host.inspect.assert_called_once_with("fixture-port")

    def test_disconnected_target_has_no_usb_operations(self):
        host = Mock()
        with patch.object(images, "ROOT", self.path), patch.object(images, "discover", return_value=[]), self.assertRaises(images.ImageError):
            images.execute("gone", {"features": ["temperature"], "wifi": {"ssid": "fixture", "password": "", "transport": "native"}}, self.config, lambda value: None, host)
        host.reimage.assert_not_called()

    def test_offline_device_does_not_pass_from_earlier_reports(self):
        boot = "abcdef0123456789"
        reports = [{"id": i, "heartbeat": {"bootId": boot, "sequence": i, "ip": "192.0.2.1", "freeHeapBytes": 1234}} for i in range(1,4)]
        client = SimpleNamespace(request=lambda path: {"logs": reports} if path.endswith("/logs") else
                                 {"device": {"status": "offline", "latest": {"bootId": boot}}})
        with self.assertRaises(images.ImageError):
            self.verify(["health", "wifi"], [{"ip": "192.0.2.1"}], client, {"id": "pico-test", "health": 0, "captures": {}})

    def test_wifi_retries_before_starting_peripheral_modules(self):
        namespace = runpy.run_path(str(HERE.parent / "jomaa-home-hub/devices/pico-health/main.py"))
        client, radio, manager = Mock(), Mock(), Mock()
        radio.connect.side_effect = [OSError("radio unavailable"), None]
        radio.ifconfig.return_value = ("192.0.2.1",)
        manager.try_worker.side_effect = lambda: manager.start()
        manager.next_request.return_value = None
        manager.metadata.return_value = {}
        manager.processed_commands = {}
        manager.settings = {"maxErrorCharacters": self.config["moduleRuntime"]["maxErrorCharacters"]}
        client.post.side_effect = lambda *args: {"commands": []}
        context = SimpleNamespace(config=json.loads((HERE.parent / "jomaa-home-hub/devices/pico-health/stream.json").read_text()),
            runtime=manager, status=SimpleNamespace(startup=Mock(),tick=Mock()), ready=Mock(), enabled=Mock(side_effect=[True,True,False]), load=lambda name:{"ESP8285":lambda config:radio})
        def sleep(value): self.assertFalse(manager.start.called)
        with patch.dict(sys.modules, {"module_runtime": SimpleNamespace(ACTIVATE_ACTION="@activate", CLOSE_ACTION="@close"), "image_boot": SimpleNamespace(root_file=lambda name:name)}), \
                patch("builtins.open", return_value=io.StringIO(json.dumps({"wifi_transport":"esp8285", "ca_file":"fixture.der"}))), \
                patch.dict(namespace["run"].__globals__, {"tls_context":lambda config:None,"HTTPSClient":lambda *args:client}), \
                patch.object(namespace['time'], 'sleep', side_effect=sleep), patch.object(namespace['time'], 'sleep_ms', create=True), \
                patch.object(namespace['time'], 'ticks_ms', return_value=0, create=True):
            namespace["run"](context)
        self.assertEqual(radio.connect.call_count,2)
        radio.sync_clock.assert_called_once()
        manager.start.assert_called_once()
        client.post.assert_called_once()

    def test_existing_custom_identity_and_name_are_preserved(self):
        host = images.Host(self.config)
        host.origin = "https://example.test"
        requests = []
        device = {"id": "named-pico", "name": "Family Pico", "status": "online"}
        def request(path, body=None, method=None):
            requests.append((path, body))
            return {"devices": [device]} if path == "/api/devices" else {"device": device}
        host.client = SimpleNamespace(request=request)
        installed = {"id": "named-pico", "hub_host": "example.test", "hub_port": 443, "token": "a" * 64}
        result = host.credential("5303284720e42a9c", installed)
        self.assertEqual(result["id"], "named-pico")
        self.assertEqual(requests[-1][1]["name"], "Family Pico")
        self.assertFalse(any(path.endswith("/enroll") for path,body in requests))


if __name__ == "__main__":
    unittest.main()
