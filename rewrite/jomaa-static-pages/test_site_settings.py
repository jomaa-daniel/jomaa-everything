"""Check the documented settings consumed by the static server and portfolio."""
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent


class SiteSettingsTest(unittest.TestCase):
    def test_settings_are_documented_positive_integers(self):
        for path, key in (("cache.json", "maxAgeSeconds"), ("sarah.jomaa.org/gallery.json", "swipeDistancePixels")):
            with self.subTest(path=path):
                values = json.loads((ROOT / path).read_text())
                self.assertEqual(set(values), {key})
                self.assertIs(type(values[key]), int)
                self.assertGreater(values[key], 0)
                self.assertIn(f"`{key}`", (ROOT / Path(path).with_suffix(".md").name).read_text())
