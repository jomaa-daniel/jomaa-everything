import type { DatabaseSync } from "node:sqlite";
import { settings } from "../settings.js";
import { transaction } from "../database.js";
import { HealthError } from "./reporter.js";
import { capture, condense, expand, integer, type CaptureLog, type Capture } from "./capture.js";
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
    const point = capture(body);
    const entry = transaction(this.db, () => this.#append(id, point));
    if (!entry) return { duplicate: true };
    this.#viewers.publish(id, entry);
    return { duplicate: false, entry };
  }
  #append(id: string, point: Capture) {
    const { bus, bootId, sequence, startUs, endUs } = point;
    const last = this.db
      .prepare("SELECT end_us,sequence FROM i2c_boots WHERE device_id=? AND boot_id=? AND bus=?")
      .get(id, bootId, bus);
    if (last) {
      if (Number(last["sequence"]) >= sequence) return null;
      if (Number(last["end_us"]) > startUs) throw new HealthError(400, "capture times overlap");
    }
    const receivedAt = this.now();
    const idle = this.#idleRun(id, point);
    const entry = idle ? this.#extend(idle, point, receivedAt) : this.#insert(id, point, receivedAt);
    this.db
      .prepare(
        `INSERT INTO i2c_boots (device_id,boot_id,bus,sequence,end_us)
      VALUES (?,?,?,?,?) ON CONFLICT(device_id,boot_id,bus)
      DO UPDATE SET end_us=excluded.end_us,sequence=excluded.sequence`,
      )
      .run(id, bootId, bus, sequence, endUs);
    return entry;
  }
  #idleRun(id: string, next: Capture) {
    if (next.data.length || next.dropped) return null;
    const previous = this.db
      .prepare(`SELECT * FROM i2c_logs WHERE device_id=? AND bus=? ORDER BY id DESC LIMIT 1`)
      .get(id, next.bus);
    if (!previous) return null;
    const last = toLog(previous);
    if (last.data.length || last.dropped || last.bootId !== next.bootId) return null;
    return last.sequence + 1 === next.sequence && last.endUs === next.startUs ? last : null;
  }
  #extend(last: CaptureLog, { sequence, endUs }: Capture, receivedAt: number): CaptureLog {
    const captures = last.captures + 1;
    const condensed = condense("", captures);
    this.db
      .prepare(`UPDATE i2c_logs SET captures=?, condensed=?, end_us=?, sequence=?, received_at=? WHERE id=?`)
      .run(captures, condensed, endUs, sequence, receivedAt, last.id);
    return { ...last, sequence, endUs, receivedAt, captures, condensed };
  }
  #insert(device: string, point: Capture, receivedAt: number): CaptureLog {
    const { bootId, bus, sequence, startUs, endUs, dropped, data } = point;
    const condensed = condense(data, 1);
    const result = this.db
      .prepare(
        `INSERT INTO i2c_logs
      (device_id,boot_id,bus,first_sequence,sequence,start_us,end_us,received_at,captures,dropped,condensed)
      VALUES(?,?,?,?,?,?,?,?,1,?,?)`,
      )
      .run(device, bootId, bus, sequence, sequence, startUs, endUs, receivedAt, dropped, condensed);
    return {
      ...point,
      id: Number(result.lastInsertRowid),
      receivedAt,
      firstSequence: sequence,
      captures: 1,
      condensed,
    };
  }
  logs(id: string, limit = settings.i2c.historyLimit, before?: number) {
    this.requireDevice(id);
    const count = integer(limit, "limit", 1);
    const { liveRows, historyLimit } = settings.i2c;
    if (count > Math.max(historyLimit, liveRows)) throw new HealthError(400, "limit too large");
    const until = before === undefined ? Number.MAX_SAFE_INTEGER : integer(before, "before", 1);
    const query = this.db.prepare("SELECT * FROM i2c_logs WHERE device_id=? AND id < ? ORDER BY id DESC LIMIT ?");
    const logs = query.all(id, until, count).map(toLog);
    const cursor = logs[count - 1];
    return { logs, nextCursor: cursor?.id ?? null };
  }

  subscribe(id: string, listener: (entry: CaptureLog) => void): () => void {
    this.requireDevice(id);
    return this.#viewers.subscribe(id, listener);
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
