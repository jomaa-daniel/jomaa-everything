import type { DatabaseSync } from "node:sqlite";
import { ScopeId, isScope, scopes, type Grant, type Scope } from "./access.js";

enum Table {
  Accounts = "account_grants",
  Invites = "invite_grants",
}

export class Grants {
  static forAccounts(db: DatabaseSync) {
    return new Grants(db, Table.Accounts);
  }
  static forInvites(db: DatabaseSync) {
    return new Grants(db, Table.Invites);
  }
  static shareBoard(db: DatabaseSync, username: string, node: string) {
    db.prepare("INSERT INTO account_grants VALUES(?,?,?) ON CONFLICT DO NOTHING").run(username, node, ScopeId.Pico);
  }
  readonly #list;
  readonly #clear;
  readonly #add;
  private constructor(db: DatabaseSync, table: Table) {
    const key = table === Table.Accounts ? "username" : "id";
    this.#list = db.prepare(`SELECT node,scope FROM ${table} WHERE ${key}=? ORDER BY node`);
    this.#clear = db.prepare(`DELETE FROM ${table} WHERE ${key}=?`);
    this.#add = db.prepare(`INSERT INTO ${table} VALUES(?,?,?)`);
  }
  read(id: string): Grant[] {
    const byNode = new Map<string, Set<Scope>>();
    for (const { node, scope } of this.#list.all(id)) {
      if (typeof node !== "string" || !isScope(scope)) throw new Error("Invalid stored access grant");
      const allowed = byNode.get(node) ?? new Set<Scope>();
      byNode.set(node, allowed.add(scope));
    }
    return Array.from(byNode, ([node, allowed]) => ({
      node,
      scopes: scopes.flatMap(({ id }) => (allowed.has(id) ? [id] : [])),
    }));
  }
  replace(id: string, grants: readonly Grant[]) {
    this.#clear.run(id);
    for (const grant of grants) for (const scope of new Set(grant.scopes)) this.#add.run(id, grant.node, scope);
  }
}
