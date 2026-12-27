"""Check the documented SSH declaration using only local configuration."""
import unittest

import setup_server
from ssh_settings import CONFIG, DEPLOY, HERE, SetupError, listen_address


class SettingsTest(unittest.TestCase):
    def test_documents_each_setting(self):
        doc = (HERE / "config.md").read_text()
        for group, entries in CONFIG.items():
            self.assertIn(f"`{group}`", doc)
            for key in entries:
                self.assertIn(f"`{group}.{key}`", doc)

    def test_ssh_origin_uses_the_tunnel_declaration(self):
        self.assertEqual(setup_server.SERVICE, DEPLOY["origin"])
        with self.assertRaises(SetupError):
            listen_address(DEPLOY["origin"].replace(setup_server.LISTEN, "0.0.0.0"))
