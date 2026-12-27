import { FanControl } from "@matter/main/clusters";
import { readFileSync } from "node:fs";
import { Fields, parseJson } from "../json.js";
import { imageConfigFile } from "../picos.js";
import { HealthError } from "./reporter.js";

const maxPercent = 100;
const maxGpio = 28;

export interface FanSettings {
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

export function fanSettings(): FanSettings {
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

export interface FanReport {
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

export function report(body: unknown): FanReport {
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

export function requestedPercent(body: Record<string, unknown>, current: FanState, limits: FanSettings) {
  const keys = Object.keys(body);
  if (keys.length !== 1 || !["fanMode", "percentSetting"].includes(keys[0] ?? ""))
    throw new HealthError(400, "Write one of fanMode or percentSetting");
  let percent: number;
  if (keys[0] === "fanMode") {
    const mode = integer(body["fanMode"], "fanMode", FanControl.FanMode.Off, FanControl.FanMode.High);
    const modePercent = new Map<number, number>([
      [FanControl.FanMode.Off, 0],
      [FanControl.FanMode.Low, limits.lowPercent],
      [FanControl.FanMode.Medium, limits.mediumPercent],
      [FanControl.FanMode.High, maxPercent],
    ]).get(mode);
    if (modePercent === undefined) throw new HealthError(400, "Unsupported fanMode");
    percent = modePercent;
  } else {
    if (body["percentSetting"] === null) return current.percentSetting;
    percent = integer(body["percentSetting"], "percentSetting", 0, maxPercent);
  }
  return percent;
}
