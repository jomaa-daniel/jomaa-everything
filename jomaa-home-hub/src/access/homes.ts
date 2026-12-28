import type { Grant, Scope } from "../accounts.js";
import { Routing, type NodeCatalog, type NodeConfig } from "../nodes.js";
import type { IncomingMessage } from "node:http";

export class NodeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface Reachable {
  home: NodeConfig;
  permitted: Scope[];
}

/** Keep node policy and account grants in one intersection, including when grants change mid-session. */
export class Homes {
  readonly local: NodeConfig;
  constructor(
    readonly config: NodeCatalog,
    node: string,
  ) {
    const entry = config.nodes.find(({ id }) => node === id);
    if (!entry) throw new Error(`unknown node: ${node}`);
    this.local = entry;
  }
  assignedByAccount(scope: Scope) {
    return this.config.routing[scope] === Routing.Account;
  }
  #visible(grants: Grant[] | null) {
    const result: Reachable[] = [];
    for (const home of this.config.nodes) {
      if (!home.enabled) continue;
      const permitted =
        grants === null
          ? [...home.scopes]
          : home.scopes.filter((scope) =>
              grants.some((grant) => grant.node === home.id && grant.scopes.includes(scope)),
            );
      if (grants === null || permitted.length) result.push({ home, permitted });
    }
    return result;
  }
  available(grants: Grant[] | null, scope?: Scope) {
    const result: { id: string; name: string; scopes: Scope[] }[] = [];
    for (const { home, permitted } of this.#visible(grants)) {
      if (grants !== null && scope && !permitted.includes(scope)) continue;
      result.push({ id: home.id, name: home.name, scopes: permitted });
    }
    return result;
  }
  target(grants: Grant[] | null, scope: Scope, requested: string | null): NodeConfig {
    const eligible = this.#visible(grants).filter(({ permitted }) => permitted.includes(scope));
    if (grants && this.assignedByAccount(scope)) {
      if (requested !== null) throw new NodeError(400, "This capability uses the account's assigned home");
      const [first, ...others] = eligible;
      if (!first || others.length)
        throw new NodeError(
          403,
          "This account needs one assigned home for this capability. Ask the hub owner to set it.",
        );
      return first.home;
    }
    const selected = requested ?? (this.assignedByAccount(scope) ? this.config.defaultNode : eligible[0]?.home.id);
    const match = eligible.find(({ home }) => home.id === selected);
    if (!match) throw new NodeError(403, "Your account does not have access to this capability on this node.");
    return match.home;
  }
  validateGrants(grants: Grant[]) {
    const unclaimed = new Map(this.config.nodes.filter((n) => n.enabled).map((home) => [home.id, home]));
    const assigned = new Set<Scope>();
    for (const { node, scopes } of grants) {
      const home = unclaimed.get(node);
      if (!home || !scopes.every((scope) => home.scopes.includes(scope)))
        throw new NodeError(400, "Grants must name unique enabled nodes and their allowed capabilities");
      unclaimed.delete(node);
      for (const scope of scopes.filter((scope) => this.assignedByAccount(scope))) {
        if (assigned.has(scope)) throw new NodeError(400, "Assign only one node to each account-routed capability");
        assigned.add(scope);
      }
    }
  }
  publicRequest({ url, method }: IncomingMessage) {
    const resource = new URL(url ?? "/", "http://hub");
    return this.local.publicRoutes.some(([verb, path]) => verb === method && path === resource.pathname);
  }
}
