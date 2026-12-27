import type { DatabaseSync } from "node:sqlite";
import { Fields, parseJson } from "../json.js";
import { isWifiTransport, PicoFeature, validFeatures, type WifiTransport } from "../pico-pins.js";
import { configuredWiring, picoDeviceWiring, wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import { HealthError, type ManagedDevice } from "./store.js";

interface Configuration {
  features: string[];
  installId: string;
  uniqueId: string;
  transport: WifiTransport;
  revision: number;
  appliedRevision: number;
  wiring: PicoWiring;
  reportedWiring: PicoWiring;
  celsius: number | null;
  sensorError: string | null;
}

function readReport(f: Fields) {
  const ids = f.list("features");
  if (!validFeatures(ids, wiringCatalog().features)) throw new HealthError(400, "Invalid installed Pico features");
  const features = [...ids];
  if (!features.includes(PicoFeature.Health) || !features.includes(PicoFeature.Wifi))
    throw new HealthError(400, "Wi-Fi configuration requires an imaged health reporter");
  const installId = f.string("installId");
  const uniqueId = f.string("uniqueId");
  const transport = f.string("transport");
  if (!isWifiTransport(transport)) throw new HealthError(400, "Invalid Pico transport");
  const appliedRevision = f.int("appliedRevision");
  const celsius = f.number("celsius");
  const sensorError = f.string("sensorError");
  if (
    !installId ||
    !/^[a-f0-9]{32}$/.test(installId) ||
    !uniqueId ||
    !/^[a-f0-9]{16}$/.test(uniqueId) ||
    appliedRevision === null ||
    appliedRevision < 0 ||
    (f.value("celsius") !== null && (celsius === null || !Number.isFinite(celsius))) ||
    (f.value("sensorError") !== null && (sensorError === null || sensorError.length > 240))
  )
    throw new HealthError(400, "Invalid Pico configuration report");
  try {
    const wiring = picoDeviceWiring(f.value("wiring"), transport, features);
    return { features, installId, uniqueId, transport, appliedRevision, wiring, celsius, sensorError };
  } catch {
    throw new HealthError(400, "Invalid reported wiring");
  }
}

export class PicoConfigurations {
  constructor(
    private readonly db: DatabaseSync,
    private readonly device: (id: string) => ManagedDevice,
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS pico_configuration (device_id TEXT PRIMARY KEY REFERENCES credentials(id) ON DELETE CASCADE, value TEXT NOT NULL)",
    );
  }
  get(id: string): Configuration | null {
    this.device(id);
    const row = this.db.prepare("SELECT value FROM pico_configuration WHERE device_id=?").get(id);
    if (!row) return null;
    const value = row["value"];
    if (typeof value !== "string") throw new Error("Invalid stored Pico configuration");
    const fields = new Fields(parseJson(value), "stored Pico configuration");
    const details = readReport(fields);
    const revision = fields.int("revision");
    if (revision === null || revision < details.appliedRevision) throw new Error("Invalid stored Pico revision");
    return {
      ...details,
      revision,
      reportedWiring: picoDeviceWiring(fields.value("reportedWiring"), details.transport, details.features),
    };
  }
  private save(id: string, value: Configuration) {
    this.db
      .prepare("INSERT INTO pico_configuration VALUES(?,?) ON CONFLICT(device_id) DO UPDATE SET value=excluded.value")
      .run(id, JSON.stringify(value));
    return value;
  }
  write(id: string, value: unknown) {
    const device = this.device(id);
    if (device.status !== "online" && device.status !== "degraded")
      throw new HealthError(409, "This Pico is offline. Refresh after it reconnects.");
    const current = this.get(id);
    if (!current)
      throw new HealthError(409, "Install the current imaging firmware over USB to configure this Pico over Wi-Fi.");
    let wiring: PicoWiring;
    try {
      wiring = configuredWiring(value, current.transport, current.features);
    } catch (error) {
      throw new HealthError(400, error instanceof Error ? error.message : "Invalid wiring");
    }
    return this.save(id, { ...current, revision: current.revision + 1, wiring });
  }
  report(id: string, value: unknown) {
    const f = new Fields(value, "Pico configuration report")
      .only("features", "installId", "uniqueId", "transport", "appliedRevision", "wiring", "celsius", "sensorError")
      .required(
        "features",
        "installId",
        "uniqueId",
        "transport",
        "appliedRevision",
        "wiring",
        "celsius",
        "sensorError",
      );
    const details = readReport(f);
    const { features, uniqueId, installId, appliedRevision, wiring } = details;
    const saved = this.get(id);
    const current = saved?.installId === installId ? saved : null;
    if (
      current &&
      (current.uniqueId !== uniqueId ||
        current.transport !== details.transport ||
        appliedRevision > current.revision ||
        JSON.stringify(current.features) !== JSON.stringify(features))
    )
      throw new HealthError(409, "Pico configuration identity or revision does not match");
    const acknowledged =
      !current || (appliedRevision === current.revision && JSON.stringify(wiring) === JSON.stringify(current.wiring));
    const configuration = this.save(id, {
      ...details,
      revision: current?.revision ?? appliedRevision,
      appliedRevision: acknowledged ? appliedRevision : current.appliedRevision,
      wiring: current?.wiring ?? wiring,
      reportedWiring: wiring,
    });
    return { revision: configuration.revision, wiring: configuration.wiring };
  }
}
