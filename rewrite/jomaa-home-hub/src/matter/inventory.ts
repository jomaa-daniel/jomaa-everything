import { openStore } from "../database.js";
import type { DatabaseSync } from "node:sqlite";
export { MatterMonitor, uptimeAttribute, uptimeSeconds, type ObservationReader } from "./monitor.js";

export interface Observation {
  displayName: string | null;
  lastSeen: number | null;
  uptimeSeconds: number | null;
  uptimeObservedAt: number | null;
}

export class MatterInventory {
  readonly #db: DatabaseSync;
  now: () => number = Date.now;
  constructor(path: string) {
    this.#db = openStore(
      path,
      `PRAGMA synchronous=NORMAL;
     CREATE TABLE IF NOT EXISTS matter_inventory (
      node_id INTEGER PRIMARY KEY,
      name TEXT,
      last_seen INTEGER,
      uptime_seconds INTEGER,
      uptime_observed_at INTEGER
    )`,
    );
  }
  get(nodeId: number): Observation {
    const row = this.#db.prepare("SELECT * FROM matter_inventory WHERE node_id=?").get(nodeId);
    const timestamp = (value: unknown) => (typeof value === "number" ? value : null);
    const name = row?.["name"];
    return {
      displayName: typeof name === "string" ? name : null,
      lastSeen: timestamp(row?.["last_seen"]),
      uptimeSeconds: timestamp(row?.["uptime_seconds"]),
      uptimeObservedAt: timestamp(row?.["uptime_observed_at"]),
    };
  }
  rename(nodeId: number, name: string): void {
    name = name.trim();
    if (name.length < 1 || name.length > 80) throw new RangeError("name must contain 1 to 80 characters");
    this.#db
      .prepare(
        `INSERT INTO matter_inventory (node_id, name) VALUES (?, ?)
      ON CONFLICT(node_id) DO UPDATE SET name=excluded.name`,
      )
      .run(nodeId, name);
  }

  /** Records successful contact; an omitted uptime leaves its sample unchanged. */
  seen(nodeId: number, uptime?: number | null): void {
    const observedAt = this.now();
    if (uptime === undefined) {
      this.#db
        .prepare(
          `INSERT INTO matter_inventory (node_id, last_seen) VALUES (?, ?)
        ON CONFLICT(node_id) DO UPDATE SET last_seen=excluded.last_seen`,
        )
        .run(nodeId, observedAt);
    } else {
      this.#db
        .prepare(
          `INSERT INTO matter_inventory (node_id, last_seen, uptime_seconds, uptime_observed_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET
        last_seen=excluded.last_seen, uptime_seconds=excluded.uptime_seconds,
        uptime_observed_at=excluded.uptime_observed_at`,
        )
        .run(nodeId, observedAt, uptime, uptime === null ? null : observedAt);
    }
  }

  remove(nodeId: number): void {
    this.#db.prepare("DELETE FROM matter_inventory WHERE node_id=?").run(nodeId);
  }

  close(): void {
    this.#db.close();
  }
}
