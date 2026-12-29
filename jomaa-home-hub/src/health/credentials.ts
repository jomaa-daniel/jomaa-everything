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
function issue(write: (digest: Buffer) => void) {
  const token = randomBytes(32).toString("hex");
  write(hash(token));
  return token;
}

function status(
  revoked: boolean,
  seen: number | null,
  interval: number,
  degraded: boolean,
  now: number,
): ManagedDevice["status"] {
  if (revoked) return ReporterState.Revoked;
  if (seen === null) return ReporterState.Pending;
  const grace = Math.max(domain.health.offlineMinimumSeconds, interval * domain.health.offlineIntervals);
  if (now - seen > grace * 1000) return ReporterState.Offline;
  return degraded ? ReporterState.Degraded : ReporterState.Online;
}

function nameOf(value: unknown) {
  const name = text(value, "name", 1, 80).trim();
  if (!name) throw new HealthError(400, "name is required");
  return name;
}
function intervalOf(value: unknown) {
  return integer(value, "intervalSeconds", 15, 3600);
}
export class Credentials {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {}
  #read(row: Record<string, SQLOutputValue>): ManagedDevice {
    const interval = Number(row["interval_seconds"]);
    const latest = row["latest"] === null ? null : storedHeartbeat(String(row["latest"]));
    const lastSeen = row["last_seen"] === null ? null : Number(row["last_seen"]);
    return {
      id: String(row["id"]),
      name: String(row["name"]),
      intervalSeconds: interval,
      enrolledAt: Number(row["enrolled_at"]),
      registeredAt: row["registered_at"] === null ? null : Number(row["registered_at"]),
      lastSeen,
      latest,
      status: status(row["revoked"] === 1, lastSeen, interval, latest?.status === ReporterHealth.Degraded, this.now()),
    };
  }
  get(id: string): ManagedDevice {
    const row = this.db.prepare(deviceSelect + " WHERE c.id=?").get(id);
    if (!row) throw new HealthError(404, "device not found");
    return this.#read(row);
  }
  list() {
    return this.db
      .prepare(deviceSelect + " ORDER BY c.enrolled_at DESC, c.id")
      .all()
      .map((row) => this.#read(row));
  }
  enroll(body: Record<string, unknown>): { device: ManagedDevice; token: string } {
    allowed(body, ["id", "name", "intervalSeconds"]);
    const id = text(body["id"], "id", 3, 64);
    if (!/^[a-z0-9][a-z0-9_-]+$/.test(id)) throw new HealthError(400, "id must use lowercase letters, numbers, _ or -");
    const name = nameOf(body["name"]);
    const interval = intervalOf(body["intervalSeconds"] ?? domain.health.intervalSeconds);
    if (this.db.prepare("SELECT id FROM credentials WHERE id=?").get(id)) {
      throw new HealthError(409, "device already enrolled; rotate its credential to provision again");
    }
    const insert = this.db.prepare(
      "INSERT INTO credentials(id,name,token_hash,interval_seconds,enrolled_at) VALUES(?,?,?,?,?)",
    );
    const token = issue((digest) => {
      insert.run(id, name, digest, interval, this.now());
    });
    return { device: this.get(id), token };
  }

  authenticate(id: string, token: string): void {
    const query = this.db.prepare("SELECT token_hash FROM credentials WHERE id=? AND revoked=0");
    const digest = query.get(id)?.["token_hash"];
    if (/^[a-f0-9]{64}$/.test(token) && digest instanceof Uint8Array) {
      const actual = hash(token);
      if (actual.byteLength === digest.byteLength && timingSafeEqual(actual, digest)) return;
    }
    throw new HealthError(401, "invalid device credential");
  }

  update(id: string, body: Record<string, unknown>): ManagedDevice {
    allowed(body, ["name", "intervalSeconds"]);
    const current = this.get(id);
    const name = body["name"] === undefined ? current.name : nameOf(body["name"]);
    const interval =
      body["intervalSeconds"] === undefined ? current.intervalSeconds : intervalOf(body["intervalSeconds"]);
    this.db.prepare("UPDATE credentials SET name=?,interval_seconds=? WHERE id=?").run(name, interval, id);
    return this.get(id);
  }

  revoke(id: string): ManagedDevice {
    this.get(id);
    this.db.prepare("UPDATE credentials SET revoked=1 WHERE id=?").run(id);
    return this.get(id);
  }

  rotate(id: string): { device: ManagedDevice; token: string } {
    this.get(id);
    const token = issue((digest) => {
      this.db.prepare("UPDATE credentials SET token_hash=?,revoked=0 WHERE id=?").run(digest, id);
    });
    return { device: this.get(id), token };
  }
}
