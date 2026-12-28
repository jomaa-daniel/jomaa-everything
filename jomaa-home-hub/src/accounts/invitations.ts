import { randomBytes } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import {
  AccountError,
  dayMs,
  InviteStatus,
  inviteLifetimeMs,
  type Grant,
  type Invite,
  type InviteActivity,
} from "./access.js";
import { settings } from "../settings.js";
import { Grants } from "./grants.js";
import { newToken, digest } from "./credentials.js";

const inviteSelect = `SELECT invites.id, invites.created_at, invites.expires_at,
  invite_outcomes.username, invite_outcomes.joined_at, invite_outcomes.revoked_at
  FROM invites LEFT JOIN invite_outcomes ON invites.id=invite_outcomes.id`;

export class Invitations {
  readonly #grants: Grants;
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {
    this.#grants = Grants.forInvites(db);
  }
  issue(grants: readonly Grant[]) {
    const token = newToken();
    const id = randomBytes(8).toString("hex");
    const created = this.now();
    this.db.prepare("INSERT INTO invites VALUES(?,?,?,?)").run(id, digest(token), created, created + inviteLifetimeMs);
    this.#grants.replace(id, grants);
    return { invite: this.invite(id), token };
  }
  /** All invite links, including used, expired, and revoked links, newest first. */
  invites(): Invite[] {
    return this.db
      .prepare(inviteSelect + " ORDER BY invites.created_at DESC, invites.rowid DESC")
      .all()
      .map((row) => this.#invite(row));
  }

  invite(id: string): Invite {
    const row = this.db.prepare(inviteSelect + " WHERE invites.id=?").get(id);
    if (!row) throw new AccountError(404, "Invite not found");
    return this.#invite(row);
  }

  /** Daily UTC link opens in the configured chart window, with lifetime totals. */
  inviteActivity(id: string): InviteActivity {
    const invite = this.invite(id);
    const today = Math.floor(this.now() / dayMs) * dayMs;
    const start = Math.max(
      Math.floor(invite.createdAt / dayMs) * dayMs,
      today - (settings.accounts.inviteChartDays - 1) * dayMs,
    );
    const counts = this.db
      .prepare("SELECT day, count FROM invite_access WHERE id=? AND day>=? ORDER BY day")
      .all(id, new Date(start).toISOString().slice(0, 10));
    const days = [];
    for (let at = start; at <= today; at += dayMs) {
      const date = new Date(at).toISOString().slice(0, 10);
      days.push({ date, count: Number(counts.find((row) => row["day"] === date)?.["count"] ?? 0) });
    }
    const totals = this.db
      .prepare("SELECT COALESCE(SUM(count), 0) AS total, MAX(last_access_at) AS last FROM invite_access WHERE id=?")
      .get(id);
    return {
      days,
      total: Number(totals?.["total"] ?? 0),
      lastAccessAt: totals?.["last"] == null ? null : Number(totals["last"]),
      chartDays: settings.accounts.inviteChartDays,
    };
  }

  setInviteExpiration(id: string, expiresAt: number): Invite {
    const invite = this.invite(id);
    if (invite.status === InviteStatus.Used || invite.status === InviteStatus.Revoked)
      throw new AccountError(409, "Used or revoked links cannot change expiration");
    if (
      !Number.isSafeInteger(expiresAt) ||
      Number.isNaN(new Date(expiresAt).getTime()) ||
      expiresAt <= invite.createdAt
    )
      throw new AccountError(400, "Expiration must be a valid date after the link was created");
    this.db.prepare("UPDATE invites SET expires_at=? WHERE id=?").run(expiresAt, id);
    return this.invite(id);
  }

  setInviteGrants(id: string, grants: Grant[]) {
    const current = this.invite(id);
    if (current.status === InviteStatus.Used || current.status === InviteStatus.Revoked)
      throw new AccountError(409, "Used or revoked links cannot change access");
    this.#grants.replace(id, grants);
    return this.invite(id);
  }
  revokeInvite(id: string): void {
    const invite = this.invite(id);
    if (invite.status === InviteStatus.Used) throw new AccountError(409, "This link has already created an account");
    this.db
      .prepare("INSERT INTO invite_outcomes (id, revoked_at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING")
      .run(id, this.now());
    this.db.prepare("DELETE FROM pico_boards WHERE invite_id=? AND username IS NULL").run(id);
  }

  /** Counts a known link opening, including openings after it becomes unusable. */
  openInvite(token: string): Invite {
    const row = this.db.prepare("SELECT id FROM invites WHERE token_hash=?").get(digest(token));
    if (row) {
      const now = this.now();
      this.db
        .prepare(
          `INSERT INTO invite_access VALUES (?, ?, 1, ?)
        ON CONFLICT(id, day) DO UPDATE SET count=count+1, last_access_at=excluded.last_access_at`,
        )
        .run(String(row["id"]), new Date(now).toISOString().slice(0, 10), now);
    }
    return this.checkInvite(token);
  }

  /** The invite a token opens; throws when it is unknown, used, or expired. */
  checkInvite(token: string): Invite {
    const row = this.db.prepare(inviteSelect + " WHERE invites.token_hash=?").get(digest(token));
    const invite = row ? this.#invite(row) : null;
    if (!invite || invite.status !== InviteStatus.Pending)
      throw new AccountError(404, "This invite link is invalid, used, or expired");
    return invite;
  }

  #invite(row: Record<string, SQLOutputValue>): Invite {
    const account =
      row["username"] == null ? null : { username: String(row["username"]), createdAt: Number(row["joined_at"]) };
    const revokedAt = row["revoked_at"] == null ? null : Number(row["revoked_at"]);
    const expiresAt = Number(row["expires_at"]);
    return {
      grants: this.#grants.read(String(row["id"])),
      id: String(row["id"]),
      createdAt: Number(row["created_at"]),
      expiresAt,
      account,
      revokedAt,
      status: account
        ? InviteStatus.Used
        : revokedAt !== null
          ? InviteStatus.Revoked
          : expiresAt <= this.now()
            ? InviteStatus.Expired
            : InviteStatus.Pending,
    };
  }

  claim(id: string, username: string, created: number) {
    this.db.prepare("INSERT INTO invite_outcomes(id,username,joined_at) VALUES (?,?,?)").run(id, username, created);
  }
}
