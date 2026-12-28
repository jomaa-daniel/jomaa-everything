"""Exercise live strip colors while the hardware button has paused the output."""
import json
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from virtual_pico import Hardware


class StripPauseTests(unittest.TestCase):
    def test_paused_strip_stays_dark_until_button_restores_latest_color(self):
        config = json.loads((HERE / "config.json").read_text())
        wiring = {"data": 18, "pixels": 37, "color": "#d72946"}
        hardware = Hardware({"wiring": {"strip": wiring}}, config)
        now = 0
        clock = SimpleNamespace(ticks_ms=lambda: now, ticks_diff=lambda a, b: a - b, sleep_us=lambda _: None)
        with patch.dict(sys.modules, {"machine": hardware.machine(), "time": clock}):
            strip_type = runpy.run_path(str(HERE / "firmware/ws2815.py"))["WS2815"]
            button_type = runpy.run_path(str(HERE / "firmware/momentary_button.py"))["MomentaryButton"]
        strip = strip_type(wiring, config["strip"])
        settings = config["button"]
        button = button_type(settings["gpio"], settings, strip.toggle_pause)

        def click():
            nonlocal now
            for level in (0, 1):
                button.pin.drive(level)
                now += settings["debounceMilliseconds"]
                button.timer.callback(button.timer)

        self.assertEqual(hardware.strip["color"], wiring["color"])
        click()
        self.assertEqual(hardware.strip["color"], "#000000")
        updated = "#23aef1"
        strip.set_color(updated)
        paused = hardware.strip["color"]
        click()
        self.assertEqual((paused, hardware.strip["color"]), ("#000000", updated))
        self.assertEqual(strip.state(), hardware.strip)
