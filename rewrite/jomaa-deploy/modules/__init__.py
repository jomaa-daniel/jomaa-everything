"""Public declaration types and loaders for persisted module kinds."""
from modules.base import Module
from modules.command import Command
from modules.declarations import VERIFY_JOB
from modules.external import External
from modules.runtime import Context, DeployError
from modules.service import Service
from modules.site import StaticSite


class Checks(Module):
    """Checks only; nothing is deployed."""

    kind = "Checks"


KINDS: dict[str, type[Module]] = {cls.kind: cls for cls in (Checks, External, Service, StaticSite, Command)}

__all__ = ["KINDS", "VERIFY_JOB", "Checks", "Command", "Context", "DeployError", "External", "Module", "Service",
           "StaticSite"]
