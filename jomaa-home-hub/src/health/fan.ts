import { FanControl } from "@matter/main/clusters";
import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "../json.js";
import { settings } from "../settings.js";
import { HealthError, ReporterState, online, type ManagedDevice } from "./reporter.js";
import { FanProfile, report, verifyReport, type FanCommand, type FanReport, type FanState } from "./fan-report.js";
export type { FanState } from "./fan-report.js";

function speed({ tach }: FanReport) {
  if (!tach) return null;
  const { pulses, elapsedMilliseconds, pulsesPerRevolution } = tach;
  return Math.round((pulses * 60_000) / elapsedMilliseconds / pulsesPerRevolution);
}

export class FanStore {
  readonly #profile = new FanProfile();
  readonly #history = new Map<string, number[]>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly device: (id: string) => ManagedDevice,
    private readonly now: () => number,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS fans (
      device_id TEXT PRIMARY KEY REFERENCES credentials(id),
      revision INTEGER NOT NULL, percent_setting INTEGER NOT NULL,
      report TEXT NOT NULL, reported_at INTEGER NOT NULL
    )`);
  }
  #authorized(id: string) {
    const device = this.device(id);
    if (device.status === ReporterState.Revoked) throw new HealthError(403, "device credential revoked");
    return device;
  }
  #saved(id: string) {
    const row = this.db
      .prepare("SELECT revision,percent_setting,report,reported_at FROM fans WHERE device_id=?")
      .get(id);
    const percentSetting = row ? Number(row["percent_setting"]) : this.#profile.startupPercent;
    const command: FanCommand = {
      revision: row ? Number(row["revision"]) : 0,
      percentSetting,
      fanMode: this.#profile.mode(percentSetting),
    };
    return {
      command,
      reading: row
        ? { measured: report(parseJson(String(row["report"]))), reportedAt: Number(row["reported_at"]) }
        : null,
    };
  }
  get(id: string): FanState {
    const state = this.forDevice(this.#authorized(id));
    if (state) return state;
    throw new HealthError(404, "fan control has not reported from the current boot");
  }

  forDevice(device: ManagedDevice): FanState | null {
    if (device.status === ReporterState.Revoked || !device.latest) return null;
    const { command, reading } = this.#saved(device.id);
    if (reading?.measured.bootId !== device.latest.bootId) return null;
    const { measured, reportedAt } = reading;
    const ageMilliseconds = Math.max(0, this.now() - reportedAt);
    const available = online(device) && ageMilliseconds <= this.#profile.staleMilliseconds;
    const { appliedRevision, percentCurrent } = measured;
    const recentDuty = this.#history.get(device.id) ?? [percentCurrent];
    return {
      ...command,
      appliedRevision,
      reportedAt,
      ageMilliseconds,
      available,
      pending: appliedRevision !== command.revision || !available,
      report: measured,
      recentDuty: [...recentDuty],
      currentMeasurement: "pwmDuty",
      percentCurrent: available ? percentCurrent : null,
      rpm: available ? speed(measured) : null,
      clusterId: FanControl.id,
      fanModeSequence: FanControl.FanModeSequence.OffLowMedHigh,
      pollMilliseconds: this.#profile.pollMilliseconds,
    };
  }

  write(id: string, body: Record<string, unknown>): FanState {
    const state = this.get(id);
    const percent = this.#profile.request(body, state);
    if (percent === state.percentSetting) return state;
    if (state.revision >= Number.MAX_SAFE_INTEGER) throw new HealthError(409, "Fan revision exhausted");
    this.db.prepare("UPDATE fans SET revision=revision+1,percent_setting=? WHERE device_id=?").run(percent, id);
    return this.get(id);
  }

  record(id: string, body: Record<string, unknown>): { ok: true; command: FanCommand } {
    const incoming = report(body);
    if (this.#authorized(id).latest?.bootId !== incoming.bootId)
      throw new HealthError(409, "Send health from this boot before fan state");
    const { reading, command } = this.#saved(id);
    const previous = reading?.measured.bootId === incoming.bootId ? reading.measured : undefined;
    if (verifyReport(incoming, previous, command)) {
      this.db
        .prepare(
          `INSERT INTO fans(device_id,revision,percent_setting,report,reported_at)
        VALUES(?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET reported_at=excluded.reported_at,report=excluded.report`,
        )
        .run(id, command.revision, command.percentSetting, JSON.stringify(incoming), this.now());
      const recent = previous ? (this.#history.get(id) ?? [previous.percentCurrent]) : [];
      this.#history.set(id, [...recent, incoming.percentCurrent].slice(-settings.health.historyLimit));
    }
    return { ok: true, command };
  }
}
