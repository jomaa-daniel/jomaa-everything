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
    (celsius !== null && !Number.isFinite(celsius)) ||
    (sensorError !== null && sensorError.length > 240)
  )
    throw new HealthError(400, "Invalid Pico configuration report");
  try {
    const wiring = picoDeviceWiring(f.value("wiring"), transport, features);
    return { features, installId, uniqueId, transport, appliedRevision, wiring, celsius, sensorError };
  } catch {
    throw new HealthError(400, "Invalid reported wiring");
  }
}

/** Only the same installation and exact desired pins can acknowledge a pending edit. */
function reconcile(previous: Configuration | null, incoming: ReturnType<typeof readReport>): Configuration {
  const reportedWiring = incoming.wiring;
  if (!previous || previous.installId !== incoming.installId)
    return { ...incoming, reportedWiring, revision: incoming.appliedRevision };
  const sameDevice = previous.uniqueId === incoming.uniqueId && previous.transport === incoming.transport;
  const { revision, wiring } = previous;
  if (!sameDevice || incoming.appliedRevision > revision || !isDeepStrictEqual(previous.features, incoming.features))
    throw new HealthError(409, "Pico configuration identity or revision does not match");
  // A delayed retry can ask for the current command but cannot undo its acknowledgement.
  if (incoming.appliedRevision < previous.appliedRevision) return previous;
  if (incoming.appliedRevision === previous.appliedRevision) {
    const acknowledged = previous.appliedRevision === revision ? wiring : previous.reportedWiring;
    if (!isDeepStrictEqual(reportedWiring, acknowledged))
      throw new HealthError(409, "Reported wiring conflicts with the acknowledged revision");
  } else if (incoming.appliedRevision !== revision || !isDeepStrictEqual(reportedWiring, wiring)) {
    return previous;
  }
  return { ...incoming, revision, wiring, reportedWiring };
}

export class PicoConfigurations {
  constructor(
    private readonly db: DatabaseSync,
    private readonly device: (id: string) => ManagedDevice,
    private readonly debug: Pick<PicoDebug, "report">,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS pico_configuration (
      device_id TEXT PRIMARY KEY REFERENCES credentials(id) ON DELETE CASCADE,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS retired_pico_installations (
      device_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
      install_id TEXT NOT NULL,
      PRIMARY KEY(device_id, install_id)
    )`);
  }
  inventory(id: string) {
    const state = this.#stored(id);
    const conflict =
      state !== null &&
      state.appliedRevision === state.revision &&
      !isDeepStrictEqual(state.wiring, state.reportedWiring);
    return { uniqueId: state?.uniqueId, configuration: conflict ? null : state, conflict };
  }
  get(id: string): Configuration | null {
    this.device(id);
    const { configuration, conflict } = this.inventory(id);
    if (conflict) throw new HealthError(409, "Stored Pico wiring conflicts with the acknowledged revision");
    return configuration;
  }
  #stored(id: string) {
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
  write(id: string, value: unknown, ifMatch?: string) {
    return transaction(this.db, () => {
      if (!online(this.device(id))) throw new HealthError(409, "This Pico is offline. Refresh after it reconnects.");
      const saved = this.get(id);
      if (!saved)
        throw new HealthError(409, "Install the current imaging firmware over USB to configure this Pico over Wi-Fi.");
      if (ifMatch !== undefined && ifMatch !== configurationTag(saved))
        throw new HealthError(
          412,
          "The Pico image or wiring changed. Refresh and review the connections before saving.",
        );
      const { transport, features, revision } = saved;
      if (revision === Number.MAX_SAFE_INTEGER) throw new HealthError(409, "Pico revision exhausted");
      let desired: PicoWiring;
      try {
        desired = configuredWiring(value, transport, features);
      } catch (reason) {
        throw new HealthError(400, reason instanceof Error ? reason.message : "Invalid wiring");
      }
      return this.#save(id, { ...saved, wiring: desired, revision: revision + 1 });
    });
  }
  report(id: string, value: unknown) {
    requireReporter(this.device(id));
    const fields = new Fields(value, "Pico configuration report");
    const incoming = readReport(fields);
    fields.only(...Object.keys(incoming), "debug").required(...Object.keys(incoming));
    return transaction(this.db, () => {
      const previous = this.#stored(id);
      if (previous && previous.installId !== incoming.installId) {
        const retired = this.db.prepare("SELECT 1 FROM retired_pico_installations WHERE device_id=? AND install_id=?");
        if (retired.get(id, incoming.installId)) throw new HealthError(409, "This Pico installation has been replaced");
        this.db
          .prepare("INSERT INTO retired_pico_installations(device_id, install_id) VALUES(?,?)")
          .run(id, previous.installId);
      }
      const next = reconcile(previous, incoming);
      const { revision, wiring } = next;
      if (next === previous) return { revision, wiring, debug: null };
      this.#save(id, next);
      const debug =
        next.appliedRevision === revision
          ? this.debug.report(id, fields.has("debug") ? fields.value("debug") : undefined, next.installId, revision)
          : null;
      return { revision, wiring, debug };
    });
  }
}
