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
  rename(nodeId: number, name: string) {
    const label = name.trim();
    if (!label || label.length > 80) throw new RangeError("name must contain 1 to 80 characters");
    const update = this.#db.prepare(`INSERT INTO matter_inventory(node_id,name)
      VALUES (?,?) ON CONFLICT(node_id) DO UPDATE SET name=excluded.name`);
    update.run(nodeId, label);
  }

  /** Contact without a diagnostic read preserves the last uptime sample. A null read clears it. */
  seen(nodeId: number, uptime?: number | null) {
    const timestamp = this.now();
    const updateSample = Number(uptime !== undefined);
    this.#db
      .prepare(
        `INSERT INTO matter_inventory(node_id,last_seen,uptime_seconds,uptime_observed_at)
      VALUES(?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET
        last_seen=excluded.last_seen,
        uptime_seconds=CASE WHEN ? THEN excluded.uptime_seconds ELSE uptime_seconds END,
        uptime_observed_at=CASE WHEN ? THEN excluded.uptime_observed_at ELSE uptime_observed_at END`,
      )
      .run(
        nodeId,
        timestamp,
        uptime ?? null,
        typeof uptime === "number" ? timestamp : null,
        updateSample,
        updateSample,
      );
  }

  remove(nodeId: number): void {
    this.#db.prepare("DELETE FROM matter_inventory WHERE node_id=?").run(nodeId);
  }

  close(): void {
    this.#db.close();
  }
}
