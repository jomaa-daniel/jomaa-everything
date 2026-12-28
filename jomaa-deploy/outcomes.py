"""Serialized deployment outcomes and the phases that own their transitions."""
from enum import IntEnum, StrEnum


class Phase(IntEnum):
    CHECKS = 0
    SERVICES = 1
    SITES = 2
    COMMANDS = 4


class Status(StrEnum):
    DEPLOYED = "deployed"
    UNCHANGED = "unchanged"
    REMOVED = "removed"
    INELIGIBLE = "ineligible"
    FAILED = "failed"
    UNRESTORED = "failed-unrestored"


SUCCESS = (Status.DEPLOYED, Status.UNCHANGED, Status.REMOVED)


class ReleaseStatus(StrEnum):
    DEPLOYED = "deployed"
    PARTIAL = "partial"
    OLDER = "older-revision-ignored"
