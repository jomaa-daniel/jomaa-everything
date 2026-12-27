import type { DatabaseSync } from "node:sqlite";
import { settings } from "../settings.js";
import { transaction } from "../database.js";
import { HealthError } from "./reporter.js";
import { capture, condense, expand, integer, type CaptureLog } from "./capture.js";
export { condense, expand, type Capture, type CaptureLog } from "./capture.js";

class CaptureViewers {
  readonly #listeners = new Map<string, Set<(entry: CaptureLog) => void>>();
  #clients = 0;
  subscribe(id: string, listener: (entry: CaptureLog) => void) {
    if (this.#clients >= settings.i2c.maxLiveClients) throw new HealthError(503, "too many live viewers");
    const observers = this.#listeners.get(id) ?? new Set<(entry: CaptureLog) => void>();
    const forward = (entry: CaptureLog) => {
      listener(entry);
    };
    observers.add(forward);
    this.#listeners.set(id, observers);
    this.#clients++;
    return () => {
      if (!observers.delete(forward)) return;
      this.#clients--;
      if (!observers.size) this.#listeners.delete(id);
    };
  }
  publish(id: string, entry: CaptureLog) {
    for (const observer of this.#listeners.get(id) ?? []) observer(entry);
  }
}
/** Raw captures use the health connection, with separate sequence tracking and live notifications. */
export class I2CStore {
  readonly #viewers = new CaptureViewers();

  constructor(
    private readonly db: DatabaseSync,
    private readonly requireDevice: (id: string) => unknown,
    private readonly now: () => number,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS i2c_boots (
        device_id TEXT NOT NULL REFERENCES credentials(id), boot_id TEXT NOT NULL,
        bus INTEGER NOT NULL, sequence INTEGER NOT NULL, end_us INTEGER NOT NULL,
        PRIMARY KEY(device_id,boot_id,bus)
      );
      CREATE TABLE IF NOT EXISTS i2c_logs (
        id INTEGER PRIMARY KEY, device_id TEXT NOT NULL REFERENCES credentials(id),
        boot_id TEXT NOT NULL, bus INTEGER NOT NULL, first_sequence INTEGER NOT NULL,
        sequence INTEGER NOT NULL, start_us INTEGER NOT NULL, end_us INTEGER NOT NULL,
        received_at INTEGER NOT NULL, captures INTEGER NOT NULL, dropped INTEGER NOT NULL,
        condensed TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS i2c_device ON i2c_logs(device_id,id DESC);
      CREATE INDEX IF NOT EXISTS i2c_received ON i2c_logs(received_at);
    `);
  }

  record(id: string, body: Record<string, unknown>): { duplicate: boolean; entry?: CaptureLog } {
    this.requireDevice(id);
    const value = capture(body);
    const rowId = transaction(this.db, () => {
      const boot = this.db
        .prepare("SELECT sequence,end_us FROM i2c_boots WHERE device_id=? AND boot_id=? AND bus=?")
        .get(id, value.bootId, value.bus);
      if (boot && value.sequence <= Number(boot["sequence"])) return null;
      if (boot && value.startUs < Number(boot["end_us"])) throw new HealthError(400, "capture times overlap");
      const previous = this.db
        .prepare("SELECT * FROM i2c_logs WHERE device_id=? AND bus=? ORDER BY id DESC LIMIT 1")
        .get(id, value.bus);
      const merge =
        previous &&
        value.data === "" &&
        value.dropped === 0 &&
        previous["dropped"] === 0 &&
        String(previous["condensed"]).startsWith("empty:") &&
        previous["boot_id"] === value.bootId &&
        Number(previous["sequence"]) + 1 === value.sequence &&
        previous["end_us"] === value.startUs;
      let rowId: number;
      if (merge) {
        rowId = Number(previous["id"]);
        const captures = Number(previous["captures"]) + 1;
        this.db
          .prepare("UPDATE i2c_logs SET sequence=?,end_us=?,received_at=?,captures=?,condensed=? WHERE id=?")
          .run(value.sequence, value.endUs, this.now(), captures, condense("", captures), rowId);
      } else {
        rowId = Number(
          this.db
            .prepare(
              `INSERT INTO i2c_logs
          (device_id,boot_id,bus,first_sequence,sequence,start_us,end_us,received_at,captures,dropped,condensed)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              id,
              value.bootId,
              value.bus,
              value.sequence,
              value.sequence,
              value.startUs,
              value.endUs,
              this.now(),
              1,
              value.dropped,
              condense(value.data, 1),
            ).lastInsertRowid,
        );
      }
      this.db
        .prepare(
          `INSERT INTO i2c_boots(device_id,boot_id,bus,sequence,end_us) VALUES(?,?,?,?,?)
        ON CONFLICT(device_id,boot_id,bus) DO UPDATE SET sequence=excluded.sequence,end_us=excluded.end_us`,
        )
        .run(id, value.bootId, value.bus, value.sequence, value.endUs);
      return rowId;
    });
    if (rowId === null) return { duplicate: true };
    const row = this.db.prepare("SELECT * FROM i2c_logs WHERE id=?").get(rowId);
    if (!row) throw new Error("capture missing after commit");
    const entry = this.#entry(row);
    this.#viewers.publish(id, entry);
    return { duplicate: false, entry };
  }

  logs(
    id: string,
    limit = settings.i2c.historyLimit,
    before?: number,
  ): { logs: CaptureLog[]; nextCursor: number | null } {
    this.requireDevice(id);
    integer(limit, "limit", 1);
    if (limit > Math.max(settings.i2c.historyLimit, settings.i2c.liveRows))
      throw new HealthError(400, "limit too large");
    if (before !== undefined) integer(before, "before", 1);
    const rows = this.db
      .prepare("SELECT * FROM i2c_logs WHERE device_id=? AND id<? ORDER BY id DESC LIMIT ?")
      .all(id, before ?? Number.MAX_SAFE_INTEGER, limit);
    const logs = rows.map((row) => this.#entry(row));
    return { logs, nextCursor: logs.length === limit ? (logs.at(-1)?.id ?? null) : null };
  }

  subscribe(id: string, listener: (entry: CaptureLog) => void): () => void {
    this.requireDevice(id);
    return this.#viewers.subscribe(id, listener);
  }

  prune(cutoff: number): void {
    this.db.prepare("DELETE FROM i2c_logs WHERE received_at<?").run(cutoff);
  }

  #entry(row: Record<string, unknown>): CaptureLog {
    const condensed = String(row["condensed"]);
    return {
      id: Number(row["id"]),
      receivedAt: Number(row["received_at"]),
      bootId: String(row["boot_id"]),
      bus: Number(row["bus"]),
      firstSequence: Number(row["first_sequence"]),
      sequence: Number(row["sequence"]),
      startUs: Number(row["start_us"]),
      endUs: Number(row["end_us"]),
      captures: Number(row["captures"]),
      data: expand(condensed),
      dropped: Number(row["dropped"]),
      condensed,
    };
  }
}
