"""Hardware capabilities and the header assignments shipped with each image."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import diagrams
import images
import pinout


def header(document):
    table = ElementTree.fromstring(document[document.index("<tbody>"):document.index("</tbody>") + len("</tbody>")])
    pins = {}
    for row in table:
        left, name, number, _, other, label, right = [cell.text for cell in row]
        pins[int(number)] = name, left
        pins[int(other)] = label, right
    return pins


class PinoutTests(unittest.TestCase):
    def test_readme_diagrams_are_current(self):
        sheets, preview, table = diagrams.documents()
        expected = diagrams.preview_document(sheets, preview)
        self.assertTrue(diagrams.PREVIEW.read_text(encoding="utf-8") == expected,
                        "Refresh the README diagrams with python3 jomaa-images/diagrams.py")
        for path in diagrams.READMES:
            markdown = path.read_text(encoding="utf-8")
            self.assertEqual(markdown, diagrams.with_pin_table(markdown, table),
                             f"Refresh {path} with python3 jomaa-images/diagrams.py")

    def test_readme_uses_the_selected_bus_and_physical_header_positions(self):
        table = diagrams.pin_table({"buses": [{"id": 0, "sda": 8, "scl": 17}]},
                                   {"gpio": 22, "tachGpio": 14})
        self.assertIn("| I²C0 | **GP8** (pin 11) | **GP17** (pin 22) |", table)
        self.assertIn("PWM output to driver on **GP22** (pin 29)", table)
        self.assertIn("tach input on **GP14** (pin 19)", table)

    def test_every_image_function_has_a_pinout_policy(self):
        self.assertEqual(set(images.FEATURE_DEPENDENCIES), {"wifi", "i2c", "fan", "health", "temperature", "mcp9808", "encoder", "ws2815", "button"},
                         "Cover each new function's header use or internal wiring in the image diagram")

    def test_hardware_functions_do_not_depend_on_an_image(self):
        pins = header(pinout.render())
        self.assertEqual(sorted(pins), list(range(1, 41)))
        self.assertEqual(pins[1], ("GP0", "To Wi-Fi chip · keep clear"))
        self.assertEqual(pins[2], ("GP1", "From Wi-Fi chip · keep clear"))
        self.assertEqual(pins[40][0], "VBUS")
        self.assertEqual(pins[20][0], "GP15")
        self.assertEqual(pins[21][0], "GP16")
        self.assertIn("UART1 TX", pins[11][1])
        self.assertIn("I²C0 SDA", pins[34][1])
        self.assertIn("ADC2", pins[34][1])
        self.assertNotIn("Fan", pinout.render())

    def test_prepared_sheet_tracks_image_files_and_omits_private_values(self):
        config = images.load_config()
        config["fan"]["gpio"] = 22
        request = {"features": ["i2c", "wifi", "fan", "health"],
                   "wifi": {"ssid": "private-network", "password": "private-password", "transport": "esp8285"}}
        _, setup = images.helpers(config)
        module = setup.provisioner()
        settings = json.loads(module.STREAM_SETTINGS.read_text())
        settings["buses"] = [{"id": 0, "sda": 8, "scl": 17, "registers": {}}]
        with tempfile.TemporaryDirectory() as directory, patch.object(setup, "provisioner", return_value=module):
            module.STREAM_SETTINGS = Path(directory) / "stream.json"
            module.STREAM_SETTINGS.write_text(json.dumps(settings))
            output = Path(directory) / "prepared"
            images.prepare(output, request, config, {"token": "private-token"})
            sheet = (output / "pinout.html").read_text()
            self.assertNotIn("private-", sheet)
            pins = header(sheet)
            self.assertEqual(pins[11], ("GP8", "I²C0 · sensor data (SDA)"))
            self.assertEqual(pins[22], ("GP17", "I²C0 · sensor clock (SCL)"))
            self.assertEqual(pins[29], ("GP22", "Fan speed · PWM to driver"))
            self.assertIn("UART0 TX", pins[1][1])
            self.assertEqual(pins[6][1], "Unassigned")
            self.assertEqual(pins[20][1], "Unassigned")
            self.assertNotIn("<script>", sheet)

    def test_radio_and_feature_selection(self):
        config = images.load_config()
        runtime = json.loads(images.helpers(config)[1].provisioner().STREAM_SETTINGS.read_text())
        native = header(pinout.render(config, runtime, ["wifi"], "native"))
        self.assertEqual(native[1][1], "Unassigned")
        self.assertEqual(native[2][1], "Unassigned")
        for transport in ("native", "esp8285"):
            pins = header(pinout.render(config, runtime, ["wifi", "health", "i2c", "fan"], transport))
            self.assertEqual(pins[19], ("GP14", "Fan tach · 3.3 V input"))
            self.assertEqual(pins[20], ("GP15", "Fan speed · PWM to driver"))
            self.assertFalse(any("Conflict" in label for _, label in pins.values()))
        idle = header(pinout.render(config, None, ["temperature"], "esp8285"))
        self.assertIn("keep clear", idle[2][1])
        self.assertEqual(idle[9][1], "Unassigned")
        self.assertEqual(idle[20][1], "Unassigned")
        runtime["espUart"]["tx"] = 12
        changed = header(pinout.render(config, runtime, ["wifi"], "esp8285"))
        self.assertIn("mismatch", changed[16][1])
        self.assertIn("keep clear", changed[1][1])

    def test_preview_shows_conflicts_and_escapes_labels(self):
        config = images.load_config()
        runtime = json.loads(images.helpers(config)[1].provisioner().STREAM_SETTINGS.read_text())
        config["fan"]["gpio"] = runtime["buses"][0]["sda"]
        config["features"][0]["label"] = "</script><script>bad()"
        preview = pinout.render(config, runtime)
        self.assertIn("Conflict", preview)
        self.assertNotIn("<script>bad()", preview)
        self.assertIn("native Wi-Fi", preview)
