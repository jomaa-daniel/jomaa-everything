from pathlib import Path
import unittest

from hub_client import CLIENT, HUB_DIR


class ClientSettings(unittest.TestCase):
    def test_documented_and_bounded(self):
        doc = (HUB_DIR / "config/client.md").read_text()
        for key, value in CLIENT.items():
            self.assertIn(f"`{key}`", doc)
            if key.endswith("Seconds"):
                self.assertGreater(value, 0)
            else:
                self.assertFalse(Path(value).is_absolute())
                self.assertNotIn("..", Path(value).parts)
        self.assertLess(CLIENT["activationPollSeconds"], CLIENT["activationSeconds"])
