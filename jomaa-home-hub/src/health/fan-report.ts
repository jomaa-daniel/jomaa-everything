import { FanControl } from "@matter/main/clusters";
import { fan } from "../images/options.js";
import { positive } from "../startup/schema.js";
import { Fields } from "../json.js";

import { HealthError, bootPattern, integer } from "./reporter.js";

const maxPercent = 100;
const maxGpio = 28;

/** Matter mode boundaries determine both reads and writes. */
export class FanProfile {
  readonly pollMilliseconds: number;
  readonly startupPercent: number;
  readonly staleMilliseconds: number;
  readonly #range: readonly { mode: FanControl.FanMode; limit: number }[];
  constructor() {
    this.pollMilliseconds = positive(fan.value("pollMilliseconds"), "fan.pollMilliseconds");
    this.staleMilliseconds = positive(fan.value("staleMilliseconds"), "fan.staleMilliseconds");
    this.startupPercent = integer(fan.value("startupPercent"), "fan.startupPercent", 0, maxPercent);
    const low = integer(fan.value("lowPercent"), "fan.lowPercent", 1, maxPercent - 1);
    const medium = integer(fan.value("mediumPercent"), "fan.mediumPercent", 1, maxPercent - 1);
    if (low >= medium || this.staleMilliseconds <= this.pollMilliseconds)
      throw new Error("Invalid fan mode ranges or report lifetime");
    this.#range = [
      { mode: FanControl.FanMode.Off, limit: 0 },
      { mode: FanControl.FanMode.Low, limit: low },
      { mode: FanControl.FanMode.Medium, limit: medium },
      { mode: FanControl.FanMode.High, limit: maxPercent },
    ];
  }
  command(value: unknown, duty: unknown): FanCommand {
    const revision = integer(value, "revision");
    const percentSetting = integer(duty, "percentSetting", 0, maxPercent);
    for (const { mode: fanMode, limit } of this.#range)
      if (percentSetting <= limit) return { revision, percentSetting, fanMode };
    throw new Error("Invalid stored fan duty");
  }
  request(body: Record<string, unknown>, current: FanState) {
    if (Object.keys(body).length !== 1 || (!Object.hasOwn(body, "fanMode") && !Object.hasOwn(body, "percentSetting")))
      throw new HealthError(400, "Write one of fanMode or percentSetting");
    if (Object.hasOwn(body, "percentSetting")) {
      const requested = body["percentSetting"];
      return requested === null ? current.percentSetting : integer(requested, "percentSetting", 0, maxPercent);
    }
    const mode = body["fanMode"];
    integer(mode, "fanMode", FanControl.FanMode.Off, FanControl.FanMode.High);
    const match = this.#range.find((item) => item.mode === mode);
    if (match) return match.limit;
    throw new HealthError(400, "Unsupported fanMode");
  }
}

export type FanReport = ReturnType<typeof report>;

export interface FanCommand {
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

function tachReading(value: unknown, output: number) {
  const fields = new Fields(value, "tach").only("gpio", "pulses", "elapsedMilliseconds", "pulsesPerRevolution");
  const gpio = integer(fields.value("gpio"), "tach.gpio", 0, maxGpio);
  if (gpio === output) throw new HealthError(400, "Tach and PWM need separate GPIOs");
  return {
    gpio,
    pulsesPerRevolution: integer(fields.value("pulsesPerRevolution"), "tach.pulsesPerRevolution", 1),
    pulses: integer(fields.value("pulses"), "tach.pulses"),
    elapsedMilliseconds: integer(fields.value("elapsedMilliseconds"), "tach.elapsedMilliseconds", 1),
  };
}

export function report(body: unknown) {
  const fields = new Fields(body, "fan report").required("appliedRevision");
  const bootId = fields.string("bootId");
  const installId = fields.string("installId");
  if (!bootId || !bootPattern.test(bootId) || !installId || !/^[a-f0-9]{32}$/.test(installId))
    throw new HealthError(400, "Invalid fan boot or install identity");
  const inverted = fields.bool("inverted");
  if (inverted === null) throw new HealthError(400, "inverted must be boolean");
  const revision = fields.value("appliedRevision");
  const value = {
    bootId,
    installId,
    inverted,
    gpio: integer(fields.value("gpio"), "gpio", 0, maxGpio),
    percentCurrent: integer(fields.value("percentCurrent"), "percentCurrent", 0, maxPercent),
    sequence: integer(fields.value("sequence"), "sequence"),
    frequencyHz: integer(fields.value("frequencyHz"), "frequencyHz", 1),
    appliedRevision: revision === null ? null : integer(revision, "appliedRevision"),
  };
  fields.only(...Object.keys(value), "tach", "pausedByButton");
  const paused = fields.has("pausedByButton");
  if (paused && (value.percentCurrent !== 0 || fields.bool("pausedByButton") !== true))
    throw new HealthError(400, "A button pause must report 0% PWM");
  const sensor = fields.has("tach") ? { tach: tachReading(fields.value("tach"), value.gpio) } : {};
  return { ...value, ...(paused ? { pausedByButton: true as const } : {}), ...sensor };
}

export function verifyReport(value: FanReport, previous: FanReport | undefined, command: FanCommand) {
  if (previous && value.sequence <= previous.sequence) return false;
  const revision = value.appliedRevision ?? -1;
  if (previous && (value.installId !== previous.installId || revision < (previous.appliedRevision ?? -1)))
    throw new HealthError(400, "Fan report identity or revision went backwards");
  if (revision < command.revision) return true;
  const expected = value.pausedByButton ? 0 : command.percentSetting;
  if (revision > command.revision || value.percentCurrent !== expected)
    throw new HealthError(400, "Fan report does not match its acknowledged command");
  return true;
}
