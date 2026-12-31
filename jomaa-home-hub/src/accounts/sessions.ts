import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../database.js";
import { settings } from "../settings.js";
import { sessionLifetimeMs } from "./access.js";
import { newToken, digest } from "./credentials.js";

const newest = "ORDER BY expires_at DESC, rowid DESC LIMIT -1 OFFSET ?";
export class Sessions {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {}
  #issue(insert: (hash: string, expires: number, limit: number) => void) {
    const token = newToken();
    const hash = digest(token);
    transaction(this.db, () => {
      insert(hash, this.now() + sessionLifetimeMs, settings.accounts.sessionsPerAccount);
    });
    return token;
  }
  issue(username: string) {
    return this.#issue((hash, expires, limit) => {
      this.db.prepare("INSERT INTO sessions VALUES (?,?,?)").run(hash, username, expires);
      this.db
        .prepare(`DELETE FROM sessions WHERE rowid IN (SELECT rowid FROM sessions WHERE username=? ${newest})`)
        .run(username, limit);
    });
  }
  issueOwner(passwordTag: string) {
    return this.#issue((hash, expires, limit) => {
      this.db.prepare("INSERT INTO owner_sessions VALUES (?,?,?)").run(hash, passwordTag, expires);
      this.db
        .prepare(`DELETE FROM owner_sessions WHERE rowid IN (SELECT rowid FROM owner_sessions ${newest})`)
        .run(limit);
    });
  }
  resolve(token: string): string | null {
    const query = this.db.prepare("SELECT username FROM sessions WHERE token_hash=? AND expires_at>?");
    const username = query.get(digest(token), this.now())?.["username"];
    return typeof username === "string" ? username : null;
  }
  matchesOwner(token: string, passwordTag: string) {
    const query = this.db.prepare(
      "SELECT 1 FROM owner_sessions WHERE token_hash=? AND password_tag=? AND expires_at>?",
    );
    return query.get(digest(token), passwordTag, this.now()) !== undefined;
  }
  end(token: string) {
    const hash = digest(token);
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hash);
      this.db.prepare("DELETE FROM owner_sessions WHERE token_hash=?").run(hash);
    });
  }
  prune() {
    const time = this.now();
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM sessions WHERE expires_at<=?").run(time);
      this.db.prepare("DELETE FROM owner_sessions WHERE expires_at<=?").run(time);
    });
  }
}
