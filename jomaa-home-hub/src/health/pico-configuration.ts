import type { PicoDebug } from "./pico-debug.js";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../database.js";
import { Fields, parseJson } from "../json.js";
import { configurationTag, isWifiTransport, PicoFeature, validFeatures } from "../pico-pins.js";
import { configuredWiring, picoDeviceWiring, wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import { HealthError, online, requireReporter, type ManagedDevice } from "./reporter.js";
import { isDeepStrictEqual } from "node:util";

type Configuration = ReturnType<typeof readReport> & { revision: number; reportedWiring: PicoWiring };

function readReport(f: Fields) {
  const ids = f.list("features");
  if (!validFeatures(ids, wiringCatalog().features)) throw new HealthError(400, "Invalid installed Pico features");
  if (!ids.includes(PicoFeature.Health) || !ids.includes(PicoFeature.Wifi))
    throw new HealthError(400, "Wi-Fi configuration requires an imaged health reporter");
  const features = Array.from(ids);
  const installId = f.string("installId");
  const uniqueId = f.string("uniqueId");
  const transport = f.string("transport");
  if (!isWifiTransport(transport)) throw new HealthError(400, "Invalid Pico transport");
  const appliedRevision = f.int("appliedRevision");
  const celsius = f.number("celsius");
  const sensorError = f.string("sensorError");
  const invalid = () => new HealthError(400, "Invalid Pico configuration report");
  if (!installId || !/^[a-f0-9]{32}$/.test(installId)) throw invalid();
  if (!uniqueId || !/^[a-f0-9]{16}$/.test(uniqueId)) throw invalid();
  if (appliedRevision === null || appliedRevision < 0) throw invalid();
  if (celsius !== null && !Number.isFinite(celsius)) throw invalid();
  if (sensorError !== null && sensorError.length > 240) throw invalid();
  try {
    const wiring = picoDeviceWiring(f.value("wiring"), transport, features);
    return { features, installId, uniqueId, transport, appliedRevision, wiring, celsius, sensorError };
  } catch {
    throw new HealthError(400, "Invalid reported wiring");
  }
}

/** Only the same installation and exact desired pins can acknowledge a pending edit. */
function reconcile(previous: Configuration | null, incoming: ReturnType<typeof readReport>): Configuration {
  const { wiring: reportedWiring, appliedRevision } = incoming;
  if (previous === null || incoming.installId !== previous.installId)
    return { ...incoming, revision: appliedRevision, reportedWiring };
  const { uniqueId, transport, features, revision, wiring } = previous;
  const sameImage =
    incoming.uniqueId === uniqueId &&
    incoming.transport === transport &&
    isDeepStrictEqual(features, incoming.features);
  if (!sameImage || appliedRevision > revision)
    throw new HealthError(409, "Pico configuration identity or revision does not match");
  const desired = appliedRevision === revision;
  const matches = isDeepStrictEqual(reportedWiring, desired ? wiring : previous.reportedWiring);
  if (appliedRevision === previous.appliedRevision) {
    if (!matches) throw new HealthError(409, "Reported wiring conflicts with the acknowledged revision");
  } else if (!desired || !matches) return previous;
  return { ...incoming, wiring, revision, reportedWiring };
}

function requestWiring(value: unknown, saved: Configuration, tag?: string) {
  if (tag !== undefined && tag !== configurationTag(saved))
    throw new HealthError(412, "The Pico image or wiring changed. Refresh and review the connections before saving.");
  if (saved.revision === Number.MAX_SAFE_INTEGER) throw new HealthError(409, "Pico revision exhausted");
  try {
    const wiring = configuredWiring(value, saved.transport, saved.features);
    return { ...saved, wiring, revision: saved.revision + 1 };
  } catch (error) {
    throw new HealthError(400, error instanceof Error ? error.message : "Invalid wiring");
  }
}

const schema = `CREATE TABLE IF NOT EXISTS pico_configuration (
      device_id TEXT PRIMARY KEY REFERENCES credentials(id) ON DELETE CASCADE,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS retired_pico_installations (
      device_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
      install_id TEXT NOT NULL,
      PRIMARY KEY(device_id, install_id)
    )`;

export class PicoConfigurations {
  constructor(
    private readonly db: DatabaseSync,
    private readonly device: (id: string) => ManagedDevice,
    private readonly debug: Pick<PicoDebug, "report">,
  ) {
    db.exec(schema);
  }
  inventory(id: string) {
    const state = this.#stored(id);
    if (!state) return { uniqueId: undefined, configuration: null, conflict: false };
    const { uniqueId, appliedRevision, revision, wiring, reportedWiring } = state;
    const conflict = appliedRevision === revision && !isDeepStrictEqual(wiring, reportedWiring);
    return { uniqueId, configuration: conflict ? null : state, conflict };
  }
  get(id: string): Configuration | null {
    this.device(id);
    return this.#current(id);
  }
  #current(id: string) {
    const { configuration, conflict } = this.inventory(id);
    if (conflict) throw new HealthError(409, "Stored Pico wiring conflicts with the acknowledged revision");
    return configuration;
  }
  #stored(id: string) {
    const row = this.db.prepare("SELECT value FROM pico_configuration WHERE device_id=?").get(id);
    if (!row) return null;
    const { value } = row;
    if (typeof value !== "string") throw new Error("Invalid stored Pico configuration");
    const data = new Fields(parseJson(value), "stored Pico configuration");
    const saved = readReport(data);
    const revision = data.int("revision");
    if (revision === null || revision < saved.appliedRevision) throw new Error("Invalid stored Pico revision");
    const reportedWiring = picoDeviceWiring(data.value("reportedWiring"), saved.transport, saved.features);
    return { ...saved, revision, reportedWiring };
  }
  #save(id: string, state: Configuration) {
    const write = this.db.prepare(`INSERT INTO pico_configuration (device_id,value) VALUES (?,?)
       ON CONFLICT(device_id) DO UPDATE SET value=excluded.value`);
    write.run(id, JSON.stringify(state));
    return state;
  }
  write(id: string, value: unknown, ifMatch?: string) {
    return transaction(this.db, () => {
      if (!online(this.device(id))) throw new HealthError(409, "This Pico is offline. Refresh after it reconnects.");
      const saved = this.#current(id);
      if (!saved)
        throw new HealthError(409, "Install the current imaging firmware over USB to configure this Pico over Wi-Fi.");
      return this.#save(id, requestWiring(value, saved, ifMatch));
    });
  }
  #replace(id: string, current: string, incoming: string) {
    const retired = this.db.prepare("SELECT 1 FROM retired_pico_installations WHERE device_id=? AND install_id=?");
    if (retired.get(id, incoming)) throw new HealthError(409, "This Pico installation has been replaced");
    this.db.prepare("INSERT INTO retired_pico_installations(device_id, install_id) VALUES(?,?)").run(id, current);
  }
  report(id: string, value: unknown) {
    requireReporter(this.device(id));
    const fields = new Fields(value, "Pico configuration report");
    const incoming = readReport(fields);
    fields.only(...Object.keys(incoming), "debug").required(...Object.keys(incoming));
    return transaction(this.db, () => {
      const previous = this.#stored(id);
      if (previous && previous.installId !== incoming.installId)
        this.#replace(id, previous.installId, incoming.installId);
      const next = reconcile(previous, incoming);
      const { revision, wiring } = next;
      const response = { revision, wiring, debug: null };
      if (next === previous) return response;
      this.#save(id, next);
      if (next.appliedRevision !== revision) return response;
      const samples = fields.has("debug") ? fields.value("debug") : undefined;
      return { revision, wiring, debug: this.debug.report(id, samples, next.installId, revision) };
    });
  }
}
