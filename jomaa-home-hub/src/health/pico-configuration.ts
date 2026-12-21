import type { DatabaseSync } from "node:sqlite";
import { Fields, parseJson } from "../json.js";
import {
  picoWiring,
  wiringFeatures,
  wiringCatalog,
  picoHardware,
  hardwareMatches,
  type PicoHardware,
  type PicoWiring,
} from "../pico-wiring.js";
import { HealthError, type ManagedDevice } from "./store.js";

interface Configuration {
  hardware: PicoHardware;
  hardwareVerified: boolean;
  features: string[];
  installId: string;
  uniqueId: string;
  transport: string;
  revision: number;
  appliedRevision: number | null;
  wiring: PicoWiring;
  reportedWiring: PicoWiring;
  celsius: number | null;
  sensorError: string | null;
}

export class PicoConfigurations {
  constructor(
    private readonly db: DatabaseSync,
    private readonly device: (id: string) => ManagedDevice,
    private readonly imageBusy: (id: string) => boolean,
    private readonly frequency: (id: string) => number | undefined,
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS pico_configuration (device_id TEXT PRIMARY KEY REFERENCES credentials(id) ON DELETE CASCADE, value TEXT NOT NULL)",
    );
  }
  get(id: string): Configuration | null {
    this.device(id);
    const row = this.db.prepare("SELECT value FROM pico_configuration WHERE device_id=?").get(id);
    return typeof row?.["value"] === "string" ? (parseJson(row["value"]) as Configuration) : null;
  }
  private save(id: string, value: Configuration) {
    this.db
      .prepare("INSERT INTO pico_configuration VALUES(?,?) ON CONFLICT(device_id) DO UPDATE SET value=excluded.value")
      .run(id, JSON.stringify(value));
    return value;
  }
  write(id: string, value: unknown) {
    const device = this.device(id);
    if (this.imageBusy(id)) throw new HealthError(409, "A firmware image update is active; wait for it to complete");
    if (device.status !== "online" && device.status !== "degraded")
      throw new HealthError(409, "This Pico is offline. Refresh after it reconnects.");
    const current = this.get(id);
    if (!current)
      throw new HealthError(409, "Install the current imaging firmware over USB to configure this Pico over Wi-Fi.");
    let wiring: PicoWiring;
    try {
      wiring = picoWiring(value, current.transport);
      wiringFeatures(current.features, wiring);
    } catch (error) {
      throw new HealthError(400, error instanceof Error ? error.message : "Invalid wiring");
    }
    return this.save(id, { ...current, revision: current.revision + 1, wiring });
  }
  report(id: string, value: unknown) {
    const f = new Fields(value, "Pico configuration report")
      .only(
        "features",
        "installId",
        "uniqueId",
        "transport",
        "appliedRevision",
        "wiring",
        "celsius",
        "sensorError",
        "hardware",
      )
      .required(
        "features",
        "installId",
        "uniqueId",
        "transport",
        "appliedRevision",
        "wiring",
        "celsius",
        "sensorError",
        "hardware",
      );
    const featureIds = f.list("features");
    const catalog = wiringCatalog().features;
    if (
      featureIds.some((id) => typeof id !== "string" || !catalog.some((feature) => feature.id === id)) ||
      new Set(featureIds).size !== featureIds.length
    )
      throw new HealthError(400, "Invalid installed Pico features");
    const features = featureIds.filter((id): id is string => typeof id === "string");
    if (!features.includes("wifi")) throw new HealthError(400, "Wi-Fi configuration requires the Wi-Fi module");
    const installId = f.string("installId");
    const uniqueId = f.string("uniqueId");
    const transport = f.string("transport");
    const appliedRevision = f.int("appliedRevision");
    const celsius = f.number("celsius");
    const sensorError = f.string("sensorError");
    if (
      !installId ||
      !/^[a-f0-9]{32}$/.test(installId) ||
      !uniqueId ||
      !/^[a-f0-9]{16}$/.test(uniqueId) ||
      (transport !== "native" && transport !== "esp8285") ||
      appliedRevision === null ||
      appliedRevision < 0 ||
      (f.value("celsius") !== null && (celsius === null || !Number.isFinite(celsius))) ||
      (f.value("sensorError") !== null && (sensorError === null || sensorError.length > 240))
    )
      throw new HealthError(400, "Invalid Pico configuration report");
    let wiring: PicoWiring;
    try {
      wiring = picoWiring(f.value("wiring"), transport);
      wiringFeatures(features, wiring);
    } catch {
      throw new HealthError(400, "Invalid reported wiring");
    }
    const hardware = picoHardware(f.value("hardware"));
    const hardwareVerified = hardwareMatches(wiring, hardware, this.frequency(id));
    const saved = this.get(id);
    const current = saved?.installId === installId ? saved : null;
    if (
      current &&
      (current.uniqueId !== uniqueId ||
        appliedRevision > current.revision ||
        JSON.stringify(current.features) !== JSON.stringify(features))
    )
      throw new HealthError(409, "Pico configuration identity or revision does not match");
    const acknowledged =
      hardwareVerified &&
      (!current || (appliedRevision === current.revision && JSON.stringify(wiring) === JSON.stringify(current.wiring)));
    const configuration = this.save(id, {
      hardware,
      hardwareVerified,
      features,
      installId,
      uniqueId,
      transport,
      revision: current?.revision ?? appliedRevision,
      appliedRevision: acknowledged ? appliedRevision : (current?.appliedRevision ?? null),
      wiring: current?.wiring ?? wiring,
      reportedWiring: wiring,
      celsius,
      sensorError,
    });
    return { revision: configuration.revision, wiring: configuration.wiring };
  }
}
