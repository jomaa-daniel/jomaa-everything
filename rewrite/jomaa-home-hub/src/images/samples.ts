import { HealthError } from "../health/store.js";
import { readFileSync } from "node:fs";
import { Fields, parseJson } from "../json.js";
import { imageConfigFile } from "./options.js";
import { encoderReading } from "../pico-wiring.js";

function settings() {
  const config = new Fields(parseJson(readFileSync(imageConfigFile, "utf8")), "image settings");
  const debug = new Fields(config.value("debug"), "debug");
  function positive(key: string) {
    const value = debug.int(key);
    if (value === null || value <= 0) throw new Error("Invalid debug setting " + key);
    return value;
  }
  const fan = new Fields(config.value("fan"), "fan");
  return {
    sampleMilliseconds: positive("sampleMilliseconds"),
    reportMilliseconds: positive("reportMilliseconds"),
    leaseMilliseconds: positive("leaseMilliseconds"),
    windowSamples: positive("windowSamples"),
    bufferSamples: positive("bufferSamples"),
    inverted: fan.bool("inverted"),
    pulsesPerRevolution: fan.int("pulsesPerRevolution"),
  };
}

export const capture = settings();
const maxDuty = 65535;
export const counterRange = 2 ** 30;
export const minuteMs = 60000;
function unsigned(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}
export function sample(value: unknown, inverted: boolean | null) {
  if (!Array.isArray(value) || value.length < 9 || value.length > 10)
    throw new HealthError(400, "Invalid sample format");
  const [sequence, elapsed, raw, celsius, error, duty, hz, edges, level, rotation = null] = value as unknown[];
  if (
    !unsigned(sequence) ||
    !unsigned(elapsed) ||
    (raw !== null && !unsigned(raw, 0xffff)) ||
    (celsius !== null && (typeof celsius !== "number" || !Number.isFinite(celsius))) ||
    (error !== null && error !== "No response" && error !== "Unexpected device") ||
    (duty !== null && !unsigned(duty, maxDuty)) ||
    (hz !== null && !unsigned(hz)) ||
    (edges !== null && !unsigned(edges, counterRange - 1)) ||
    (level !== null && !unsigned(level, 1)) ||
    (raw === null) !== (celsius === null) ||
    (raw !== null && error !== null) ||
    (duty === null) !== (hz === null) ||
    (edges === null) !== (level === null)
  )
    throw new HealthError(400, "Invalid Pico observation");
  const percent = duty === null ? null : Math.round((100 * (inverted ? maxDuty - duty : duty)) / maxDuty);
  try {
    return {
      sequence,
      elapsed,
      raw,
      celsius,
      error,
      percent,
      hz,
      edges,
      level,
      encoder: rotation === null ? null : encoderReading(rotation),
    };
  } catch {
    throw new HealthError(400, "Invalid rotary encoder reading");
  }
}
export type Sample = ReturnType<typeof sample>;
