import type { Grant, Scope } from "../accounts.js";
import type { NodeConfig, NodeCatalog } from "../nodes.js";
import type { IncomingMessage } from "node:http";
export class NodeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class Homes {
  readonly local: NodeConfig;
  constructor(
    readonly config: NodeCatalog,
    node: string,
  ) {
    const local = config.nodes.find((item) => item.id === node);
    if (!local) throw new Error(`unknown node: ${node}`);
    this.local = local;
  }
  available(grants: Grant[] | null, scope?: Scope): { id: string; name: string; scopes: Scope[] }[] {
    return this.config.nodes
      .filter((node) => node.enabled)
      .map((node) => ({
        id: node.id,
        name: node.name,
        scopes: node.scopes.filter(
          (capability) =>
            grants === null || grants.some((grant) => grant.node === node.id && grant.scopes.includes(capability)),
        ),
      }))
      .filter((node) => grants === null || (scope ? node.scopes.includes(scope) : node.scopes.length > 0));
  }

  target(grants: Grant[] | null, scope: Scope, requested: string | null): NodeConfig {
    let id: string | undefined;
    if (this.config.routing[scope] === "account") {
      if (grants === null) {
        id = requested ?? this.config.defaultNode;
      } else {
        if (requested !== null) throw new NodeError(400, "This capability uses the account's assigned home");
        const assigned = this.available(grants, scope);
        if (assigned.length !== 1)
          throw new NodeError(
            403,
            "This account needs one assigned home for this capability. Ask the hub owner to set it.",
          );
        id = assigned[0]?.id;
      }
    } else {
      id = requested ?? this.available(grants, scope)[0]?.id;
    }
    const node = this.config.nodes.find((candidate) => candidate.id === id);
    if (
      !node ||
      !node.enabled ||
      !node.scopes.includes(scope) ||
      (grants !== null && !grants.some((grant) => grant.node === id && grant.scopes.includes(scope)))
    )
      throw new NodeError(403, "Your account does not have access to this capability on this node.");
    return node;
  }

  validateGrants(grants: Grant[]): void {
    const seen = new Set<string>();
    const assignments = new Set<Scope>();
    for (const grant of grants) {
      const node = this.config.nodes.find((candidate) => candidate.id === grant.node);
      if (!node || !node.enabled || seen.has(grant.node) || grant.scopes.some((scope) => !node.scopes.includes(scope)))
        throw new NodeError(400, "Grants must name unique enabled nodes and their allowed capabilities");
      seen.add(grant.node);
      for (const scope of grant.scopes) {
        if (this.config.routing[scope] !== "account") continue;
        if (assignments.has(scope)) throw new NodeError(400, "Assign only one node to each account-routed capability");
        assignments.add(scope);
      }
    }
  }

  publicRequest(req: IncomingMessage): boolean {
    const path = new URL(req.url ?? "/", "http://hub").pathname;
    return this.local.publicRoutes.some(([method, route]) => method === req.method && route === path);
  }
}
