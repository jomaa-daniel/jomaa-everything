import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("ui_review_agent", Path(__file__).with_name("ui-review-agent.py"))
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)


class VisualReviewTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.attachments = self.root / "attachments"
        self.attachments.mkdir()
        self.evidence = self.root / "evidence"
        self.challenge = self.root / "challenge"
        self.screens = ("lights-mobile", "devices-desktop", "secrets-mobile-dialog")
        for folder, screens in (
            (self.evidence / "before", self.screens),
            (self.evidence / "after", self.screens),
            (self.challenge, ("secrets-zoom-dialog",)),
        ):
            folder.mkdir(parents=True)
            names = [screen + ".png" for screen in screens]
            (folder / "manifest.json").write_text(json.dumps(names))
            for name in names:
                (folder / name).write_text(folder.name)
        self.catalog = agent.inspection_catalog(self.evidence, self.challenge)
        self.config = json.loads(agent.CONFIG.read_text())

    def test_agent_selects_evidence_and_can_request_changes(self):
        choices = [f"compare:{name}" for name in self.screens]
        challenge = "challenge:secrets-zoom-dialog"
        finding = {
            "evidence": challenge,
            "severity": "blocking",
            "issue": "The confirm action is clipped below the Secrets dialog.",
            "fix": "Keep dialog actions within the viewport at increased zoom.",
        }
        requests = [
            {"observations": {}, "inspect": choices[0]},
            {"observations": {choices[0]: "Switch and slider"}, "inspect": choices[1]},
            {"observations": {choices[1]: "Device list and tab bar"}, "inspect": choices[2]},
            {"observations": {choices[2]: "Password prompt"}, "inspect": challenge},
            {"observations": {challenge: "Confirm action clipped"}, "findings": [finding]},
        ]
        images_by_turn = []

        def turn(prompt, images, config, schema):
            images_by_turn.append([(path.name, path.read_text()) for path in images])
            action = requests.pop(0)
            self.assertIn("inspect" if requests else "findings", schema["properties"])
            self.assertNotIn("findings" if requests else "inspect", schema["properties"])
            return action

        result = agent.review(self.catalog, self.config, self.attachments, turn)
        self.assertEqual(result["verdict"], "changes_requested")
        self.assertEqual(result["findings"], [finding])
        self.assertEqual(len(result["trace"]), 5)
        self.assertEqual(images_by_turn[0], [])
        self.assertEqual(
            images_by_turn[1], [("before--lights-mobile.png", "before"), ("after--lights-mobile.png", "after")]
        )
        self.assertEqual(images_by_turn[4], [("challenge--secrets-zoom-dialog.png", "challenge")])

    def test_cannot_approve_without_inspecting(self):
        with self.assertRaisesRegex(ValueError, "required evidence"):
            agent.review(
                self.catalog, self.config, self.attachments, lambda *_: {"observations": {}, "findings": []}
            )

    def test_cannot_request_files_outside_evidence(self):
        with self.assertRaisesRegex(ValueError, "evidence catalog"):
            agent.review(
                self.catalog, self.config, self.attachments, lambda *_: {"observations": {}, "inspect": "../.env"}
            )

    def test_checks_same_page_dialogs_do_not_count_as_separate_surfaces(self):
        inspected = dict.fromkeys(
            ("compare:secrets-desktop", "compare:secrets-mobile", "compare:secrets-mobile-dialog",
             "challenge:secrets-zoom-dialog"), "Observation"
        )
        with self.assertRaisesRegex(ValueError, "required evidence"):
            agent.validate_findings([], inspected, self.config)

    def test_config_settings_are_documented(self):
        docs = agent.CONFIG.with_suffix(".md").read_text()
        self.assertEqual(set(self.config), set(agent.re.findall(r"^- \*\*(\w+)\*\*", docs, agent.re.M)))


if __name__ == "__main__":
    unittest.main()
