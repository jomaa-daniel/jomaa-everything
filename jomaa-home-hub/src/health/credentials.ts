import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { domain } from "../domain-settings.js";
import {
  HealthError,
  allowed,
  integer,
  text,
  ReporterState,
  ReporterHealth,
  storedHeartbeat,
  type ManagedDevice,
} from "./reporter.js";

const deviceSelect = `SELECT c.id, c.name, c.interval_seconds, c.revoked, c.enrolled_at,
  d.registered_at, d.last_seen, d.latest FROM credentials c LEFT JOIN devices d ON d.id = c.id`;
const hash = (token: string) => createHash("sha256").update(token).digest();
function issue() {
  const token = randomBytes(32).toString("hex");
  return { token, digest: hash(token) };
}

function status(device: Omit<ManagedDevice, "status">, revoked: boolean, now: number): ReporterState {
  if (revoked) return ReporterState.Revoked;
  const { lastSeen, intervalSeconds, latest } = device;
  if (lastSeen === null) return ReporterState.Pending;
  const { offlineMinimumSeconds, offlineIntervals } = domain.health;
  const grace = Math.max(offlineMinimumSeconds, intervalSeconds * offlineIntervals);
  if (now - lastSeen > grace * 1000) return ReporterState.Offline;
  return latest?.status === ReporterHealth.Degraded ? ReporterState.Degraded : ReporterState.Online;
}

function reporterSettings(name: unknown, interval: unknown, current?: ManagedDevice) {
  const label = current && name === undefined ? current.name : reporterName(name);
  const seconds =
    current && interval === undefined ? current.intervalSeconds : integer(interval, "intervalSeconds", 15, 3600);
  return { label, seconds };
}
function reporterName(value: unknown) {
  const trimmed = text(value, "name", 1, 80).trim();
  if (!trimmed) throw new HealthError(400, "name is required");
  return trimmed;
}
export class Credentials {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {}
  #read(row: Record<string, SQLOutputValue>): ManagedDevice {
    const { id, name, interval_seconds, enrolled_at, registered_at, last_seen, latest, revoked } = row;
    const time = (value: SQLOutputValue | undefined) => (value === null ? null : Number(value));
    const device = {
      id: String(id),
      name: String(name),
      intervalSeconds: Number(interval_seconds),
      enrolledAt: Number(enrolled_at),
      registeredAt: time(registered_at),
      lastSeen: time(last_seen),
      latest: latest === null ? null : storedHeartbeat(String(latest)),
    };
    return { ...device, status: status(device, revoked === 1, this.now()) };
  }
  get(id: string): ManagedDevice {
    const row = this.db.prepare(deviceSelect + " WHERE c.id=?").get(id);
    if (!row) throw new HealthError(404, "device not found");
    return this.#read(row);
  }
  list() {
    const rows = this.db.prepare(deviceSelect + " ORDER BY c.enrolled_at DESC, c.id").all();
    return rows.map((row) => this.#read(row));
  }
  enroll(body: Record<string, unknown>): { device: ManagedDevice; token: string } {
    allowed(body, ["id", "name", "intervalSeconds"]);
    const id = text(body["id"], "id", 3, 64);
    if (!/^[a-z0-9][a-z0-9_-]+$/.test(id)) throw new HealthError(400, "id must use lowercase letters, numbers, _ or -");
    const { label, seconds } = reporterSettings(body["name"], body["intervalSeconds"] ?? domain.health.intervalSeconds);
    const { token, digest } = issue();
    const result = this.db
      .prepare(
        `INSERT INTO credentials(id,name,token_hash,interval_seconds,enrolled_at)
      VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
      )
      .run(id, label, digest, seconds, this.now());
    if (!result.changes)
      throw new HealthError(409, "device already enrolled; rotate its credential to provision again");
    return { device: this.get(id), token };
  }

  authenticate(id: string, token: string): void {
    const query = this.db.prepare("SELECT token_hash FROM credentials WHERE id=? AND revoked=0");
    const stored = query.get(id)?.["token_hash"];
    const denied = () => new HealthError(401, "invalid device credential");
    if (!(stored instanceof Uint8Array) || !/^[a-f0-9]{64}$/.test(token)) throw denied();
    const candidate = hash(token);
    if (candidate.byteLength !== stored.byteLength || !timingSafeEqual(candidate, stored)) throw denied();
  }

  update(id: string, body: Record<string, unknown>): ManagedDevice {
    allowed(body, ["name", "intervalSeconds"]);
    const { label, seconds } = reporterSettings(body["name"], body["intervalSeconds"], this.get(id));
    this.db.prepare("UPDATE credentials SET name=?,interval_seconds=? WHERE id=?").run(label, seconds, id);
    return this.get(id);
  }

  revoke(id: string): ManagedDevice {
    this.get(id);
    this.db.prepare("UPDATE credentials SET revoked=1 WHERE id=?").run(id);
    return this.get(id);
  }

  rotate(id: string): { device: ManagedDevice; token: string } {
    this.get(id);
    const { token, digest } = issue();
    this.db.prepare("UPDATE credentials SET token_hash=?,revoked=0 WHERE id=?").run(digest, id);
    return { device: this.get(id), token };
  }
}
