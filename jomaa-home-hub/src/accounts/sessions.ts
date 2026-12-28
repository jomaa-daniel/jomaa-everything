import type { DatabaseSync } from "node:sqlite";
import { settings } from "../settings.js";
import { sessionLifetimeMs } from "./access.js";
import { digest, newToken } from "./credentials.js";
import { transaction } from "../database.js";

export class Sessions {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {}
  issue(username: string) {
    return transaction(this.db, () => {
      const token = newToken();
      this.db
        .prepare("INSERT INTO sessions VALUES (?, ?, ?)")
        .run(digest(token), username, this.now() + sessionLifetimeMs);
      this.db
        .prepare(
          `DELETE FROM sessions WHERE username=? AND token_hash NOT IN
     (SELECT token_hash FROM sessions WHERE username=? ORDER BY expires_at DESC, rowid DESC LIMIT ?)`,
        )
        .run(username, username, settings.accounts.sessionsPerAccount);
      return token;
    });
  }
  resolve(token: string): string | null {
    const row = this.db
      .prepare("SELECT username FROM sessions WHERE token_hash=? AND expires_at>?")
      .get(digest(token), this.now());
    return row ? String(row["username"]) : null;
  }
  issueOwner(passwordTag: string) {
    return transaction(this.db, () => {
      const token = newToken();
      this.db
        .prepare("INSERT INTO owner_sessions VALUES (?, ?, ?)")
        .run(digest(token), passwordTag, this.now() + sessionLifetimeMs);
      this.db
        .prepare(
          `DELETE FROM owner_sessions WHERE token_hash NOT IN
      (SELECT token_hash FROM owner_sessions ORDER BY expires_at DESC, rowid DESC LIMIT ?)`,
        )
        .run(settings.accounts.sessionsPerAccount);
      return token;
    });
  }
  matchesOwner(token: string, passwordTag: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM owner_sessions WHERE token_hash=? AND password_tag=? AND expires_at>?")
        .get(digest(token), passwordTag, this.now()) !== undefined
    );
  }
  end(token: string) {
    const hash = digest(token);
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hash);
      this.db.prepare("DELETE FROM owner_sessions WHERE token_hash=?").run(hash);
    });
  }
  prune() {
    const now = this.now();
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM sessions WHERE expires_at<=?").run(now);
      this.db.prepare("DELETE FROM owner_sessions WHERE expires_at<=?").run(now);
    });
  }
}
