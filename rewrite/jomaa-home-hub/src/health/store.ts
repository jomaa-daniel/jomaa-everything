import type { DatabaseSync } from "node:sqlite";
import { domain } from "../domain-settings.js";
import { PicoConfigurations } from "./pico-configuration.js";
import { FanStore } from "./fan.js";
import { I2CStore } from "./i2c.js";
import { Credentials } from "./credentials.js";
import { ReporterHistory } from "./history.js";
import { openHealth } from "./schema.js";
import { online, type ManagedDevice } from "./reporter.js";
export { HealthError, heartbeat, type Heartbeat, type ManagedDevice } from "./reporter.js";

export class HealthStore {
  readonly #db: DatabaseSync;
  readonly #credentials: Credentials;
  readonly #history: ReporterHistory;
  readonly i2c: I2CStore;
  readonly fan: FanStore;
  readonly configurations: PicoConfigurations;
  now: () => number = Date.now;

  constructor(
    path: string,
    readonly retentionDays = domain.health.retentionDays,
  ) {
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650)
      throw new Error("HEALTH_RETENTION_DAYS must be a whole number from 1 to 3650");
    const now = () => this.now();
    this.#db = openHealth(path);
    try {
      this.#credentials = new Credentials(this.#db, now);
      const device = (id: string) => this.#credentials.get(id);
      this.#history = new ReporterHistory(this.#db, this.#credentials, now);
      this.i2c = new I2CStore(this.#db, device, now);
      this.fan = new FanStore(this.#db, device, now);
      this.configurations = new PicoConfigurations(this.#db, device);
      this.prune();
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }
  enroll(body: Record<string, unknown>) {
    return this.#credentials.enroll(body);
  }
  update(id: string, body: Record<string, unknown>) {
    return this.#credentials.update(id, body);
  }
  get(id: string) {
    return this.#credentials.get(id);
  }
  authenticate(id: string, token: string) {
    this.#credentials.authenticate(id, token);
  }
  revoke(id: string) {
    return this.#credentials.revoke(id);
  }
  rotate(id: string) {
    return this.#credentials.rotate(id);
  }
  record(id: string, body: Record<string, unknown>) {
    return this.#history.record(id, body);
  }
  logs(id: string, limit?: number, before?: number) {
    return this.#history.logs(id, limit, before);
  }
  list() {
    return this.#credentials.list().map((device) => {
      const fan = this.fan.forDevice(device);
      const capabilities = fan ? ["Health reporting", "PWM fan control"] : ["Health reporting"];
      return { ...device, fan, capabilities };
    });
  }
  #board(device: ManagedDevice) {
    const { id, name, status, latest } = device;
    const configuration = this.configurations.get(id);
    const uniqueId = configuration?.uniqueId ?? /^pico-([0-9a-f]{16})$/.exec(id)?.[1] ?? null;
    return {
      id,
      name,
      status,
      uniqueId,
      ip: latest?.ip ?? null,
      configuration,
      fanInverted: this.fan.forDevice(device)?.report.inverted ?? null,
    };
  }
  picos() {
    const candidates = this.#credentials
      .list()
      .filter((device) => device.latest?.firmware.startsWith("jomaa-pico-health/"));
    const toBoard = (device: ManagedDevice) => this.#board(device);
    const boards = new Map<string | ManagedDevice, ReturnType<typeof toBoard>>();
    for (const device of candidates) {
      const board = toBoard(device);
      const key = board.uniqueId ?? device;
      const previous = boards.get(key);
      if (previous && online(previous) && (!online(device) || previous.configuration)) continue;
      boards.set(key, board);
    }
    return [...boards.values()];
  }
  prune() {
    const cutoff = this.now() - this.retentionDays * 86400_000;
    this.#history.prune(cutoff);
    this.i2c.prune(cutoff);
  }
  close() {
    this.#db.close();
  }
}
