"""External origins are routed independently of user services."""
from modules.base import Module
from modules.declarations import declared_routes, local_url, routes


class External(Module):
    """An origin provisioned outside deployment, published through routes."""

    kind = "External"
    keys = (*Module.keys, "origin", "routes")

    def validate(self) -> None:
        super().validate()
        local_url(self.declaration["origin"], ("http", "https", "ssh", "tcp"))
        routes(self.declaration["routes"])

    @property
    def origin(self) -> str:
        return self.declaration["origin"]

    def routes(self) -> list[dict]:
        return declared_routes(self.declaration, self.origin)

    def collect_services(self, services: dict) -> None:
        services[self.name] = {"origin": self.origin, "health": None}
