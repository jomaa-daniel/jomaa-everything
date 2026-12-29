import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { transaction } from "../database.js";
import { domain } from "../domain-settings.js";
import type { Credentials } from "./credentials.js";
import { HealthError, requireReporter, heartbeat, integer, storedHeartbeat } from "./reporter.js";

export enum HistoryTable {
  Health = "health_logs",
  I2C = "i2c_logs",
}

/** A device's newest log page ends at an exclusive cursor, in both history tables. */
export function logPage<T extends { id: number }>(
  db: DatabaseSync,
  table: HistoryTable,
  device: string,
  limit: number,
  before: number | undefined,
  decode: (row: Record<string, SQLOutputValue>) => T,
) {
  const cursor = before === undefined ? Number.MAX_SAFE_INTEGER : integer(before, "before", 1);
  const query = db.prepare(`SELECT * FROM ${table} WHERE device_id=? AND id<? ORDER BY id DESC LIMIT ?`);
  const logs = query.all(device, cursor, limit).map(decode);
  return { logs, nextCursor: logs[limit - 1]?.id ?? null };
}

/** Registration, report history and the sequence watermark commit together. */
export class ReporterHistory {
  constructor(
    private readonly db: DatabaseSync,
    private readonly credentials: Credentials,
    private readonly now: () => number,
  ) {}
  record(id: string, body: Record<string, unknown>) {
    const ping = heartbeat(body);
    return transaction(this.db, () => {
      const device = requireReporter(this.credentials.get(id));
      const boot = this.db.prepare("SELECT sequence FROM boots WHERE device_id=? AND boot_id=?").get(id, ping.bootId);
      const nextIntervalSeconds = device.intervalSeconds;
      if (typeof boot?.["sequence"] === "number" && ping.sequence <= boot["sequence"])
        return { duplicate: true, registered: false, nextIntervalSeconds };
      if (boot && device.latest?.bootId !== ping.bootId) throw new HealthError(409, "This boot has been replaced");
      const now = this.now();
      if (device.lastSeen !== null && now - device.lastSeen < domain.health.reportMinimumMs)
        throw new HealthError(429, "health reports must be at least five seconds apart");
      const payload = JSON.stringify(ping);
      this.db
        .prepare(
          `INSERT INTO devices(id,registered_at,last_seen,latest) VALUES(?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen, latest=excluded.latest`,
        )
        .run(id, now, now, payload);
      this.db.prepare("INSERT INTO health_logs(device_id,received_at,payload) VALUES(?,?,?)").run(id, now, payload);
      this.db
        .prepare(
          `INSERT INTO boots(device_id,boot_id,sequence) VALUES(?,?,?)
        ON CONFLICT(device_id,boot_id) DO UPDATE SET sequence=excluded.sequence`,
        )
        .run(id, ping.bootId, ping.sequence);

      return { registered: device.registeredAt === null, duplicate: false, nextIntervalSeconds };
    });
  }
  logs(id: string, limit = domain.health.logLimit, before?: number) {
    this.credentials.get(id);
    integer(limit, "limit", 1, domain.health.logMax);
    return logPage(this.db, HistoryTable.Health, id, limit, before, (row) => ({
      id: Number(row["id"]),
      receivedAt: Number(row["received_at"]),
      heartbeat: storedHeartbeat(String(row["payload"])),
    }));
  }

  prune(cutoff: number) {
    this.db.prepare("DELETE FROM health_logs WHERE received_at<?").run(cutoff);
  }
}
