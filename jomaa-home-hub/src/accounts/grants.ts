import type { DatabaseSync, StatementSync } from "node:sqlite";
import { isScope, scopes, type Grant, type Scope } from "./access.js";

export class Grants {
  static forAccounts(db: DatabaseSync) {
    return new Grants(
      db.prepare("SELECT node,scope FROM account_grants WHERE username=? ORDER BY node"),
      db.prepare("DELETE FROM account_grants WHERE username=?"),
      db.prepare("INSERT INTO account_grants VALUES (?,?,?)"),
    );
  }
  static forInvites(db: DatabaseSync) {
    return new Grants(
      db.prepare("SELECT node,scope FROM invite_grants WHERE id=? ORDER BY node"),
      db.prepare("DELETE FROM invite_grants WHERE id=?"),
      db.prepare("INSERT INTO invite_grants VALUES (?,?,?)"),
    );
  }
  private constructor(
    private readonly list: StatementSync,
    private readonly clear: StatementSync,
    private readonly add: StatementSync,
  ) {}
  read(id: string): Grant[] {
    const nodes = new Map<string, Set<Scope>>();
    for (const row of this.list.all(id)) {
      const node = row["node"],
        scope = row["scope"];
      if (typeof node !== "string" || !isScope(scope)) throw new Error("Invalid stored access grant");
      const granted = nodes.get(node) ?? new Set<Scope>();
      granted.add(scope);
      nodes.set(node, granted);
    }
    return [...nodes].map(([node, granted]) => ({
      node,
      scopes: scopes.map((s) => s.id).filter((scope) => granted.has(scope)),
    }));
  }
  replace(id: string, grants: readonly Grant[]) {
    this.clear.run(id);
    for (const grant of grants) for (const scope of new Set(grant.scopes)) this.add.run(id, grant.node, scope);
  }
}
