"""Validate each structured agent response against the schema for that role."""
from __future__ import annotations

import json
from pathlib import Path

SCHEMAS = Path(__file__).resolve().parent / "schemas"
TYPES = {"object": dict, "array": list, "string": str, "boolean": bool, "integer": int, "number": (int, float)}


def schema(role: str) -> dict:
    return json.loads((SCHEMAS / f"{role}.json").read_text())


def schema_errors(value: object, spec: dict, where: str = "$") -> list[str]:
    errors = []
    expected = spec.get("type")
    if expected and (not isinstance(value, TYPES[expected]) or (expected != "boolean" and isinstance(value, bool))):
        return [f"{where} is not of type {expected}"]
    if "const" in spec and value != spec["const"]:
        errors.append(f"{where} is not {spec['const']!r}")
    if "enum" in spec and value not in spec["enum"]:
        errors.append(f"{where} is not one of {spec['enum']}")
    if isinstance(value, str) and len(value) < spec.get("minLength", 0):
        errors.append(f"{where} is shorter than {spec['minLength']}")
    if isinstance(value, dict):
        properties = spec.get("properties", {})
        errors += [f"{where}.{key} is missing" for key in spec.get("required", []) if key not in value]
        if spec.get("additionalProperties") is False:
            errors += [f"{where}.{key} is not allowed" for key in value if key not in properties]
        for key, item in value.items():
            if key in properties:
                errors += schema_errors(item, properties[key], f"{where}.{key}")
    if isinstance(value, list) and "items" in spec:
        for index, item in enumerate(value):
            errors += schema_errors(item, spec["items"], f"{where}[{index}]")
    return errors
