"""Discover the hostname directories owned by this static server."""
from modules import Service, StaticSite


class StaticPages(Service):
    """Publish each hostname as an independently recoverable site."""

    def children(self) -> list[StaticSite]:
        return StaticSite.discover(self)
