import { HealthError } from "../health/reporter.js";
import { imageConfig, ImageSection } from "./options.js";
import { encoderReading } from "../pico-wiring.js";

function captureSettings() {
  const root = imageConfig();
  const timing = new ImageSection(root.value("debug"), "debug");
  const motor = new ImageSection(root.value("fan"), "fan");
  return {
    reportMilliseconds: timing.positive("reportMilliseconds"),
    sampleMilliseconds: timing.positive("sampleMilliseconds"),
    leaseMilliseconds: timing.positive("leaseMilliseconds"),
    bufferSamples: timing.positive("bufferSamples"),
    windowSamples: timing.positive("windowSamples"),
    pulsesPerRevolution: motor.int("pulsesPerRevolution"),
    inverted: motor.bool("inverted"),
  };
}
export const capture = captureSettings();
const maxDuty = 0xffff;
const counterRange = 2 ** 30;
const minuteMs = 60_000;
function invalid(): never {
  throw new HealthError(400, "Invalid Pico observation");
}
function unsigned(n: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= max) return n;
  return invalid();
}
function temperature(reading: unknown, degrees: unknown, error: unknown) {
  if (reading === null) {
    if (degrees !== null || !(error === null || error === "No response" || error === "Unexpected device")) invalid();
    return { raw: null, celsius: null, error };
  }
  if (error !== null || typeof degrees !== "number" || !Number.isFinite(degrees)) invalid();
  return { raw: unsigned(reading, 0xffff), celsius: degrees, error: null };
}
function duty(raw: unknown, frequency: unknown, inverted: boolean | null) {
  if (raw === null && frequency === null) return { percent: null, hz: null };
  const count = unsigned(raw, maxDuty);
  const active = inverted ? maxDuty - count : count;
  return { percent: Math.round((active * 100) / maxDuty), hz: unsigned(frequency) };
}
function tach(count: unknown, pin: unknown) {
  if (count === null && pin === null) return { edges: null, level: null };
  return { edges: unsigned(count, counterRange - 1), level: unsigned(pin, 1) };
}
function rotation(input: unknown) {
  if (input === null) return null;
  try {
    return encoderReading(input);
  } catch {
    throw new HealthError(400, "Invalid rotary encoder reading");
  }
}

export function sample(input: unknown, inverted: boolean | null) {
  if (!Array.isArray(input) || !(input.length === 9 || input.length === 10))
    throw new HealthError(400, "Invalid sample format");
  const fields: readonly unknown[] = input;
  return {
    sequence: unsigned(fields[0]),
    elapsed: unsigned(fields[1]),
    ...temperature(fields[2], fields[3], fields[4]),
    ...duty(fields[5], fields[6], inverted),
    ...tach(fields[7], fields[8]),
    encoder: rotation(fields[9] ?? null),
  };
}
export type Sample = ReturnType<typeof sample>;

/** A batch commits only after all observations pass the monotonic clock and sequence checks. */
export class SampleWindow {
  #rows: Sample[] = [];
  #skipped = 0;
  #lastUpdate: number | null = null;

  append(batch: readonly unknown[], inverted: boolean | null) {
    if (batch.length === 0 || batch.length > capture.bufferSamples)
      throw new HealthError(400, "Invalid debug batch size");
    const latest = this.#rows.at(-1);
    let next = latest ? latest.sequence + 1 : 0;
    let elapsed = latest?.elapsed ?? 0;
    let gaps = 0;
    const accepted: Sample[] = [];
    for (const value of batch) {
      const point = sample(value, inverted);
      if (point.sequence < next) continue;
      if (point.elapsed < elapsed) throw new HealthError(400, "Pico time moved backwards");
      gaps += point.sequence - next;
      next = point.sequence + 1;
      elapsed = point.elapsed;
      accepted.push(point);
    }
    if (!accepted.length) return;
    this.#rows = [...this.#rows, ...accepted].slice(-capture.windowSamples);
    this.#skipped += gaps;
    this.#lastUpdate = Date.now();
  }
  #rpm() {
    const start = this.#rows.at(0);
    const end = this.#rows.at(-1);
    const pulses = capture.pulsesPerRevolution;
    if (!start || !end || start.edges === null || end.edges === null || !pulses) return null;
    const interval = end.elapsed - start.elapsed;
    const delta = (end.edges - start.edges + counterRange) % counterRange;
    return interval > 0 ? Math.round((delta * minuteMs) / interval / pulses) : null;
  }
  snapshot() {
    return {
      samples: this.#rows.slice(),
      skipped: this.#skipped,
      rpm: this.#rpm(),
      ageMilliseconds: this.#lastUpdate === null ? null : Date.now() - this.#lastUpdate,
    };
  }
}
