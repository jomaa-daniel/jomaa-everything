import { accountCreatedAt } from "./accounts/creation.js";
import type { DatabaseSync } from "node:sqlite";
import { openStore, transaction } from "./database.js";
import { AccountError, type Account, type Grant } from "./accounts/access.js";
import { BoardShares } from "./accounts/boards.js";
import { hashPassword, passwordMatches, absentHash, validUsername, validPassword } from "./accounts/credentials.js";
import { Grants } from "./accounts/grants.js";
import { Invitations } from "./accounts/invitations.js";
import { Sessions } from "./accounts/sessions.js";
import { accountSchema } from "./accounts/schema.js";
export * from "./accounts/access.js";

/** Each write completes under one database transaction, including invitation redemption. */
export class Accounts {
  readonly #db: DatabaseSync;
  readonly #grants: Grants;
  readonly #sessions: Sessions;
  readonly #invites: Invitations;
  readonly #boards: BoardShares;
  now: () => number = Date.now;

  constructor(path: string) {
    const time = () => this.now();
    this.#db = openStore(path, accountSchema);
    this.#grants = Grants.forAccounts(this.#db);
    this.#sessions = new Sessions(this.#db, time);
    this.#invites = new Invitations(this.#db, time);
    this.#boards = new BoardShares(this.#db, this.#invites, time);
  }
  createInvite(grants: Grant[] = []) {
    return transaction(this.#db, () => this.#invites.issue(grants));
  }
  invites() {
    return this.#invites.invites();
  }
  invite(id: string) {
    return this.#invites.invite(id);
  }
  inviteActivity(id: string) {
    return this.#invites.inviteActivity(id);
  }
  setInviteExpiration(id: string, expiresAt: number) {
    return transaction(this.#db, () => this.#invites.setInviteExpiration(id, expiresAt));
  }
  setInviteGrants(id: string, grants: Grant[]) {
    return transaction(this.#db, () => this.#invites.setInviteGrants(id, grants));
  }
  revokeInvite(id: string) {
    transaction(this.#db, () => {
      this.#invites.revokeInvite(id);
    });
  }
  openInvite(token: string) {
    return this.#invites.openInvite(token);
  }
  checkInvite(token: string) {
    return this.#invites.checkInvite(token);
  }
  shareBoard(node: string, username: string | null, snapshot: string, createdAt?: number) {
    return transaction(this.#db, () => {
      if (username !== null) username = this.#selected(username, createdAt).username;
      return this.#boards.create(node, username, snapshot);
    });
  }
  boards(username: string | null) {
    return this.#boards.boards(username);
  }
  board(id: string, username: string | null) {
    return this.#boards.board(id, username);
  }
  revokeBoard(id: string) {
    transaction(this.#db, () => {
      this.#boards.revokeBoard(id);
    });
  }

  async join(token: string, username: string, password: string): Promise<Account> {
    this.checkInvite(token);
    const name = validUsername(username);
    validPassword(password);
    const hash = await hashPassword(password);
    return transaction(this.#db, () => {
      const invite = this.checkInvite(token);
      if (this.account(name)) throw new AccountError(409, "That username is taken");
      const createdAt = accountCreatedAt(this.#db, name, this.now());
      this.#db.prepare("INSERT INTO accounts VALUES (?,?,?)").run(name, hash, createdAt);
      this.#grants.replace(name, invite.grants);
      this.#invites.claim(invite.id, name, createdAt);
      this.#boards.claim(invite.id, name);
      return { username: name, grants: invite.grants, createdAt };
    });
  }
  async verify(username: string, password: string): Promise<Account | null> {
    const name = username.trim().toLowerCase();
    const stored = () =>
      this.#db.prepare("SELECT password_hash FROM accounts WHERE username=?").get(name)?.["password_hash"];
    const hash = stored();
    const valid = await passwordMatches(password, typeof hash === "string" ? hash : absentHash);
    return valid && typeof hash === "string" && hash === stored() ? this.account(name) : null;
  }
  account(username: string): Account | null {
    const row = this.#db.prepare("SELECT created_at FROM accounts WHERE username=?").get(username);
    return row ? { username, grants: this.#grants.read(username), createdAt: Number(row["created_at"]) } : null;
  }
  accounts(): Account[] {
    return this.#db
      .prepare("SELECT username,created_at FROM accounts ORDER BY username")
      .all()
      .map((row) => {
        const username = String(row["username"]);
        return { username, createdAt: Number(row["created_at"]), grants: this.#grants.read(username) };
      });
  }
  #selected(username: string, createdAt: number | undefined) {
    const account = this.account(username.trim().toLowerCase());
    if (createdAt !== undefined && account?.createdAt !== createdAt)
      throw new AccountError(412, "Account changed. Refresh before editing.");
    if (!account) throw new AccountError(404, "Account not found");
    return account;
  }
  setGrants(username: string, granted: Grant[], createdAt?: number): Account {
    return transaction(this.#db, () => {
      const account = this.#selected(username, createdAt);
      const name = account.username;
      this.#grants.replace(name, granted);
      return { ...account, grants: this.#grants.read(name) };
    });
  }
  deleteAccount(username: string, createdAt?: number) {
    transaction(this.#db, () => {
      const account = this.#selected(username, createdAt);
      this.#db.prepare("DELETE FROM accounts WHERE username=?").run(account.username);
    });
  }
  createSession(username: string) {
    return this.#sessions.issue(username);
  }
  session(token: string): Account | null {
    const name = this.#sessions.resolve(token);
    return name !== null ? this.account(name) : null;
  }
  createOwnerSession(passwordTag: string) {
    return this.#sessions.issueOwner(passwordTag);
  }
  isOwnerSession(token: string, passwordTag: string) {
    return this.#sessions.matchesOwner(token, passwordTag);
  }
  endSession(token: string) {
    this.#sessions.end(token);
  }
  prune() {
    this.#sessions.prune();
  }
  close() {
    this.#db.close();
  }
}
