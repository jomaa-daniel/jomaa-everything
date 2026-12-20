"""Concurrent capture failures leave network reporting and retry independent."""
import io
import json
import sys
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import init_pico
from test_init_pico import firmware
from test_pico_stream import stream


class Done(BaseException):
    pass


class Clock:
    def __init__(self):
        self.now = 0
        self.delays = []

    def ticks_ms(self): return self.now
    def ticks_us(self): return self.now * 1000
    def ticks_add(self, a, b): return a + b
    def ticks_diff(self, a, b): return a - b
    def sleep_ms(self, value): self.now += 15000
    def sleep(self, value):
        self.delays.append(value)
        if len(self.delays) > 8:
            raise Done()
        self.now += value * 1000


class CaptureStartupTests(unittest.TestCase):
    def exercise(self, network_failures=0, worker_failure=False, disabled=False):
        clock = Clock()
        runtime = json.loads(init_pico.STREAM_SETTINGS.read_text())
        runtime['maxDataBytes'] = 32
        config = {'interval_seconds': 15, 'wifi_transport': 'native', 'wifi_ssid': 'fixture', 'wifi_password': ''}
        capture = SimpleNamespace(running=False, stopped=True, buffer=SimpleNamespace(take=lambda *args: None), stop=Mock())
        acknowledged = []
        attempts = []
        client = Mock()
        def post(payload, action):
            self.assertEqual(action, 'health')
            attempts.append(payload)
            if len(attempts) <= network_failures:
                raise OSError('network unavailable')
            acknowledged.append(payload)
            if len(acknowledged) == 3:
                raise Done()
            return {'ok': True, 'nextIntervalSeconds': 15}
        client.post.side_effect = post
        def construct(settings):
            self.assertTrue(acknowledged)
            return capture
        collector = Mock(side_effect=construct)
        def start():
            if worker_failure:
                raise OSError('capture unavailable')
            capture.running, capture.stopped = True, False
        capture.start = Mock(side_effect=start)
        wlan = Mock()
        wlan.ifconfig.return_value = ("192.0.2.1",)
        def open_file(name, *args):
            return io.StringIO(json.dumps(config if name == 'device_config.json' else runtime))
        with patch('builtins.open', open_file), patch.object(firmware, 'time', clock), \
                patch.object(firmware, 'tls_context', return_value=None), \
                patch.object(firmware, 'HTTPSClient', return_value=client), \
                patch.object(firmware.gc, 'mem_free', return_value=100000, create=True), \
                patch.dict(sys.modules, {'stream': SimpleNamespace(I2CCapture=collector),
                                         'network': SimpleNamespace(WLAN=lambda *args: wlan, STA_IF=0), 'ntptime': Mock()}), \
                self.assertRaises(Done):
            firmware.run(capture_enabled=not disabled, apply_wifi=True)
        self.assertEqual(acknowledged[0]['status'], 'healthy')
        return collector, capture, wlan, client, clock, runtime

    def test_capture_is_constructed_only_after_a_verified_health_report(self):
        collector, capture, wlan, client, _, _ = self.exercise()
        collector.assert_called_once()
        capture.start.assert_called_once()
        capture.stop.assert_called_once()
        wlan.connect.assert_called_once()
        self.assertEqual(client.post.call_count, 3)

    def test_wifi_retries_without_starting_capture_until_the_network_recovers(self):
        collector, capture, wlan, _, clock, runtime = self.exercise(network_failures=2)
        collector.assert_called_once()
        self.assertEqual(clock.delays, [runtime['retrySeconds'], runtime['retrySeconds'] * 2])
        self.assertEqual(wlan.connect.call_count, 3)
        capture.stop.assert_called_once()

    def test_capture_start_failures_do_not_close_or_reconnect_wifi(self):
        collector, _, wlan, client, clock, _ = self.exercise(worker_failure=True)
        self.assertGreaterEqual(collector.call_count, 2)
        self.assertEqual(client.post.call_count, 3)
        client.close.assert_called_once()
        wlan.connect.assert_called_once()
        self.assertEqual(clock.delays, [])

    def test_disabled_capture_is_never_loaded(self):
        collector, _, wlan, _, _, _ = self.exercise(disabled=True)
        collector.assert_not_called()
        wlan.connect.assert_called_once()

    def test_wifi_reports_while_i2c_bus_initialization_is_blocked(self):
        entered, release = threading.Event(), threading.Event()
        main_thread = threading.get_ident()
        clock = Clock()
        real_sleep = time.sleep
        def sleep_ms(value):
            if threading.get_ident() == main_thread:
                self.assertTrue(entered.wait(2))
                clock.now += 15000
                real_sleep(0.001)
            else:
                real_sleep(value / 1000)
        clock.sleep_ms = sleep_ms
        runtime = json.loads(init_pico.STREAM_SETTINGS.read_text())
        runtime['maxDataBytes'] = 32
        client, wlan = Mock(), Mock()
        wlan.ifconfig.return_value = ("192.0.2.1",)
        reports = []
        def factory(bus):
            self.assertNotEqual(threading.get_ident(), main_thread)
            self.assertTrue(reports)
            entered.set()
            self.assertTrue(release.wait(2))
            return SimpleNamespace(scan=lambda: [])
        capture = stream.I2CCapture(runtime, factory)
        def post(payload, action):
            reports.append(payload)
            if len(reports) == 2:
                self.assertTrue(entered.is_set())
                self.assertFalse(release.is_set())
                release.set()
                raise Done()
            return {'ok': True, 'nextIntervalSeconds': 15}
        client.post.side_effect = post
        try:
            with patch.object(firmware, 'time', clock), patch.object(stream, 'time', clock), \
                    patch.object(firmware.gc, 'mem_free', return_value=100000, create=True), \
                    patch.dict(sys.modules, {'stream': SimpleNamespace(I2CCapture=lambda settings: capture), 'ntptime': Mock()}), \
                    self.assertRaises(Done):
                firmware.send_loop({'interval_seconds': 15, 'runtime': runtime}, True, None, wlan, client)
        finally:
            release.set()
            capture.stop()
        self.assertEqual(len(reports), 2)
        client.close.assert_not_called()
        self.assertTrue(capture.finished)
        self.assertFalse(capture.running)
