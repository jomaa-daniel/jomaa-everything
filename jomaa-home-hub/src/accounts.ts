import { accountCreatedAt, selectedAccount } from "./accounts/creation.js";
import { openStore, transaction } from "./database.js";
import { AccountError, type Account, type Grant } from "./accounts/access.js";
import { BoardShares } from "./accounts/boards.js";
import { hashPassword, passwordMatches, absentHash, validUsername, validPassword } from "./accounts/credentials.js";
import { Grants } from "./accounts/grants.js";
import { Invitations } from "./accounts/invitations.js";
import { Sessions } from "./accounts/sessions.js";
import { accountSchema } from "./accounts/schema.js";
export * from "./accounts/access.js";

const normalized = (username: string) => username.trim().toLowerCase();

export class Accounts {
  now: () => number = Date.now;
  readonly #db;
  readonly #grants;
  readonly #links;
  readonly #boards;
  readonly #sessions;
  readonly #find;

  constructor(path: string) {
    const db = openStore(path, accountSchema);
    const clock = () => this.now();
    this.#db = db;
    this.#links = new Invitations(db, clock);
    this.#boards = new BoardShares(db, this.#links, clock);
    this.#grants = Grants.forAccounts(db);
    this.#sessions = new Sessions(db, clock);
    this.#find = db.prepare("SELECT created_at FROM accounts WHERE username=?");
  }
  close() {
    this.#db.close();
  }

  #member(username: string, createdAt: number): Account {
    return { username, createdAt, grants: this.#grants.read(username) };
  }
  account(username: string): Account | null {
    const row = this.#find.get(username);
    return row ? this.#member(username, Number(row["created_at"])) : null;
  }
  accounts(): Account[] {
    const list = this.#db.prepare("SELECT username,created_at FROM accounts ORDER BY username");
    return list.all().map(({ username, created_at }) => this.#member(String(username), Number(created_at)));
  }

  #selected<T>(username: string, createdAt: number | undefined, apply: (current: Account) => T): T {
    return transaction(this.#db, () => {
      const current = this.account(normalized(username));
      return apply(selectedAccount(current, createdAt, AccountError));
    });
  }
  setGrants(username: string, granted: Grant[], createdAt?: number): Account {
    return this.#selected(username, createdAt, (member) => {
      this.#grants.replace(member.username, granted);
      return this.#member(member.username, member.createdAt);
    });
  }
  deleteAccount(username: string, createdAt?: number) {
    this.#selected(username, createdAt, (member) => {
      this.#db.prepare("DELETE FROM accounts WHERE username=?").run(member.username);
    });
  }
  async verify(username: string, password: string): Promise<Account | null> {
    const name = normalized(username);
    const passwordRow = this.#db.prepare("SELECT password_hash FROM accounts WHERE username=?").get(name);
    const stored = passwordRow?.["password_hash"];
    const valid = await passwordMatches(password, typeof stored === "string" ? stored : absentHash);
    if (!valid || typeof stored !== "string") return null;
    const verified = this.#db.prepare("SELECT created_at FROM accounts WHERE username=? AND password_hash=?");
    const current = verified.get(name, stored);
    return current ? this.#member(name, Number(current["created_at"])) : null;
  }
  async join(token: string, username: string, password: string): Promise<Account> {
    this.#links.checkInvite(token);
    const name = validUsername(username);
    validPassword(password);
    const hash = await hashPassword(password);
    return transaction(this.#db, () => {
      // The link may have been edited, revoked or claimed while hashing.
      const link = this.#links.checkInvite(token);
      const createdAt = accountCreatedAt(this.#db, name, this.now());
      const insert = this.#db.prepare(
        "INSERT INTO accounts(username,password_hash,created_at) VALUES(?,?,?) ON CONFLICT(username) DO NOTHING",
      );
      if (!insert.run(name, hash, createdAt).changes) throw new AccountError(409, "That username is taken");
      this.#grants.replace(name, link.grants);
      this.#links.claim(link.id, name, createdAt);
      this.#boards.claim(link.id, name);
      return { username: name, createdAt, grants: link.grants };
    });
  }

  invites() {
    return this.#links.invites();
  }
  invite(id: string) {
    return this.#links.invite(id);
  }
  inviteActivity(id: string) {
    return this.#links.inviteActivity(id);
  }
  checkInvite(token: string) {
    return this.#links.checkInvite(token);
  }
  openInvite(token: string) {
    return this.#links.openInvite(token);
  }
  createInvite(grants: Grant[] = []) {
    return transaction(this.#db, () => this.#links.issue(grants));
  }
  setInviteExpiration(id: string, expiresAt: number) {
    return transaction(this.#db, () => this.#links.setInviteExpiration(id, expiresAt));
  }
  setInviteGrants(id: string, grants: Grant[]) {
    return transaction(this.#db, () => this.#links.setInviteGrants(id, grants));
  }
  revokeInvite(id: string) {
    transaction(this.#db, () => {
      this.#links.revokeInvite(id);
    });
  }

  shareBoard(node: string, username: string | null, snapshot: string, createdAt?: number) {
    if (username === null) return transaction(this.#db, () => this.#boards.create(node, null, snapshot));
    return this.#selected(username, createdAt, (recipient) => this.#boards.create(node, recipient.username, snapshot));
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

  createSession(username: string) {
    return this.#sessions.issue(username);
  }
  session(token: string): Account | null {
    const member = this.#sessions.resolve(token);
    return member === null ? null : this.account(member);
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
}
