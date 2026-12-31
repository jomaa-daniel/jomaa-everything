import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { settings } from "../settings.js";
import {
  AccountError,
  canEditInvitation,
  dayMs,
  InviteStatus,
  inviteLifetimeMs,
  type Grant,
  type Invite,
  type InviteActivity,
} from "./access.js";
import { digest, newToken } from "./credentials.js";
import { Grants } from "./grants.js";

const selection = `SELECT invites.id,created_at,expires_at,username,joined_at,revoked_at
  FROM invites LEFT JOIN invite_outcomes USING(id)`;
const dateOf = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);

export class Invitations {
  readonly #grants: Grants;
  readonly #byToken;
  readonly #byId;
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {
    this.#grants = Grants.forInvites(db);
    this.#byId = db.prepare(selection + " WHERE invites.id=?");
    this.#byToken = db.prepare(selection + " WHERE token_hash=?");
  }

  #read(row: Record<string, SQLOutputValue>): Invite {
    const id = String(row["id"]);
    const { username, joined_at, revoked_at } = row;
    const account = username == null ? null : { username: String(username), createdAt: Number(joined_at) };
    const revokedAt = revoked_at == null ? null : Number(revoked_at);
    const expiresAt = Number(row["expires_at"]);

    const createdAt = Number(row["created_at"]);
    let status: Invite["status"];
    if (account) status = InviteStatus.Used;
    else if (revokedAt !== null) status = InviteStatus.Revoked;
    else status = expiresAt > this.now() ? InviteStatus.Pending : InviteStatus.Expired;
    return { id, createdAt, expiresAt, account, revokedAt, status, grants: this.#grants.read(id) };
  }
  invite(id: string): Invite {
    const row = this.#byId.get(id);
    if (row) return this.#read(row);
    throw new AccountError(404, "Invite not found");
  }
  invites(): Invite[] {
    const rows = this.db.prepare(selection + " ORDER BY created_at DESC, invites.rowid DESC").all();
    return rows.map((row) => this.#read(row));
  }
  issue(grants: readonly Grant[]) {
    const id = randomBytes(8).toString("hex"),
      token = newToken();
    const start = this.now();
    const insert = this.db.prepare("INSERT INTO invites(id,token_hash,created_at,expires_at) VALUES(?,?,?,?)");
    insert.run(id, digest(token), start, start + inviteLifetimeMs);
    this.#grants.replace(id, grants);
    return { invite: this.invite(id), token };
  }
  #pending(hash: string) {
    const row = this.#byToken.get(hash);
    if (row) {
      const link = this.#read(row);
      if (link.status === InviteStatus.Pending) return link;
    }
    throw new AccountError(404, "This invite link is invalid, used, or expired");
  }
  checkInvite(token: string): Invite {
    return this.#pending(digest(token));
  }
  openInvite(token: string): Invite {
    const hash = digest(token);
    const timestamp = this.now();
    // Record known links before checking whether they are still usable.
    const record = this.db.prepare(`INSERT INTO invite_access(id,day,count,last_access_at)
      SELECT id,?,1,? FROM invites WHERE token_hash=?
      ON CONFLICT(id,day) DO UPDATE SET count=count+1,last_access_at=excluded.last_access_at`);
    record.run(dateOf(timestamp), timestamp, hash);
    return this.#pending(hash);
  }
  inviteActivity(id: string): InviteActivity {
    const created = Math.floor(this.invite(id).createdAt / dayMs);
    const today = Math.floor(this.now() / dayMs);
    const chartDays = settings.accounts.inviteChartDays;
    const start = Math.max(created, today + 1 - chartDays);
    const history = this.db
      .prepare("SELECT day,count FROM invite_access WHERE id=? AND day>=?")
      .all(id, dateOf(start * dayMs));
    const counts = new Map(history.map(({ day, count }) => [String(day), Number(count)]));
    const days = [];
    for (let day = start; day <= today; day++) {
      const date = dateOf(day * dayMs);
      days.push({ date, count: counts.get(date) ?? 0 });
    }
    const totals = this.db
      .prepare("SELECT SUM(count) AS total, MAX(last_access_at) AS last FROM invite_access WHERE id=?")
      .get(id);
    const last = totals?.["last"];
    return { days, chartDays, total: Number(totals?.["total"] ?? 0), lastAccessAt: last == null ? null : Number(last) };
  }
  #edit(id: string, denied: string, save: (link: Invite) => void) {
    const link = this.invite(id);
    if (!canEditInvitation(link.status)) throw new AccountError(409, denied);
    save(link);
    return this.invite(id);
  }
  setInviteGrants(id: string, grants: Grant[]) {
    return this.#edit(id, "Used or revoked links cannot change access", () => {
      this.#grants.replace(id, grants);
    });
  }
  setInviteExpiration(id: string, expiresAt: number): Invite {
    return this.#edit(id, "Used or revoked links cannot change expiration", ({ createdAt }) => {
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= createdAt || !Number.isFinite(new Date(expiresAt).valueOf()))
        throw new AccountError(400, "Expiration must be a valid date after the link was created");
      this.db.prepare("UPDATE invites SET expires_at=? WHERE id=?").run(expiresAt, id);
    });
  }
  revokeInvite(id: string): void {
    if (this.invite(id).account) throw new AccountError(409, "This link has already created an account");
    this.db
      .prepare("INSERT INTO invite_outcomes(id,revoked_at) VALUES(?,?) ON CONFLICT(id) DO NOTHING")
      .run(id, this.now());
    this.db.prepare("DELETE FROM pico_boards WHERE invite_id=? AND username IS NULL").run(id);
  }
  claim(id: string, username: string, created: number) {
    const save = this.db.prepare("INSERT INTO invite_outcomes(id,username,joined_at) VALUES(?,?,?)");
    save.run(id, username, created);
  }
}
