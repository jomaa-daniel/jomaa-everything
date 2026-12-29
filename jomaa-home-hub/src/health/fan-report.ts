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
  readonly #range = new Map<FanControl.FanMode, number>();
  constructor() {
    this.pollMilliseconds = positive(fan.value("pollMilliseconds"), "fan.pollMilliseconds");
    this.staleMilliseconds = positive(fan.value("staleMilliseconds"), "fan.staleMilliseconds");
    this.startupPercent = integer(fan.value("startupPercent"), "fan.startupPercent", 0, maxPercent);
    const low = integer(fan.value("lowPercent"), "fan.lowPercent", 1, maxPercent - 1);
    const medium = integer(fan.value("mediumPercent"), "fan.mediumPercent", 1, maxPercent - 1);
    if (low >= medium || this.staleMilliseconds <= this.pollMilliseconds)
      throw new Error("Invalid fan mode ranges or report lifetime");
    this.#range.set(FanControl.FanMode.Off, 0);
    this.#range.set(FanControl.FanMode.Low, low);
    this.#range.set(FanControl.FanMode.Medium, medium);
    this.#range.set(FanControl.FanMode.High, maxPercent);
  }
  command(value: unknown, duty: unknown): FanCommand {
    const revision = integer(value, "revision");
    const percentSetting = integer(duty, "percentSetting", 0, maxPercent);
    return { revision, percentSetting, fanMode: this.#mode(percentSetting) };
  }
  #mode(percent: number): FanControl.FanMode {
    for (const [mode, limit] of this.#range) if (percent <= limit) return mode;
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
    for (const [choice, duty] of this.#range) if (choice === mode) return duty;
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
  const read = (name: string, min: number, max = Number.MAX_SAFE_INTEGER) =>
    integer(fields.value(name), "tach." + name, min, max);
  const gpio = read("gpio", 0, maxGpio);
  if (gpio === output) throw new HealthError(400, "Tach and PWM need separate GPIOs");
  return {
    gpio,
    pulsesPerRevolution: read("pulsesPerRevolution", 1),
    pulses: read("pulses", 0),
    elapsedMilliseconds: read("elapsedMilliseconds", 1),
  };
}

function identify(source: Fields) {
  const bootId = source.string("bootId"),
    installId = source.string("installId");
  if (bootId && bootPattern.test(bootId) && installId && /^[a-f0-9]{32}$/.test(installId)) return { bootId, installId };
  throw new HealthError(400, "Invalid fan boot or install identity");
}

export function report(body: unknown) {
  const fields = new Fields(body, "fan report").required("appliedRevision");
  const identity = identify(fields);
  const inverted = fields.bool("inverted");
  if (inverted === null) throw new HealthError(400, "inverted must be boolean");
  const read = (name: string, min = 0, max = Number.MAX_SAFE_INTEGER) => integer(fields.value(name), name, min, max);
  const value = {
    ...identity,
    inverted,
    gpio: read("gpio", 0, maxGpio),
    percentCurrent: read("percentCurrent", 0, maxPercent),
    sequence: read("sequence"),
    frequencyHz: read("frequencyHz", 1),
    appliedRevision: fields.value("appliedRevision") === null ? null : read("appliedRevision"),
  };
  fields.only(...Object.keys(value), "tach", "pausedByButton");
  if (fields.has("pausedByButton")) {
    if (value.percentCurrent !== 0 || fields.bool("pausedByButton") !== true)
      throw new HealthError(400, "A button pause must report 0% PWM");
  }
  return {
    ...value,
    ...(fields.has("pausedByButton") ? { pausedByButton: true as const } : {}),
    ...(fields.has("tach") ? { tach: tachReading(fields.value("tach"), value.gpio) } : {}),
  };
}

export function verifyReport(value: FanReport, previous: FanReport | undefined, command: FanCommand) {
  const revision = value.appliedRevision;
  if (previous) {
    if (value.sequence <= previous.sequence) return false;
    const acknowledged = previous.appliedRevision ?? -1;
    if (previous.installId !== value.installId || (revision ?? -1) < acknowledged)
      throw new HealthError(400, "Fan report identity or revision went backwards");
  }
  if (revision === null || revision < command.revision) return true;
  if (revision === command.revision && value.percentCurrent === (value.pausedByButton ? 0 : command.percentSetting))
    return true;
  throw new HealthError(400, "Fan report does not match its acknowledged command");
}
