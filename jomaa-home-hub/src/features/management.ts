import type { Log } from "../log.js";
import { updateLayout, type LayoutRequests } from "../http/layout.js";
import { Capability, type Router } from "../http/router.js";

export function managementRoutes(router: Router, layout: LayoutRequests, log: Log) {
  const inventory = router.json(Capability.Manage, "/api/manage");
  inventory.get("", () => layout.catalog.management());
  inventory.post("", ({ req }) => updateLayout(req, layout, log));
}
