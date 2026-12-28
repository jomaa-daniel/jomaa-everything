import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../database.js";
import { domain } from "../domain-settings.js";
import type { Credentials } from "./credentials.js";
import { HealthError, ReporterState, heartbeat, integer, storedHeartbeat, type Heartbeat } from "./reporter.js";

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
      const device = this.credentials.get(id);
      if (device.status === ReporterState.Revoked) throw new HealthError(401, "invalid device credential");
      const boot = this.db.prepare("SELECT sequence FROM boots WHERE device_id=? AND boot_id=?").get(id, ping.bootId);
      const nextIntervalSeconds = device.intervalSeconds;
      if (typeof boot?.["sequence"] === "number" && ping.sequence <= boot["sequence"])
        return { duplicate: true, registered: false, nextIntervalSeconds };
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
  logs(
    id: string,
    limit = domain.health.logLimit,
    before?: number,
  ): { logs: { id: number; receivedAt: number; heartbeat: Heartbeat }[]; nextCursor: number | null } {
    this.credentials.get(id);
    integer(limit, "limit", 1, domain.health.logMax);
    if (before !== undefined) integer(before, "before", 1, Number.MAX_SAFE_INTEGER);
    const rows = this.db
      .prepare(
        `SELECT id,received_at,payload FROM health_logs
      WHERE device_id=? AND id<? ORDER BY id DESC LIMIT ?`,
      )
      .all(id, before ?? Number.MAX_SAFE_INTEGER, limit);
    const logs = rows.map((r) => ({
      id: Number(r["id"]),
      receivedAt: Number(r["received_at"]),
      heartbeat: storedHeartbeat(String(r["payload"])),
    }));
    return { logs, nextCursor: logs.length === limit ? (logs.at(-1)?.id ?? null) : null };
  }

  prune(cutoff: number) {
    this.db.prepare("DELETE FROM health_logs WHERE received_at<?").run(cutoff);
  }
}
