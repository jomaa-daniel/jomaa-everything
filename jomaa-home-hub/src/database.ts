import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { domain } from "./domain-settings.js";

/** Opens a private store and creates its schema before handing it to callers. */
export function openStore(path: string, schema: string, prepare?: (db: DatabaseSync) => void): DatabaseSync {
  const memory = path === ":memory:";
  if (!memory) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const mask = process.umask(0o077);
  try {
    const db = new DatabaseSync(path);
    try {
      if (!memory) chmodSync(path, 0o600);
      db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=${domain.sqliteBusyMs}; PRAGMA journal_mode=WAL;`);
      prepare?.(db);
      db.exec(schema);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  } finally {
    process.umask(mask);
  }
}

/** A single synchronous mutation owns the write lock from revalidation to commit. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
