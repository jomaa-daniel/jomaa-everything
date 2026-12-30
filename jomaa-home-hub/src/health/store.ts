import type { DatabaseSync } from "node:sqlite";
import { domain } from "../domain-settings.js";
import { PicoDebug } from "./pico-debug.js";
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
  readonly enroll;
  readonly update;
  readonly get;
  readonly authenticate;
  readonly record;
  readonly logs;
  readonly debug = new PicoDebug(this);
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
      const credentials = new Credentials(this.#db, now);
      this.#credentials = credentials;
      this.enroll = credentials.enroll.bind(credentials);
      this.update = credentials.update.bind(credentials);
      this.get = credentials.get.bind(credentials);
      this.authenticate = credentials.authenticate.bind(credentials);
      const history = new ReporterHistory(this.#db, credentials, now);
      this.#history = history;
      this.record = history.record.bind(history);
      this.logs = history.logs.bind(history);
      this.i2c = new I2CStore(this.#db, this.get, now);
      this.fan = new FanStore(this.#db, this.get, now);
      this.configurations = new PicoConfigurations(this.#db, this.get, this.debug);
      this.prune();
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }
  #changeCredential<T>(id: string, apply: (credentials: Credentials) => T) {
    const result = apply(this.#credentials);
    this.debug.retire(id);
    return result;
  }
  revoke(id: string) {
    return this.#changeCredential(id, (owner) => owner.revoke(id));
  }
  rotate(id: string) {
    return this.#changeCredential(id, (owner) => owner.rotate(id));
  }
  list() {
    return this.#credentials.list().map((device) => {
      const fan = this.fan.forDevice(device);
      const capabilities = fan ? ["Health reporting", "PWM fan control"] : ["Health reporting"];
      return { ...device, fan, capabilities };
    });
  }
  picos() {
    const describe = (device: ManagedDevice) => {
      const { id, name, status, latest } = device;
      const { configuration, uniqueId: reportedId } = this.configurations.inventory(id);
      const uniqueId = reportedId ?? /^pico-([0-9a-f]{16})$/.exec(id)?.[1] ?? null;
      return {
        id,
        name,
        status,
        uniqueId,
        ip: latest?.ip ?? null,
        configuration,
        fanInverted: this.fan.forDevice(device)?.report.inverted ?? null,
      };
    };
    const boards = new Map<string | ManagedDevice, ReturnType<typeof describe>>();
    for (const device of this.#credentials.list()) {
      if (!device.latest?.firmware.startsWith("jomaa-pico-health/")) continue;
      const board = describe(device);
      const key = board.uniqueId ?? device;
      const old = boards.get(key);
      if (!old || !online(old) || (online(board) && !old.configuration)) boards.set(key, board);
    }
    return [...boards.values()];
  }
  prune() {
    const cutoff = this.now() - this.retentionDays * 86400_000;
    this.#history.prune(cutoff);
    this.i2c.prune(cutoff);
  }
  close() {
    this.debug.close();
    this.#db.close();
  }
}
