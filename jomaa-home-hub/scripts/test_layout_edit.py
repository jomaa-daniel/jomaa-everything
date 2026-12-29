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

    def test_assignment_checks_the_whole_selection_under_the_lock(self):
        light = self.room["members"][0]
        change = {"action": "assign", "nodeId": None, "endpoints": [], "name": "Light",
                  "groupIds": [], "targetIds": [light]}
        for invalid in ({"targetIds": [light, "gone"]}, {"targetIds": light},
                        {"groupIds": ""}, {"nodeId": 1}, {"action": "group.assign"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                apply(self.path, HUB_DIR, {**change, **invalid})
            self.assertEqual(self.path.read_bytes(), self.original)
        saved = apply(self.path, HUB_DIR, change)
        self.assertNotIn(light, saved["rooms"][0]["members"])
        self.assertEqual(json.loads(self.path.read_bytes()), saved)

    def test_cloud_edits_cannot_change_matter_targets(self):
        devices = json.loads(self.original)["devices"]
        matter = next(item for item in devices if item["driver"] == "matter")
        light = next(item for item in devices if item["driver"] == "govee")
        rename = {"action": "device.rename", "name": "Updated", "id": matter["id"]}
        assign = {"action": "assign", "nodeId": None, "endpoints": [], "name": "Light",
                  "groupIds": [], "targetIds": [matter["id"]]}
        for invalid in (rename, assign, {**assign, "targetIds": [light["id"], matter["id"]]}):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "Device not found"):
                apply(self.path, HUB_DIR, invalid)
            self.assertEqual(self.path.read_bytes(), self.original)
        saved = apply(self.path, HUB_DIR, {**rename, "id": light["id"]})
        self.assertIn({**light, "name": "Updated"}, saved["devices"])
        self.assertIn(matter, saved["devices"])
