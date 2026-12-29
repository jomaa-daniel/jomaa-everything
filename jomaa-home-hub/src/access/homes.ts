import { Rejection } from "../rejection.js";
import type { Grant, Scope } from "../accounts.js";
import { assignedByAccount } from "./protocol.js";
import type { NodeCatalog, NodeConfig } from "../nodes.js";

export class NodeError extends Rejection {}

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
  #visible(grants: Grant[] | null, scope?: Scope) {
    const result = [];
    for (const home of this.config.nodes) {
      if (!home.enabled) continue;
      const permitted =
        grants === null
          ? home.scopes
          : home.scopes.filter((capability) =>
              grants.some((grant) => grant.node === home.id && grant.scopes.includes(capability)),
            );
      if (scope ? !permitted.includes(scope) : grants !== null && !permitted.length) continue;
      result.push({ home, permitted });
    }
    return result;
  }
  available(grants: Grant[] | null) {
    return this.#visible(grants).map(({ home, permitted }) => ({
      id: home.id,
      name: home.name,
      scopes: [...permitted],
    }));
  }
  permits(grants: Grant[] | null, scope: Scope, target?: NodeConfig) {
    return this.#visible(grants, scope).some(({ home }) => !target || home.id === target.id);
  }
  target(grants: Grant[] | null, scope: Scope, requested: string | null): NodeConfig {
    const eligible = this.#visible(grants, scope);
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
  publicRequest(method: string, path: string) {
    return this.local.publicRoutes.some(([verb, route]) => verb === method && route === path);
  }
}
