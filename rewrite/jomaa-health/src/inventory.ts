import { list, object, text } from "./json.ts";

export const Service = { Hub: "hub", Tunnel: "ssh" } as const;

/** A public route of a deployed service. */
export interface Route {
  hostname: string;
  service: string;
  path: string | null;
  probes: string[] | null;
}

/** A service's health check: its URL and the JSON fields its answer must contain. */
export interface Health {
  url: string;
  json: Record<string, unknown>;
}

/** An enabled node from the shared catalog and the health check it answers on its hostname, if any. */
export interface Node {
  id: string;
  name: string;
  hostname: string;
  health: Health | null;
}

/** The live services, routes and enabled nodes that jomaa-deploy writes to inventory.json before deploying the Worker. */
export interface Inventory {
  webhook: string;
  services: Map<string, Health | null>;
  routes: Route[];
  nodes: Node[];
}

/** Validates the inventory written by jomaa-deploy. */
export function parseInventory(value: unknown): Inventory {
  const fields = object(value, "inventory");
  const services = new Map<string, Health | null>();
  for (const [name, entry] of Object.entries(object(fields["services"], "services"))) {
    services.set(name, parseHealth(object(entry, `service ${name}`)["health"], name));
  }
  const routes = list(fields["routes"], "routes").map((entry): Route => {
    const route = object(entry, "route");
    const hostname = text(route["hostname"], "route hostname");
    const probes =
      route["probes"] === null ? null : list(route["probes"], `${hostname} probes`).map((p) => text(p, "probe"));
    return {
      hostname,
      service: text(route["service"], `${hostname} service`),
      path: route["path"] === null ? null : text(route["path"], `${hostname} path`),
      probes,
    };
  });
  const nodes = list(fields["nodes"], "nodes").map((entry): Node => {
    const node = object(entry, "node");
    const id = text(node["id"], "node id");
    return {
      id,
      name: text(node["name"], `node ${id} name`),
      hostname: text(node["hostname"], `node ${id} hostname`),
      health: parseHealth(node["health"], `node ${id}`),
    };
  });
  return { webhook: text(fields["webhook"], "webhook"), services, routes, nodes };
}

function parseHealth(value: unknown, what: string): Health | null {
  if (value === null) return null;
  const check = object(value, `${what} health`);
  return { url: text(check["url"], `${what} health url`), json: object(check["json"], `${what} health json`) };
}
