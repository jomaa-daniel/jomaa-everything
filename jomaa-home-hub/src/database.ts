import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { domain } from "./domain-settings.js";

/** Keep newly created databases and journals private, even if setup fails. */
export function openStore(path: string, schema: string, prepare?: (db: DatabaseSync) => void) {
  const disk = path !== ":memory:";
  if (disk) mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const oldMask = process.umask(0o077);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path);
    if (disk) chmodSync(path, 0o600);
    db.exec("PRAGMA foreign_keys=ON");
    db.exec("PRAGMA busy_timeout=" + String(domain.sqliteBusyMs));
    db.exec("PRAGMA journal_mode=WAL");
    prepare?.(db);
    db.exec(schema);
    return db;
  } catch (error) {
    db?.close();
    throw error;
  } finally {
    process.umask(oldMask);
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
