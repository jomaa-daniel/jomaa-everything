"""Capture activation follows the first verified network report."""
import io
import json
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import init_pico
from test_init_pico import firmware


class CaptureStartupTests(unittest.TestCase):
    def exercise(self, failed):
        class Done(BaseException): pass
        capture = SimpleNamespace(running=False, stopped=True, buffer=SimpleNamespace(take=lambda *args: None))
        client = Mock()
        def start():
            self.assertTrue(client.post.called)
            capture.running = True
            capture.stopped = False
        capture.start = Mock(side_effect=start)
        capture.stop = Mock()
        def post(payload, action):
            self.assertEqual(action, "health")
            self.assertFalse(capture.running)
            self.assertEqual(payload["status"], "healthy")
            if failed: raise OSError("connection failed")
            return {"ok": True, "nextIntervalSeconds": 15}
        client.post.side_effect = post
        wlan = Mock()
        wlan.isconnected.return_value = True
        wlan.ifconfig.return_value = ("192.0.2.1",)
        runtime = json.loads(init_pico.STREAM_SETTINGS.read_text())
        config = {"interval_seconds": 15, "wifi_transport": "native"}
        def open_file(name, *args): return io.StringIO(json.dumps(config if name=="device_config.json" else runtime))
        def report(config, tls, cap, telemetry, apply_wifi):
            self.assertFalse(cap.running)
            firmware.send_loop(config, cap, None, wlan, client)
        with patch("builtins.open", open_file), \
                patch.dict(sys.modules, {"stream": SimpleNamespace(I2CCapture=lambda settings: capture), "ntptime": Mock()}), \
                patch.object(firmware, "tls_context", return_value=None), patch.object(firmware, "report_loop", side_effect=report), \
                patch.object(firmware.time, "ticks_ms", return_value=0, create=True), \
                patch.object(firmware.time, "ticks_add", side_effect=lambda a,b:a+b, create=True), \
                patch.object(firmware.time, "ticks_diff", side_effect=lambda a,b:a-b, create=True), \
                patch.object(firmware.time, "sleep_ms", side_effect=Done, create=True), \
                patch.object(firmware.time, "sleep", side_effect=Done), \
                patch.object(firmware.gc, "mem_free", return_value=100000, create=True), self.assertRaises(Done):
            firmware.run()
        capture.stop.assert_called_once()
        return capture

    def test_capture_starts_after_the_first_verified_report(self):
        self.exercise(False).start.assert_called_once()

    def test_failed_network_report_does_not_start_capture(self):
        self.exercise(True).start.assert_not_called()
