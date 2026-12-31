import { Rejection } from "../rejection.js";
import type { Grant, Scope } from "../accounts.js";
import { assignedByAccount } from "./protocol.js";
import type { NodeCatalog, NodeConfig } from "../nodes.js";

export class NodeError extends Rejection {}

function allowed(home: NodeConfig, grants: Grant[] | null, scope: Scope) {
  return (
    home.enabled &&
    home.scopes.includes(scope) &&
    (grants === null || grants.some((grant) => grant.node === home.id && grant.scopes.includes(scope)))
  );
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
    return assignedByAccount(this.config.routing, scope);
  }
  available(grants: Grant[] | null) {
    return this.config.nodes.flatMap((home) => {
      if (!home.enabled) return [];
      const scopes = home.scopes.filter((scope) => allowed(home, grants, scope));
      if (grants && !scopes.length) return [];
      return [{ id: home.id, name: home.name, scopes }];
    });
  }
  permits(grants: Grant[] | null, scope: Scope, target?: NodeConfig) {
    return this.config.nodes.some((home) => (!target || target.id === home.id) && allowed(home, grants, scope));
  }
  target(grants: Grant[] | null, scope: Scope, requested: string | null): NodeConfig {
    const assigned = this.assignedByAccount(scope);
    const eligible = this.config.nodes.filter((home) => allowed(home, grants, scope));
    if (assigned && grants) {
      if (requested !== null) throw new NodeError(400, "This capability uses the account's assigned home");
      const [only] = eligible;
      if (!only || eligible.length !== 1)
        throw new NodeError(
          403,
          "This account needs one assigned home for this capability. Ask the hub owner to set it.",
        );
      return only;
    }
    const id = requested ?? (assigned ? this.config.defaultNode : eligible[0]?.id);
    const chosen = eligible.find((home) => home.id === id);
    if (!chosen) throw new NodeError(403, "Your account does not have access to this capability on this node.");
    return chosen;
  }
  validateGrants(grants: Grant[]) {
    const unclaimed = new Map(this.config.nodes.filter((n) => n.enabled).map((home) => [home.id, home]));
    const assigned = new Set<Scope>();
    for (const { node, scopes } of grants) {
      const home = unclaimed.get(node);
      if (!home || !scopes.every((scope) => home.scopes.includes(scope)))
        throw new NodeError(400, "Grants must name unique enabled nodes and their allowed capabilities");
      unclaimed.delete(node);
      for (const scope of scopes) {
        if (!this.assignedByAccount(scope)) continue;
        if (assigned.has(scope)) throw new NodeError(400, "Assign only one node to each account-routed capability");
        assigned.add(scope);
      }
    }
  }
  publicRequest(method: string, path: string) {
    return this.local.publicRoutes.some(([verb, route]) => verb === method && route === path);
  }
}
