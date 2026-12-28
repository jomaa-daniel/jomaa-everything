import { FanControl } from "@matter/main/clusters";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { Fields, parseJson } from "../json.js";
import { imageConfigFile } from "../../picos.js";
import { settings } from "../settings.js";
import { HealthError, type ManagedDevice } from "./store.js";

const maxPercent = 100;
const maxGpio = 28;
const millisecondsPerMinute = 60_000;

interface FanSettings {
  pollMilliseconds: number;
  startupPercent: number;
  lowPercent: number;
  mediumPercent: number;
  staleMilliseconds: number;
}

function integer(value: unknown, name: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new HealthError(400, `${name} must be a whole number from ${min} to ${max}`);
  return value;
}

function fanSettings(): FanSettings {
  const root = new Fields(parseJson(readFileSync(imageConfigFile, "utf8")), "image settings");
  const f = new Fields(root.value("fan"), "fan settings");
  const result = {
    pollMilliseconds: integer(f.value("pollMilliseconds"), "fan.pollMilliseconds", 1),
    startupPercent: integer(f.value("startupPercent"), "fan.startupPercent", 0, maxPercent),
    lowPercent: integer(f.value("lowPercent"), "fan.lowPercent", 1, maxPercent - 1),
    mediumPercent: integer(f.value("mediumPercent"), "fan.mediumPercent", 1, maxPercent - 1),
    staleMilliseconds: integer(f.value("staleMilliseconds"), "fan.staleMilliseconds", 1),
  };
  if (result.lowPercent >= result.mediumPercent || result.staleMilliseconds <= result.pollMilliseconds)
    throw new Error("Invalid fan mode ranges or report lifetime");
  return result;
}

interface TachReading {
  gpio: number;
  pulsesPerRevolution: number;
  pulses: number;
  elapsedMilliseconds: number;
}

interface FanReport {
  bootId: string;
  installId: string;
  sequence: number;
  appliedRevision: number | null;
  percentCurrent: number;
  gpio: number;
  frequencyHz: number;
  inverted: boolean;
  pausedByButton?: true;
  tach?: TachReading;
}

interface FanCommand {
  revision: number;
  fanMode: FanControl.FanMode;
  percentSetting: number;
}

export interface FanState extends FanCommand {
  pollMilliseconds: number;
  ageMilliseconds: number;
  recentDuty: number[];
  clusterId: number;
  fanModeSequence: FanControl.FanModeSequence;
  percentCurrent: number | null;
  rpm: number | null;
  currentMeasurement: "pwmDuty";
  appliedRevision: number | null;
  pending: boolean;
  available: boolean;
  reportedAt: number;
  report: FanReport;
}

function tachReading(value: unknown, pwmGpio: number): TachReading {
  const f = new Fields(value, "tach").only("gpio", "pulsesPerRevolution", "pulses", "elapsedMilliseconds");
  const gpio = integer(f.value("gpio"), "tach.gpio", 0, maxGpio);
  if (gpio === pwmGpio) throw new HealthError(400, "Tach and PWM need separate GPIOs");
  return {
    gpio,
    pulsesPerRevolution: integer(f.value("pulsesPerRevolution"), "tach.pulsesPerRevolution", 1),
    pulses: integer(f.value("pulses"), "tach.pulses", 0),
    elapsedMilliseconds: integer(f.value("elapsedMilliseconds"), "tach.elapsedMilliseconds", 1),
  };
}

const requiredReportFields = [
  "bootId",
  "installId",
  "sequence",
  "appliedRevision",
  "percentCurrent",
  "gpio",
  "frequencyHz",
  "inverted",
];

function report(body: Record<string, unknown>): FanReport {
  const f = new Fields(body, "fan report")
    .only(...requiredReportFields, "tach", "pausedByButton")
    .required(...requiredReportFields);
  const bootId = f.string("bootId");
  const installId = f.string("installId");
  if (bootId === null || !/^[a-f0-9]{16,64}$/.test(bootId) || installId === null || !/^[a-f0-9]{32}$/.test(installId))
    throw new HealthError(400, "Invalid fan boot or install identity");
  const inverted = f.bool("inverted");
  if (inverted === null) throw new HealthError(400, "inverted must be boolean");
  const gpio = integer(f.value("gpio"), "gpio", 0, maxGpio);
  const percentCurrent = integer(f.value("percentCurrent"), "percentCurrent", 0, maxPercent);
  if (f.has("pausedByButton") && (f.bool("pausedByButton") !== true || percentCurrent !== 0))
    throw new HealthError(400, "A button pause must report 0% PWM");
  return {
    bootId,
    installId,
    sequence: integer(f.value("sequence"), "sequence", 0),
    appliedRevision:
      f.value("appliedRevision") === null ? null : integer(f.value("appliedRevision"), "appliedRevision", 0),
    percentCurrent,
    gpio,
    ...(f.has("tach") ? { tach: tachReading(f.value("tach"), gpio) } : {}),
    ...(f.has("pausedByButton") ? { pausedByButton: true } : {}),
    frequencyHz: integer(f.value("frequencyHz"), "frequencyHz", 1),
    inverted,
  };
}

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
    if (device.status === "revoked") throw new HealthError(403, "device credential revoked");
    const state = this.forDevice(device);
    if (!state) throw new HealthError(404, "fan control has not reported from the current boot");
    return state;
  }

  forDevice(device: ManagedDevice): FanState | null {
    if (!device.latest || device.status === "revoked") return null;
    const row = this.db.prepare("SELECT * FROM fans WHERE device_id=?").get(device.id);
    if (!row) return null;
    const saved = JSON.parse(String(row["report"])) as FanReport;
    if (device.latest.bootId !== saved.bootId) return null;
    const percentSetting = Number(row["percent_setting"]);
    const revision = Number(row["revision"]);
    const ageMilliseconds = Math.max(0, this.now() - Number(row["reported_at"]));
    const available =
      ageMilliseconds <= this.settings.staleMilliseconds && ["online", "degraded"].includes(device.status);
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
    const keys = Object.keys(body);
    if (keys.length !== 1 || !["fanMode", "percentSetting"].includes(keys[0] ?? ""))
      throw new HealthError(400, "Write one of fanMode or percentSetting");
    let percent: number;
    if (keys[0] === "fanMode") {
      const mode = integer(body["fanMode"], "fanMode", FanControl.FanMode.Off, FanControl.FanMode.High);
      const modePercent = new Map<number, number>([
        [FanControl.FanMode.Off, 0],
        [FanControl.FanMode.Low, this.settings.lowPercent],
        [FanControl.FanMode.Medium, this.settings.mediumPercent],
        [FanControl.FanMode.High, maxPercent],
      ]).get(mode);
      if (modePercent === undefined) throw new HealthError(400, "Unsupported fanMode");
      percent = modePercent;
    } else {
      if (body["percentSetting"] === null) return current;
      percent = integer(body["percentSetting"], "percentSetting", 0, maxPercent);
    }
    if (percent !== current.percentSetting) {
      if (current.revision === Number.MAX_SAFE_INTEGER) throw new HealthError(409, "Fan revision exhausted");
      this.db.prepare("UPDATE fans SET percent_setting=?,revision=revision+1 WHERE device_id=?").run(percent, id);
    }
    return this.get(id);
  }

  record(id: string, body: Record<string, unknown>): { ok: true; command: FanCommand } {
    const value = report(body);
    const device = this.device(id);
    if (device.status === "revoked") throw new HealthError(403, "device credential revoked");
    if (device.latest?.bootId !== value.bootId)
      throw new HealthError(409, "Send health from this boot before fan state");
    const row = this.db.prepare("SELECT * FROM fans WHERE device_id=?").get(id);
    const revision = row ? Number(row["revision"]) : 0;
    const percentSetting = row ? Number(row["percent_setting"]) : this.settings.startupPercent;
    const command = { revision, percentSetting, fanMode: this.mode(percentSetting) };
    const saved = row ? (JSON.parse(String(row["report"])) as FanReport) : null;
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
