import config from "../config.json" with { type: "json" };
import { Service, type Inventory } from "./inventory.ts";
import { list, object, text } from "./json.ts";
import {
  CheckError,
  check,
  execute,
  executeAll,
  expectStatus,
  observe,
  readJSON,
  type Check,
  type Probe,
  type Reading,
} from "./probe.ts";
import { Status, type Result } from "./report.ts";

const group = "Hub API";
const api = {
  login: "/api/login",
  logout: "/api/logout",
  targets: "/api/targets",
  manage: "/api/manage",
  reporters: "/api/devices",
  nodes: "/api/matter/nodes",
  discover: "/api/matter/discover",
} as const;
const Reporter = { Revoked: "revoked", Pending: "pending", Online: "online" } as const;
const roomKind = "room";

type Body = Record<string, unknown>;
interface Target {
  id: string;
  name: string;
}

function selections(body: Body): Reading<Target[]> {
  const targets = list(body["targets"], "targets");
  const rooms: Target[] = [];
  const devices: Target[] = [];
  const members = new Set<string>();
  for (const raw of targets) {
    const fields = object(raw, "target");
    const target = { id: text(fields["id"], "target id"), name: text(fields["name"], "target name") };
    if (fields["kind"] !== roomKind) {
      devices.push(target);
      continue;
    }
    rooms.push(target);
    for (const id of list(fields["members"], "room members")) members.add(text(id, "room member"));
  }
  return {
    detail: `${targets.length} targets, ${rooms.length} rooms`,
    value: [...rooms, ...devices.filter((device) => !members.has(device.id))],
  };
}

function state(body: Body) {
  const answered = Object.keys(object(body["devices"], "devices")).length;
  const failed = Object.keys(object(body["failed"], "failed")).length;
  const summary = `${answered} of ${answered + failed} devices answering`;
  if (failed) throw new CheckError(summary, answered ? Status.Degraded : Status.Failed);
  return summary;
}

function management(body: Body) {
  const devices = list(body["devices"], "devices");
  const groups = list(body["groups"], "groups");
  return `${devices.length} devices, ${groups.length} groups`;
}

function reporters(body: Body) {
  const statuses = list(body["devices"], "devices").map((device) => object(device, "device")["status"]);
  const active = statuses.filter((status) => status !== Reporter.Revoked && status !== Reporter.Pending);
  const online = active.filter((status) => status === Reporter.Online).length;
  const summary = `${online} of ${active.length} reporters online`;
  if (online < active.length) throw new CheckError(summary, Status.Degraded);
  return summary;
}

function matterNodes(body: Body) {
  const nodes = list(body["nodes"], "nodes");
  const available = nodes.filter((node) => object(node, "node")["available"] === true).length;
  const summary = `${available} of ${nodes.length} nodes available`;
  if (available < nodes.length) throw new CheckError(summary, Status.Degraded);
  return summary;
}

function discovery(body: Body) {
  return `scan finished, ${list(body["devices"], "devices").length} devices advertising`;
}

function login(probe: Probe, url: string) {
  return observe({ group, name: "Sign in", url }, probe.now, async (signal) => {
    if (!probe.password) throw new CheckError("HUB_PASSWORD is not configured for the health page");
    const res = await probe.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: probe.password }),
      redirect: "manual",
      signal,
    });
    expectStatus(res, 200);
    const token = text((await readJSON(res, "sign-in"))["token"], "session token");
    if (!token) throw new CheckError("missing session token");
    return { detail: "administrator session issued", value: new HubSession(probe, token) };
  });
}

class HubSession {
  readonly #probe: Pick<Probe, "fetch" | "now">;
  readonly #authorization: string;

  constructor(probe: Probe, token: string) {
    this.#probe = probe;
    this.#authorization = `Bearer ${token}`;
  }

  async #request(url: string, signal: AbortSignal, name: string, method: "GET" | "POST" = "GET") {
    const res = await this.#probe.fetch(url, {
      method,
      headers: { Authorization: this.#authorization },
      redirect: "manual",
      signal,
    });
    expectStatus(res, 200);
    return readJSON(res, name);
  }

  targets(url: string) {
    return observe({ group, name: "Targets", url }, this.#probe.now, async (signal) =>
      selections(await this.#request(url, signal, "targets")),
    );
  }

  read(name: string, url: string, summarize: (body: Body) => string, timeoutMs?: number): Check {
    return check(group, name, url, async (signal) => summarize(await this.#request(url, signal, name)), timeoutMs);
  }

  logout(url: string) {
    return execute(
      check(group, "Sign out", url, async (signal) => {
        const body = await this.#request(url, signal, "sign-out", "POST");
        if (body["ok"] !== true) throw new CheckError("sign-out did not answer ok");
        return "session cookie cleared";
      }),
      this.#probe.now,
    );
  }
}

function reads(session: HubSession, site: string, hub: string, targets: Target[]) {
  return [
    ...targets.map(({ id, name }) =>
      session.read(`State: ${name}`, `${site}${api.targets}/${encodeURIComponent(id)}/state`, state),
    ),
    session.read("Device management", site + api.manage, management),
    session.read("Health reporters", site + api.reporters, reporters),
    session.read("Matter nodes", hub + api.nodes, matterNodes),
    session.read("Matter discovery", site + api.discover, discovery, config.discoveryTimeoutSeconds * 1000),
  ];
}

export async function apiChecks(probe: Probe, inventory: Inventory): Promise<Result[]> {
  const routes = inventory.routes.filter((route) => route.service === Service.Hub);
  const path = routes.find((route) => route.path !== null);
  const host = routes.find((route) => route.path === null);
  if (!path || !host) {
    const detail = "the inventory needs a hub path route and a hub whole-host route";
    return [{ group, name: "Hub routes", url: "", status: Status.Failed, detail, ms: 0 }];
  }
  const site = `https://${path.hostname}`;
  const hub = `https://${host.hostname}`;
  const signedIn = await login(probe, site + api.login);
  const results = [signedIn.result];
  if (!signedIn.ok) return results;

  const session = signedIn.value;
  try {
    const targets = await session.targets(site + api.targets);
    results.push(targets.result);
    const plan = reads(session, site, hub, targets.ok ? targets.value : []);
    results.push(...(await executeAll(plan, probe.now)));
  } finally {
    results.push(await session.logout(site + api.logout));
  }
  return results;
}
