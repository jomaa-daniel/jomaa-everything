"""The hub publishes its production routes and a dedicated preview host."""
from modules import Service
from modules.declarations import hostname


class Hub(Service):
    keys = (*Service.keys, "previewHostname")

    def validate(self):
        super().validate()
        preview = hostname(self.declaration["previewHostname"])
        if any(route["hostname"] == preview for route in self.declaration["routes"]):
            raise ValueError("previewHostname must be separate from production")

    def routes(self):
        routes = super().routes()
        return routes + [{**route, "hostname": self.declaration["previewHostname"]}
                         for route in routes if "path" in route]
