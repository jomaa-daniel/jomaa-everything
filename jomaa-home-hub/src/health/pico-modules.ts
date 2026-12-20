import { readFileSync } from "node:fs";
import { imageConfigFile } from "../picos.js";
import type { DatabaseSync } from "node:sqlite";
import { settings as hubSettings } from "../settings.js";
import { Fields, parseJson } from "../json.js";
import { picoWiring, wiringCatalog } from "../pico-wiring.js";
import { HealthError, type ManagedDevice } from "./store.js";
import type { PicoImages } from "./pico-images.js";

export function moduleReportBytes(): number {
  const config = new Fields(parseJson(readFileSync(imageConfigFile, "utf8")), "imaging settings");
  const value = new Fields(config.value("moduleRuntime"), "module runtime").int("maxReportBytes");
  if (value === null || value < 1) throw new Error("Invalid module report limit");
  return value;
}

export interface ModuleState {
  id: string;
  version: string;
  enabled: boolean;
  revision: number;
  config: Record<string, unknown>;
  instanceId: string | null;
  state: string;
  error: string | null;
  ready: boolean;
  data: Record<string, unknown>;
}
export interface ModuleReport {
  installId: string;
  bootId: string;
  ip: string | null;
  firmware: string;
  commandErrors: Record<string, string>;
  modules: ModuleState[];
  lastUpdate: { id: string; module: string; status: string; error: string | null; downloadedBytes: number } | null;
}
interface Command {
  module: string;
  revision: number;
  action: string;
  config?: Record<string, unknown>;
}
const idPattern = /^[a-f0-9]{32}$/;
const maxSmallInteger = (1 << 30) - 1;
function configuration(value: unknown, template: unknown): void {
  if (Array.isArray(template)) {
    if (!Array.isArray(value) || value.length !== template.length)
      throw new HealthError(400, "Invalid module configuration list");
    value.forEach((item, index) => {
      configuration(item, template[index]);
    });
  } else if (template !== null && typeof template === "object") {
    const expected = template as Record<string, unknown>,
      f = new Fields(value, "module configuration");
    if (!Object.keys(expected).length) {
      const object = value as Record<string, unknown>;
      if (
        Object.entries(object).some(
          ([key, item]) =>
            !/^0x[0-9a-f]{1,2}$/.test(key) ||
            !Number.isInteger(item) ||
            Number(item) < 0 ||
            Number(item) > maxSmallInteger,
        )
      )
        throw new HealthError(400, "Invalid I2C register configuration");
    } else {
      f.only(...Object.keys(expected)).required(...Object.keys(expected));
      for (const [key, item] of Object.entries(expected)) {
        const value = f.value(key);
        if (typeof item === "number" && Number.isInteger(item) && !Number.isInteger(value))
          throw new HealthError(400, "Module configuration requires a whole number: " + key);
        if (
          typeof item === "number" &&
          (/(Seconds|Milliseconds|Bytes|Hz)$/.test(key) || key === "timeoutUs" || key === "pulsesPerRevolution") &&
          Number(value) <= 0
        )
          throw new HealthError(400, "Module configuration must be positive: " + key);
        configuration(value, item);
      }
    }
  } else if (template === null) {
    if (value !== null && (!Number.isInteger(value) || Number(value) < 0 || Number(value) > maxSmallInteger))
      throw new HealthError(400, "Invalid optional configuration value");
  } else if (
    typeof value !== typeof template ||
    (typeof value === "number" && (!Number.isFinite(value) || value < 0 || value > maxSmallInteger)) ||
    (typeof value === "string" && (!value || value.length > 240))
  )
    throw new HealthError(400, "Invalid module configuration value");
}

export class PicoModules {
  constructor(
    private readonly db: DatabaseSync,
    private readonly device: (id: string) => ManagedDevice,
    private readonly touch: (id: string, bootId: string) => void,
    private readonly images: PicoImages,
    private readonly setInterval: (id: string, interval: number) => void,
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS pico_module_report (device_id TEXT PRIMARY KEY REFERENCES credentials(id), value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pico_module_command (device_id TEXT NOT NULL REFERENCES credentials(id), module TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(device_id,module)); CREATE TABLE IF NOT EXISTS pico_module_revision (device_id TEXT NOT NULL REFERENCES credentials(id), module TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(device_id,module));",
    );
  }
  get(id: string): ModuleReport | null {
    this.device(id);
    const row = this.db.prepare("SELECT value FROM pico_module_report WHERE device_id=?").get(id);
    return row ? (parseJson(String(row["value"])) as ModuleReport) : null;
  }
  pending(id: string): Command[] {
    return this.db
      .prepare("SELECT value FROM pico_module_command WHERE device_id=?")
      .all(id)
      .map((row) => parseJson(String(row["value"])) as Command);
  }
  report(id: string, value: unknown) {
    const f = new Fields(value, "module report")
      .only("installId", "bootId", "modules", "lastUpdate", "processedCommands", "ip", "firmware", "commandErrors")
      .required("installId", "bootId", "modules", "lastUpdate", "processedCommands", "ip", "firmware", "commandErrors");
    const installId = f.string("installId"),
      bootId = f.string("bootId");
    if (!installId || !idPattern.test(installId) || !bootId || !/^[a-f0-9]{16,64}$/.test(bootId))
      throw new HealthError(400, "Invalid module identity");
    const catalog = wiringCatalog().features;
    const modules = f.list("modules").map((value) => {
      const item = new Fields(value, "module state")
        .only("id", "version", "enabled", "revision", "config", "instanceId", "state", "error", "ready", "data")
        .required("id", "version", "enabled", "revision", "config", "instanceId", "state", "error", "ready", "data");
      const name = item.string("id"),
        version = item.string("version"),
        enabled = item.bool("enabled"),
        revision = item.int("revision"),
        instanceId = item.string("instanceId"),
        state = item.string("state"),
        error = item.string("error"),
        ready = item.bool("ready");
      if (
        ready === null ||
        !name ||
        !catalog.some((entry) => entry.id === name) ||
        !version ||
        !/^[a-f0-9]{64}$/.test(version) ||
        enabled === null ||
        revision === null ||
        revision < 0 ||
        (item.value("instanceId") !== null && (!instanceId || !idPattern.test(instanceId))) ||
        !state ||
        !["starting", "running", "stopped", "backoff"].includes(state) ||
        (item.value("error") !== null && (!error || error.length > 240))
      )
        throw new HealthError(400, "Invalid module state");
      new Fields(item.value("config"), "module configuration");
      const config = item.value("config") as Record<string, unknown>;
      new Fields(item.value("data"), "module state data");
      const data = item.value("data") as Record<string, unknown>;
      return {
        id: name,
        version,
        enabled,
        revision,
        config,
        instanceId,
        state,
        error,
        ready,
        data,
      } satisfies ModuleState;
    });
    if (new Set(modules.map((module) => module.id)).size !== modules.length)
      throw new HealthError(400, "Duplicate module state");
    const ip = f.string("ip"),
      firmware = f.string("firmware");
    if (
      !firmware ||
      !firmware.startsWith("jomaa-pico-health/") ||
      firmware.length > 100 ||
      (f.value("ip") !== null && (!ip || ip.length > 64))
    )
      throw new HealthError(400, "Invalid module transport report");
    new Fields(f.value("commandErrors"), "module command errors");
    const commandErrors = f.value("commandErrors") as Record<string, string>;
    if (
      Object.entries(commandErrors).some(
        ([name, error]) => !catalog.some((item) => item.id === name) || typeof error !== "string" || error.length > 240,
      )
    )
      throw new HealthError(400, "Invalid command errors");
    const report: ModuleReport = { installId, bootId, modules, lastUpdate: null, ip, firmware, commandErrors };
    if (f.value("lastUpdate") !== null) {
      const update = new Fields(f.value("lastUpdate"), "module update")
        .only("id", "module", "status", "error", "downloadedBytes")
        .required("id", "module", "status", "error", "downloadedBytes");
      const updateId = update.string("id"),
        module = update.string("module"),
        status = update.string("status"),
        error = update.string("error"),
        downloadedBytes = update.int("downloadedBytes");
      if (
        !updateId ||
        !idPattern.test(updateId) ||
        !module ||
        !catalog.some((entry) => entry.id === module) ||
        !status ||
        !["verified", "failed"].includes(status) ||
        downloadedBytes === null ||
        downloadedBytes < 0 ||
        (update.value("error") !== null && (!error || error.length > 240))
      )
        throw new HealthError(400, "Invalid module update result");
      report.lastUpdate = { id: updateId, module, status, error, downloadedBytes };
    }
    const applied = new Fields(f.value("processedCommands"), "module command acknowledgements");
    for (const command of this.pending(id))
      if ((applied.int(command.module) ?? -1) >= command.revision)
        this.db.prepare("DELETE FROM pico_module_command WHERE device_id=? AND module=?").run(id, command.module);
    this.db
      .prepare("INSERT INTO pico_module_report VALUES(?,?) ON CONFLICT(device_id) DO UPDATE SET value=excluded.value")
      .run(id, JSON.stringify(report));
    this.touch(id, bootId);
    this.images.moduleResult(id, report);
    return { commands: this.pending(id), manifest: this.images.moduleManifest(id) };
  }
  async control(id: string, name: string, value: unknown) {
    const report = this.get(id),
      device = this.device(id);
    if (!report || !["online", "degraded"].includes(device.status))
      throw new HealthError(409, "Install the module runtime and wait for this Pico to connect");
    if (!report.modules.some((module) => module.id === "wifi" && module.enabled))
      throw new HealthError(409, "Wi-Fi is stopped; restore it through USB imaging before sending commands");
    if (!wiringCatalog().features.some((entry) => entry.id === name)) throw new HealthError(400, "Unknown Pico module");
    const f = new Fields(value, "module command").only("action", "config").required("action"),
      action = f.string("action");
    if (action === "install" || action === "update") return { run: await this.images.startModule(id, name, report) };
    if (!action || !["start", "stop", "restart", "remove", "configure"].includes(action))
      throw new HealthError(400, "Invalid module action");
    const current = report.modules.find((module) => module.id === name);
    if (!current) throw new HealthError(409, "This module is not installed");
    const activeRun = this.images
      .state(id)
      .history.find((run) => ["queued", "downloading", "booting"].includes(run.status));
    if (activeRun && (activeRun.manifest.module === undefined || activeRun.manifest.module.id === name))
      throw new HealthError(409, "This module is being updated");
    let config: Record<string, unknown> | undefined;
    if (action === "configure") {
      configuration(f.value("config"), current.config);
      config = f.value("config") as Record<string, unknown>;
      if (Number(config["retryMaxSeconds"]) < Number(config["retrySeconds"]))
        throw new HealthError(400, "Maximum backoff must not be below initial backoff");
      if (name === "fan" && Number(config["startupPercent"]) > 100)
        throw new HealthError(400, "Startup duty must be at most 100 percent");
      if (name === "health") this.setInterval(id, Number(config["intervalSeconds"]));
      if (name === "i2c" && Number(config["maxDataBytes"]) > hubSettings.i2c.maxDataBytes)
        throw new HealthError(400, "Capture buffer exceeds the hub limit");
      if (name === "fan" || name === "mcp9808") {
        const wiring = this.images.configurationForModule(id);
        if (!wiring) throw new HealthError(409, "Wait for Pico configuration");
        const proposed = structuredClone(wiring.wiring);
        if (name === "fan")
          proposed.fan = {
            enabled: Boolean(config["enabled"]),
            pwm: Number(config["pwm"]),
            tach: config["tach"] === null ? null : Number(config["tach"]),
          };
        else
          proposed.sensor = {
            enabled: Boolean(config["enabled"]),
            bus: Number(config["bus"]),
            sda: Number(config["sda"]),
            scl: Number(config["scl"]),
            address: Number(config["address"]),
          };
        picoWiring(proposed, wiring.transport);
        if (JSON.stringify(proposed) !== JSON.stringify(wiring.wiring)) this.images.configureModuleWiring(id, proposed);
      }
    }
    const issued = this.db
      .prepare("SELECT revision FROM pico_module_revision WHERE device_id=? AND module=?")
      .get(id, name);
    const revision =
      Math.max(
        Number(issued?.["revision"] ?? 0),
        current.revision,
        ...this.pending(id)
          .filter((command) => command.module === name)
          .map((command) => command.revision),
      ) + 1;
    this.db
      .prepare(
        "INSERT INTO pico_module_revision VALUES(?,?,?) ON CONFLICT(device_id,module) DO UPDATE SET revision=excluded.revision",
      )
      .run(id, name, revision);
    const command: Command = { module: name, revision, action, ...(config ? { config } : {}) };
    this.db
      .prepare(
        "INSERT INTO pico_module_command VALUES(?,?,?) ON CONFLICT(device_id,module) DO UPDATE SET value=excluded.value",
      )
      .run(id, name, JSON.stringify(command));
    return { command };
  }
}
