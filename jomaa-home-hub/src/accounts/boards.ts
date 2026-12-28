import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AccountError, ScopeId } from "./access.js";
import type { Invitations } from "./invitations.js";

/** Board snapshots are immutable and ownership transfers only during signup. */
export class BoardShares {
  constructor(
    private readonly db: DatabaseSync,
    private readonly invites: Invitations,
    private readonly now: () => number,
  ) {}
  create(node: string, username: string | null, snapshot: string) {
    const invitation = username === null ? this.invites.issue([{ node, scopes: [ScopeId.Pico] }]) : null;
    if (username !== null) {
      if (!this.db.prepare("SELECT 1 FROM accounts WHERE username=?").get(username))
        throw new AccountError(404, "Account not found");
      this.db.prepare("INSERT OR IGNORE INTO account_grants VALUES (?,?,?)").run(username, node, ScopeId.Pico);
    }
    const id = randomBytes(16).toString("hex");
    this.db
      .prepare("INSERT INTO pico_boards VALUES (?,?,?,?,?)")
      .run(id, this.now(), username, invitation?.invite.id ?? null, snapshot);
    return { id, token: invitation?.token ?? null };
  }
  claim(invite: string, username: string) {
    this.db.prepare("UPDATE pico_boards SET username=? WHERE invite_id=?").run(username, invite);
  }
  boards(username: string | null) {
    return this.db
      .prepare(
        "SELECT id, created_at AS createdAt, username, invite_id AS inviteId FROM pico_boards WHERE ? IS NULL OR username=? ORDER BY created_at DESC, rowid DESC",
      )
      .all(username, username);
  }

  board(id: string, username: string | null) {
    const row = this.db
      .prepare("SELECT snapshot FROM pico_boards WHERE id=? AND (? IS NULL OR username=?)")
      .get(id, username, username);
    if (!row) throw new AccountError(404, "Board not found or no longer shared");
    return String(row["snapshot"]);
  }

  revokeBoard(id: string) {
    const row = this.db.prepare("SELECT invite_id,username FROM pico_boards WHERE id=?").get(id);
    if (!row) throw new AccountError(404, "Board not found");
    if (row["username"] === null) this.invites.revokeInvite(String(row["invite_id"]));
    this.db.prepare("DELETE FROM pico_boards WHERE id=?").run(id);
  }
}
