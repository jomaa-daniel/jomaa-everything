import type { DatabaseSync } from "node:sqlite";
import { settings } from "../settings.js";
import { transaction } from "../database.js";
import { HealthError, integer, requireReporter, type ManagedDevice } from "./reporter.js";
import { HistoryTable, logPage } from "./history.js";
import { capture, condense, expand, type CaptureLog, type Capture } from "./capture.js";
export { condense, expand, type Capture, type CaptureLog } from "./capture.js";

/** Raw captures use the health connection, with separate sequence tracking and live notifications. */
export class I2CStore {
  readonly #viewers = new Set<(id: string, entry: CaptureLog) => void>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly requireDevice: (id: string) => ManagedDevice,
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
    requireReporter(this.requireDevice(id));
    const point = capture(body);
    const entry = transaction(this.db, () => this.#append(id, point));
    if (!entry) return { duplicate: true };
    for (const deliver of this.#viewers) deliver(id, entry);
    return { duplicate: false, entry };
  }
  #append(id: string, point: Capture) {
    const { bus, bootId, sequence, endUs } = point;
    const key = [id, bootId, bus] as const;
    const last = this.db
      .prepare("SELECT end_us,sequence FROM i2c_boots WHERE device_id=? AND boot_id=? AND bus=?")
      .get(...key);
    if (last && sequence <= Number(last["sequence"])) return null;
    if (last && point.startUs < Number(last["end_us"])) throw new HealthError(400, "capture times overlap");
    const receivedAt = this.now();
    const entry = this.#extendIdle(id, point, receivedAt) ?? this.#insert(id, point, receivedAt);
    this.db
      .prepare(
        `INSERT INTO i2c_boots (device_id,boot_id,bus,sequence,end_us)
      VALUES (?,?,?,?,?) ON CONFLICT(device_id,boot_id,bus)
      DO UPDATE SET end_us=excluded.end_us,sequence=excluded.sequence`,
      )
      .run(...key, sequence, endUs);
    return entry;
  }
  #extendIdle(id: string, point: Capture, receivedAt: number) {
    if (point.data || point.dropped) return;
    const row = this.db
      .prepare("SELECT * FROM i2c_logs WHERE device_id=? AND bus=? ORDER BY id DESC LIMIT 1")
      .get(id, point.bus);
    if (!row) return;
    const previous = toLog(row);
    const contiguous =
      previous.bootId === point.bootId && previous.sequence + 1 === point.sequence && previous.endUs === point.startUs;
    if (!contiguous || previous.dropped || previous.data) return;
    const captures = previous.captures + 1;
    const condensed = condense("", captures);
    const { sequence, endUs } = point;
    this.db
      .prepare("UPDATE i2c_logs SET captures=?,condensed=?,end_us=?,sequence=?,received_at=? WHERE id=?")
      .run(captures, condensed, endUs, sequence, receivedAt, previous.id);
    return { ...previous, captures, condensed, endUs, sequence, receivedAt };
  }
  #insert(device: string, point: Capture, receivedAt: number): CaptureLog {
    const { bootId, bus, sequence, startUs, endUs, dropped, data } = point;
    const condensed = condense(data, 1);
    const insert = this.db.prepare(`INSERT INTO i2c_logs
      (device_id,boot_id,bus,first_sequence,sequence,start_us,end_us,received_at,captures,dropped,condensed)
      VALUES(?,?,?,?,?,?,?,?,1,?,?)`);
    const { lastInsertRowid } = insert.run(
      device,
      bootId,
      bus,
      sequence,
      sequence,
      startUs,
      endUs,
      receivedAt,
      dropped,
      condensed,
    );
    return { ...point, firstSequence: sequence, captures: 1, id: Number(lastInsertRowid), receivedAt, condensed };
  }
  logs(id: string, limit = settings.i2c.historyLimit, before?: number) {
    this.requireDevice(id);
    const count = integer(limit, "limit", 1);
    const { liveRows, historyLimit } = settings.i2c;
    if (count > Math.max(historyLimit, liveRows)) throw new HealthError(400, "limit too large");
    return logPage(this.db, HistoryTable.I2C, id, count, before, toLog);
  }

  subscribe(id: string, listener: (entry: CaptureLog) => void): () => void {
    this.requireDevice(id);
    if (this.#viewers.size >= settings.i2c.maxLiveClients) throw new HealthError(503, "too many live viewers");
    const viewer = (source: string, entry: CaptureLog) => {
      if (id === source) listener(entry);
    };
    this.#viewers.add(viewer);
    return () => this.#viewers.delete(viewer);
  }

  prune(cutoff: number): void {
    this.db.prepare("DELETE FROM i2c_logs WHERE received_at<?").run(cutoff);
  }
}

function toLog(row: Record<string, unknown>): CaptureLog {
  const { id, received_at, boot_id, bus, first_sequence, sequence, start_us, end_us, captures, dropped } = row;
  const condensed = String(row["condensed"]);
  return {
    id: Number(id),
    receivedAt: Number(received_at),
    bootId: String(boot_id),
    bus: Number(bus),
    firstSequence: Number(first_sequence),
    sequence: Number(sequence),
    startUs: Number(start_us),
    endUs: Number(end_us),
    captures: Number(captures),
    dropped: Number(dropped),
    condensed,
    data: expand(condensed),
  };
}
