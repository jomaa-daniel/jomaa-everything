"""ESP8285 association, DHCP and clock reuse during application startup."""
import importlib.util
import json
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import init_pico


class ESPStartupTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("esp_startup", init_pico.ESP_FIRMWARE)
        self.module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"machine": SimpleNamespace(Pin=Mock(), RTC=Mock(), UART=Mock())}):
            spec.loader.exec_module(self.module)
        self.elapsed = 0
        def advance(value): self.elapsed += value
        self.module.time = SimpleNamespace(ticks_ms=lambda: self.elapsed, ticks_diff=lambda a, b: a-b,
                                           sleep_ms=advance, sleep=lambda value: advance(value*1000))
        self.rtc = Mock()
        self.module.RTC = lambda: self.rtc
        self.radio = self.module.ESP8285.__new__(self.module.ESP8285)
        self.radio.config = {"wifi_ssid": "Configured network", "wifi_password": "fixture password",
                             "runtime": json.loads(init_pico.STREAM_SETTINGS.read_text())}
        self.radio._recover = Mock()
        self.calls = []
        self.ips = ["192.0.2.44"]
        self.ssid = "Configured network"
        self.clocks = ["Sat Dec 19 12:34:56 2026"]
        def command(value, *args, **kwargs):
            self.calls.append(value)
            if value == "AT+CWJAP_CUR?": return ('+CWJAP_CUR:"%s","00:11",1,-40\r\nOK\r\n' % self.ssid).encode()
            if value == "AT+CIFSR":
                ip = self.ips.pop(0) if len(self.ips)>1 else self.ips[0]
                return ('+CIFSR:STAIP,"%s"\r\nOK\r\n' % ip).encode()
            if value == "AT+CIPSNTPTIME?":
                clock = self.clocks.pop(0) if len(self.clocks)>1 else self.clocks[0]
                return ('+CIPSNTPTIME:%s\r\nOK\r\n' % clock).encode()
            return b"\r\nOK\r\n"
        self.radio.command = command

    def test_matching_association_is_reused(self):
        self.radio.connect()
        self.assertFalse(any(call.startswith("AT+CWJAP_CUR=") for call in self.calls))
        self.assertEqual(self.elapsed, 0)

    def test_changed_network_is_joined(self):
        self.ssid = "Other network"
        self.radio.connect()
        self.assertTrue(any(call.startswith("AT+CWJAP_CUR=") for call in self.calls))

    def test_existing_association_waits_for_dhcp_without_rejoining(self):
        self.ips = ["0.0.0.0", "0.0.0.0", "192.0.2.44"]
        self.radio.connect()
        self.assertEqual(self.elapsed, 2*self.radio.config["runtime"]["joinPollMilliseconds"])
        self.assertFalse(any(call.startswith("AT+CWJAP_CUR=") for call in self.calls))

    def test_missing_address_stops_at_the_configured_deadline(self):
        self.ips = ["0.0.0.0"]
        with self.assertRaisesRegex(OSError, "Wi-Fi has no address"):
            self.radio.connect()
        self.assertEqual(self.elapsed, self.radio.config["runtime"]["joinTimeoutMilliseconds"])

    def test_valid_radio_clock_is_reused_without_resetting_sntp(self):
        self.radio.sync_clock()
        self.assertFalse(any(call.startswith("AT+CIPSNTPCFG=") for call in self.calls))
        self.rtc.datetime.assert_called_once_with((2026,12,19,0,12,34,56,0))

    def test_uninitialized_clock_is_configured_and_polled(self):
        self.clocks = ["Thu Jan 1 00:00:00 1970", "Thu Jan 1 00:00:00 1970", "Sat Dec 19 12:34:56 2026"]
        self.radio.sync_clock()
        self.assertIn('AT+CIPSNTPCFG=1,0,"%s"' % self.radio.config["runtime"]["ntpHost"], self.calls)
        self.assertEqual(self.elapsed, self.radio.config["runtime"]["clockPollMilliseconds"])
        self.rtc.datetime.assert_called_once()

    def test_invalid_clock_expires_without_setting_the_rtc(self):
        self.clocks = ["Sat Dec 19 12:34:56 2111"]
        with self.assertRaisesRegex(OSError, "NTP synchronization timed out"):
            self.radio.sync_clock()
        self.assertEqual(self.elapsed, self.radio.config["runtime"]["clockTimeoutMilliseconds"])
        self.rtc.datetime.assert_not_called()

    def test_stream_settings_are_documented(self):
        doc = init_pico.STREAM_SETTINGS.with_suffix(".md").read_text()
        def check(value, prefix=""):
            for key, item in value.items():
                name = prefix+key
                if isinstance(item, dict): check(item, name+".")
                else:
                    self.assertIn("`"+name+"`", doc)
                    if isinstance(item, list) and item and isinstance(item[0], dict):check(item[0], name+"[].")
        check(self.radio.config["runtime"])

    def test_timeout_identifies_the_command_without_its_credentials(self):
        self.radio.transparent = False
        self.radio.uart = Mock()
        self.radio.uart.any.return_value = False
        self.radio.uart.read.return_value = None
        with self.assertRaisesRegex(OSError, "radio command timed out: AT\\+CWJAP_CUR$") as error:
            self.module.ESP8285.command(self.radio, 'AT+CWJAP_CUR="fixture network","fixture password"')
        self.assertNotIn('fixture', str(error.exception))
