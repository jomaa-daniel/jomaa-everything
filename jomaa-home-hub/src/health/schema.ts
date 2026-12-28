import { openStore } from "../database.js";

export function openHealth(path: string) {
  return openStore(
    path,
    `      BEGIN;
      CREATE TABLE IF NOT EXISTS credentials (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash BLOB NOT NULL,
        interval_seconds INTEGER NOT NULL, enrolled_at INTEGER NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY REFERENCES credentials(id), registered_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL, latest TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS boots (
        device_id TEXT NOT NULL REFERENCES credentials(id), boot_id TEXT NOT NULL,
        sequence INTEGER NOT NULL, PRIMARY KEY(device_id, boot_id)
      );
      CREATE TABLE IF NOT EXISTS health_logs (
        id INTEGER PRIMARY KEY, device_id TEXT NOT NULL REFERENCES credentials(id),
        received_at INTEGER NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS logs_device ON health_logs(device_id, id DESC);
      CREATE INDEX IF NOT EXISTS logs_received ON health_logs(received_at);
      PRAGMA user_version=1;
      COMMIT;
`,
    (db) => {
      const version = db.prepare("PRAGMA user_version").get()?.["user_version"];
      if (typeof version !== "number" || version > 1) throw new Error("unsupported health database version");
    },
  );
}
