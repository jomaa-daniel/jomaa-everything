"""Load each component's declarations as a unit and isolate conflicting owners."""
from __future__ import annotations

import hashlib
import importlib.util
import sys
from pathlib import Path

from modules import DeployError, Module

ENTRY = "deploy_module.py"


def import_classes(root: Path, directory: str) -> list[type[Module]]:
    """Import <directory>/deploy_module.py and return the module classes it defines."""
    path = root / directory / ENTRY
    name = "deploy_module_" + hashlib.sha256(str(path).encode()).hexdigest()[:16]
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, path)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        try:
            spec.loader.exec_module(module)
        except BaseException:
            del sys.modules[name]
            raise
    return [cls for cls in Module.registry if cls.__module__ == name]


def declarations(root: Path, directory: str) -> list[Module]:
    classes = import_classes(root, directory)
    if not classes:
        raise DeployError(f"{ENTRY} defines no module class")
    found = []
    for cls in classes:
        module = cls.load(root, directory)
        found.extend((module, *module.children()))
    return found


def discover(root: Path) -> tuple[list[Module], dict[str, str]]:
    modules: list[Module] = []
    failures: dict[str, str] = {}
    for folder in sorted(root.iterdir()):
        if folder.name.startswith(".") or not (folder / ENTRY).is_file():
            continue
        try:
            modules.extend(declarations(root, folder.name))
        except (Exception, SystemExit) as error:
            failures[folder.name] = f"{type(error).__name__}: {error}"

    names: dict[str, list[str]] = {}
    for module in modules:
        names.setdefault(module.name, []).append(module.directory)
    for name, owners in names.items():
        if len(owners) > 1:
            failures.update(dict.fromkeys(owners, f"name {name} is declared more than once"))

    units: dict[str, list[str]] = {}
    for module in modules:
        if module.directory not in failures:
            module.collect_units(units)
    for unit, owners in units.items():
        if len(owners) > 1:
            failures.update(dict.fromkeys(owners, f"unit {unit} is declared more than once"))
    return [m for m in modules if m.directory not in failures], failures
