"""Supported image functions and the validated dependency graph from config.json."""
from enum import Enum
from itertools import combinations
import json
from pathlib import Path
import sys

CONFIG_FILE = Path(__file__).with_name("config.json")


class ImageError(ValueError):
    """A failure safe for the operator to read."""


ROOT = CONFIG_FILE.resolve().parent.parent
DEFAULTS = json.loads(CONFIG_FILE.read_text())


def import_bench(config):
    scripts = Path(config["benchScripts"])
    if scripts.is_absolute() or ".." in scripts.parts or not scripts.parts:
        raise ImageError("Invalid imaging path: benchScripts")
    directory = str(ROOT / scripts)
    if directory not in sys.path:
        sys.path.insert(0, directory)


import_bench(DEFAULTS)
from pico_board import Radio


class Feature(Enum):
    HEALTH = "health"
    WIFI = "wifi"
    TEMPERATURE = "temperature"
    CAPTURE = "i2c"
    FAN = "fan"
    SENSOR = "mcp9808"
    ENCODER = "encoder"
    STRIP = "ws2815"
    BUTTON = "button"


class FeatureCatalog:
    def __init__(self, definitions):
        if not isinstance(definitions, list) or len(definitions) != len(Feature):
            raise ImageError("Invalid image feature catalog")
        self._definitions = {}
        for row in definitions:
            if not isinstance(row, dict):
                raise ImageError("Invalid image feature definition")
            try:
                feature = Feature(row["id"])
            except (KeyError, ValueError):
                raise ImageError("Unsupported image feature catalog") from None
            fields = {"id", "requires", "label", "description", "default"}
            if feature is Feature.BUTTON:
                fields.add("requiresAny")
            if (feature in self._definitions or set(row) != fields or type(row["default"]) is not bool
                    or any(not isinstance(row[k], str) or not row[k] for k in ("label", "description"))):
                raise ImageError("Invalid image feature definition")
            required = self._decode(row["requires"])
            alternatives = self._decode(row.get("requiresAny", []))
            if feature in required or feature in alternatives:
                raise ImageError("Invalid image feature dependency")
            self._definitions[feature] = (required, alternatives, row["label"])

    @staticmethod
    def _decode(values):
        if not isinstance(values, list) or any(not isinstance(item, str) for item in values):
            raise ImageError("Invalid image feature list")
        try:
            selected = frozenset(Feature(item) for item in values)
        except ValueError:
            raise ImageError("Select at least one supported feature without duplicates") from None
        if len(selected) != len(values):
            raise ImageError("Select at least one supported feature without duplicates")
        return selected

    def requires(self, feature):
        return self._definitions[feature][0]

    def alternatives(self, feature):
        return self._definitions[feature][1]

    def check(self, configured):
        for feature in self._definitions:
            if (self.requires(feature) != configured.requires(feature) or
                self.alternatives(feature) != configured.alternatives(feature)):
                raise ImageError("Invalid image feature definition")

    def _problem(self, selected):
        if not selected:
            return "Select at least one supported feature without duplicates"
        for feature, (required, alternatives, label) in self._definitions.items():
            if feature not in selected:
                continue
            if not required.issubset(selected):
                return "Select the required features for " + label
            if alternatives and alternatives.isdisjoint(selected):
                return "Select an output for " + label
        return None

    def choices(self):
        for size in range(len(self._definitions), 0, -1):
            for selected in combinations(self._definitions, size):
                if self._problem(selected) is None:
                    yield selected

    def selection(self, values):
        selected = self._decode(values)
        problem = self._problem(selected)
        if problem:
            raise ImageError(problem)
        return [feature.value for feature in self._definitions if feature in selected]

    def installed(self, values):
        selected = self._decode(values)
        return [feature.value for feature in self._definitions if feature in selected]


CATALOG = FeatureCatalog(DEFAULTS["features"])
FEATURE_DEPENDENCIES = {row["id"]: row["requires"].copy() for row in DEFAULTS["features"]}
