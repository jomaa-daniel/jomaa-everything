import type { DatabaseSync } from "node:sqlite";
import { Fields, parseJson } from "../json.js";
import { isWifiTransport, PicoFeature, validFeatures, type WifiTransport } from "../pico-pins.js";
import { configuredWiring, picoDeviceWiring, wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import { HealthError, online, type ManagedDevice } from "./reporter.js";
import { isDeepStrictEqual } from "node:util";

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

const reportFields = [
  "features",
  "installId",
  "uniqueId",
  "transport",
  "appliedRevision",
  "wiring",
  "celsius",
  "sensorError",
];

/** Only the same installation and exact desired pins can acknowledge a pending edit. */
function reconcile(previous: Configuration | null, incoming: ReturnType<typeof readReport>): Configuration {
  const reportedWiring = incoming.wiring;
  if (!previous || previous.installId !== incoming.installId)
    return { ...incoming, reportedWiring, revision: incoming.appliedRevision };
  const sameDevice = previous.uniqueId === incoming.uniqueId && previous.transport === incoming.transport;
  const { revision, wiring } = previous;
  if (!sameDevice || incoming.appliedRevision > revision || !isDeepStrictEqual(previous.features, incoming.features))
    throw new HealthError(409, "Pico configuration identity or revision does not match");
  const applied = revision === incoming.appliedRevision && isDeepStrictEqual(reportedWiring, wiring);
  return {
    ...incoming,
    revision,
    wiring,
    reportedWiring,
    appliedRevision: applied ? revision : previous.appliedRevision,
  };
}

export class PicoConfigurations {
  constructor(
    private readonly db: DatabaseSync,
    private readonly device: (id: string) => ManagedDevice,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS pico_configuration (
      device_id TEXT PRIMARY KEY REFERENCES credentials(id) ON DELETE CASCADE,
      value TEXT NOT NULL
    )`);
  }
  get(id: string): Configuration | null {
    this.device(id);
    return this.#read(id);
  }
  #read(id: string) {
    const row = this.db.prepare("SELECT value FROM pico_configuration WHERE device_id=?").get(id);
    if (!row) return null;
    const raw = row["value"];
    if (typeof raw !== "string") throw new Error("Invalid stored Pico configuration");
    const fields = new Fields(parseJson(raw), "stored Pico configuration");
    const state = readReport(fields);
    const revision = fields.int("revision");
    if (revision === null || state.appliedRevision > revision) throw new Error("Invalid stored Pico revision");
    const reportedWiring = picoDeviceWiring(fields.value("reportedWiring"), state.transport, state.features);
    return { ...state, revision, reportedWiring };
  }
  #save(id: string, state: Configuration) {
    this.db
      .prepare(
        `INSERT INTO pico_configuration (device_id,value) VALUES (?,?)
      ON CONFLICT (device_id) DO UPDATE SET value=excluded.value`,
      )
      .run(id, JSON.stringify(state));
    return state;
  }
  write(id: string, value: unknown) {
    if (!online(this.device(id))) throw new HealthError(409, "This Pico is offline. Refresh after it reconnects.");
    const saved = this.#read(id);
    if (!saved)
      throw new HealthError(409, "Install the current imaging firmware over USB to configure this Pico over Wi-Fi.");
    const { transport, features, revision } = saved;
    if (revision === Number.MAX_SAFE_INTEGER) throw new HealthError(409, "Pico revision exhausted");
    let desired: PicoWiring;
    try {
      desired = configuredWiring(value, transport, features);
    } catch (reason) {
      throw new HealthError(400, reason instanceof Error ? reason.message : "Invalid wiring");
    }
    return this.#save(id, { ...saved, wiring: desired, revision: revision + 1 });
  }
  report(id: string, value: unknown) {
    const fields = new Fields(value, "Pico configuration report").only(...reportFields).required(...reportFields);
    const incoming = readReport(fields);
    const next = reconcile(this.get(id), incoming);
    const { revision, wiring } = this.#save(id, next);
    return { revision, wiring };
  }
}
