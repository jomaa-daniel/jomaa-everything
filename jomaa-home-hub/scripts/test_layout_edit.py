"""The hub process and the interactive writer share a single layout transaction."""
import json
import tempfile
import unittest
from pathlib import Path

from assign_matter_group import apply
from hub_client import HUB_DIR, HubError
from light_layout import editing


class LayoutEditTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "config.json"
        self.original = (HUB_DIR / "config.example.json").read_bytes()
        self.path.write_bytes(self.original)
        self.room = json.loads(self.original)["rooms"][0]

    def test_editors_exclude_each_other_across_entry_points(self):
        with editing(HUB_DIR, self.path):
            with self.assertRaisesRegex(HubError, "another onboarding"):
                apply(self.path, HUB_DIR, {"action": "group.delete", "id": self.room["id"]})
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_rejected_changes_do_not_replace_the_file(self):
        with self.assertRaisesRegex(ValueError, "already exists"):
            apply(self.path, HUB_DIR, {"action": "group.create", "name": self.room["name"].swapcase()})
        with self.assertRaisesRegex(ValueError, "Unknown"):
            apply(self.path, HUB_DIR, {"action": None})
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_only_the_edited_room_and_parent_memberships_change(self):
        result = apply(self.path, HUB_DIR, {"action": "group.delete", "id": self.room["id"]})
        expected = json.loads(self.original)
        expected["rooms"].remove(self.room)
        for room in expected["rooms"]:
            room["members"] = [member for member in room["members"] if member != self.room["id"]]
        self.assertEqual(result, expected)
        self.assertEqual(json.loads(self.path.read_text()), expected)
