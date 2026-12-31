import { FanControl } from "@matter/main/clusters";
import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "../json.js";
import { settings } from "../settings.js";
import { HealthError, revoked, integer, online, type ManagedDevice } from "./reporter.js";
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
    if (revoked(device)) throw new HealthError(403, "device credential revoked");
    return device;
  }
  #saved(id: string, bootId: string) {
    const query = this.db.prepare("SELECT revision,percent_setting,report,reported_at FROM fans WHERE device_id=?");
    const row = query.get(id);
    if (!row) return { command: this.#profile.command(0, this.#profile.startupPercent), reading: null };
    const { revision, percent_setting, report: raw, reported_at } = row;
    const command = this.#profile.command(revision, percent_setting);
    const measured = report(parseJson(String(raw)));
    verifyReport(measured, undefined, command);
    const reportedAt = integer(reported_at, "reportedAt");
    const reading = measured.bootId === bootId ? { measured, reportedAt } : null;
    return { command, reading };
  }
  get(id: string): FanState {
    const state = this.forDevice(this.#authorized(id));
    if (state) return state;
    throw new HealthError(404, "fan control has not reported from the current boot");
  }

  forDevice(device: ManagedDevice): FanState | null {
    if (revoked(device) || !device.latest) return null;
    const { command, reading } = this.#saved(device.id, device.latest.bootId);
    if (!reading) return null;
    const { measured, reportedAt } = reading;
    const ageMilliseconds = Math.max(0, this.now() - reportedAt);
    const available = online(device) && ageMilliseconds <= this.#profile.staleMilliseconds;
    const { appliedRevision, percentCurrent } = measured;
    const recentDuty = this.#history.get(device.id)?.slice() ?? [percentCurrent];
    return {
      ...command,
      appliedRevision,
      reportedAt,
      ageMilliseconds,
      available,
      pending: appliedRevision !== command.revision || !available,
      report: measured,
      recentDuty,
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
    const { percentSetting, revision } = state;
    if (percent === percentSetting) return state;
    if (revision >= Number.MAX_SAFE_INTEGER) throw new HealthError(409, "Fan revision exhausted");
    this.db.prepare("UPDATE fans SET revision=revision+1,percent_setting=? WHERE device_id=?").run(percent, id);
    return this.get(id);
  }

  record(id: string, body: Record<string, unknown>): { ok: true; command: FanCommand } {
    const incoming = report(body);
    const { latest } = this.#authorized(id);
    if (!latest || latest.bootId !== incoming.bootId)
      throw new HealthError(409, "Send health from this boot before fan state");
    const { reading, command } = this.#saved(id, latest.bootId);
    const previous = reading?.measured;
    if (verifyReport(incoming, previous, command)) {
      const save = this.db.prepare(`INSERT INTO fans(device_id,revision,percent_setting,report,reported_at)
       VALUES(?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET reported_at=excluded.reported_at,report=excluded.report`);
      save.run(id, command.revision, command.percentSetting, JSON.stringify(incoming), this.now());
      const history = previous ? (this.#history.get(id) ?? [previous.percentCurrent]) : [];
      this.#history.set(id, history.concat(incoming.percentCurrent).slice(-settings.health.historyLimit));
    }
    return { ok: true, command };
  }
}
