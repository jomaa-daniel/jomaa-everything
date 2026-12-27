import { FanControl } from "@matter/main/clusters";
import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "../json.js";
import { settings } from "../settings.js";
import { HealthError, ReporterState, online, type ManagedDevice } from "./reporter.js";
import { fanSettings, report, requestedPercent, type FanCommand, type FanState } from "./fan-report.js";
export type { FanState } from "./fan-report.js";
const millisecondsPerMinute = 60_000;
/** Desired fan attributes and PWM reports persist with the device's health records. */
export class FanStore {
  private readonly settings = fanSettings();
  private readonly readings = new Map<string, number[]>();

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

  private mode(percent: number): FanControl.FanMode {
    if (percent === 0) return FanControl.FanMode.Off;
    if (percent <= this.settings.lowPercent) return FanControl.FanMode.Low;
    if (percent <= this.settings.mediumPercent) return FanControl.FanMode.Medium;
    return FanControl.FanMode.High;
  }

  get(id: string): FanState {
    const device = this.device(id);
    if (device.status === ReporterState.Revoked) throw new HealthError(403, "device credential revoked");
    const state = this.forDevice(device);
    if (!state) throw new HealthError(404, "fan control has not reported from the current boot");
    return state;
  }

  forDevice(device: ManagedDevice): FanState | null {
    if (!device.latest || device.status === ReporterState.Revoked) return null;
    const row = this.db.prepare("SELECT * FROM fans WHERE device_id=?").get(device.id);
    if (!row) return null;
    const saved = report(parseJson(String(row["report"])));
    if (device.latest.bootId !== saved.bootId) return null;
    const percentSetting = Number(row["percent_setting"]);
    const revision = Number(row["revision"]);
    const ageMilliseconds = Math.max(0, this.now() - Number(row["reported_at"]));
    const available = ageMilliseconds <= this.settings.staleMilliseconds && online(device);
    const tach = available ? saved.tach : undefined;
    return {
      pollMilliseconds: this.settings.pollMilliseconds,
      ageMilliseconds,
      recentDuty: this.readings.get(device.id)?.slice() ?? [saved.percentCurrent],
      clusterId: FanControl.id,
      fanModeSequence: FanControl.FanModeSequence.OffLowMedHigh,
      fanMode: this.mode(percentSetting),
      percentSetting,
      revision,
      percentCurrent: available ? saved.percentCurrent : null,
      rpm: tach
        ? Math.round((tach.pulses * millisecondsPerMinute) / tach.elapsedMilliseconds / tach.pulsesPerRevolution)
        : null,
      currentMeasurement: "pwmDuty",
      appliedRevision: saved.appliedRevision,
      pending: !available || saved.appliedRevision !== revision,
      available,
      reportedAt: Number(row["reported_at"]),
      report: saved,
    };
  }

  write(id: string, body: Record<string, unknown>): FanState {
    const current = this.get(id);
    const percent = requestedPercent(body, current, this.settings);
    if (percent !== current.percentSetting) {
      if (current.revision === Number.MAX_SAFE_INTEGER) throw new HealthError(409, "Fan revision exhausted");
      this.db.prepare("UPDATE fans SET percent_setting=?,revision=revision+1 WHERE device_id=?").run(percent, id);
    }
    return this.get(id);
  }

  record(id: string, body: Record<string, unknown>): { ok: true; command: FanCommand } {
    const value = report(body);
    const device = this.device(id);
    if (device.status === ReporterState.Revoked) throw new HealthError(403, "device credential revoked");
    if (device.latest?.bootId !== value.bootId)
      throw new HealthError(409, "Send health from this boot before fan state");
    const row = this.db.prepare("SELECT * FROM fans WHERE device_id=?").get(id);
    const revision = row ? Number(row["revision"]) : 0;
    const percentSetting = row ? Number(row["percent_setting"]) : this.settings.startupPercent;
    const command = { revision, percentSetting, fanMode: this.mode(percentSetting) };
    const saved = row ? report(parseJson(String(row["report"]))) : null;
    if (saved?.bootId === value.bootId && value.sequence <= saved.sequence) return { ok: true, command };
    if (
      saved?.bootId === value.bootId &&
      (saved.installId !== value.installId ||
        (saved.appliedRevision !== null &&
          (value.appliedRevision === null || value.appliedRevision < saved.appliedRevision)))
    )
      throw new HealthError(400, "Fan report identity or revision went backwards");
    if (
      value.appliedRevision !== null &&
      (value.appliedRevision > revision ||
        (value.appliedRevision === revision && value.percentCurrent !== (value.pausedByButton ? 0 : percentSetting)))
    )
      throw new HealthError(400, "Fan report does not match its acknowledged command");
    this.db
      .prepare(
        `INSERT INTO fans(device_id,revision,percent_setting,report,reported_at) VALUES(?,?,?,?,?)
      ON CONFLICT(device_id) DO UPDATE SET report=excluded.report,reported_at=excluded.reported_at`,
      )
      .run(id, revision, percentSetting, JSON.stringify(value), this.now());
    const recent = saved?.bootId === value.bootId ? (this.readings.get(id) ?? [saved.percentCurrent]) : [];
    recent.push(value.percentCurrent);
    this.readings.set(id, recent.slice(-settings.health.historyLimit));
    return { ok: true, command };
  }
}
