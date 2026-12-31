import { HealthError } from "../health/reporter.js";
import { image, fan } from "./options.js";
import { positive, section } from "../startup/schema.js";
import { encoderReading } from "../pico-wiring.js";

const timing = section(
  {
    reportMilliseconds: positive,
    sampleMilliseconds: positive,
    leaseMilliseconds: positive,
    bufferSamples: positive,
    windowSamples: positive,
  },
  true,
);
export const capture = {
  ...timing(image.value("debug"), "debug"),
  pulsesPerRevolution: fan.int("pulsesPerRevolution"),
  inverted: fan.bool("inverted"),
};
const maxDuty = 0xffff;
const counterRange = 2 ** 30;
const minuteMs = 60_000;
function invalid(): never {
  throw new HealthError(400, "Invalid Pico observation");
}
function unsigned(n: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > max) invalid();
  return n;
}
function temperature(reading: unknown, degrees: unknown, error: unknown) {
  if (reading !== null) {
    if (error !== null || typeof degrees !== "number" || !Number.isFinite(degrees)) invalid();
    return { raw: unsigned(reading, 0xffff), celsius: degrees, error: null };
  }
  if (degrees !== null) invalid();
  if (error !== null && error !== "No response" && error !== "Unexpected device") invalid();
  return { raw: null, celsius: null, error };
}
function fanReading(raw: unknown, frequency: unknown, count: unknown, pin: unknown, inverted: boolean | null) {
  const duty = raw === null && frequency === null ? null : unsigned(raw, maxDuty);
  const active = duty === null ? null : inverted ? maxDuty - duty : duty;
  const hz = active === null ? null : unsigned(frequency);
  const percent = active === null ? null : Math.round((active * 100) / maxDuty);
  if (count === null && pin === null) return { percent, hz, edges: null, level: null };
  return { percent, hz, edges: unsigned(count, counterRange - 1), level: unsigned(pin, 1) };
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
  if (!Array.isArray(input) || input.length < 9 || input.length > 10)
    throw new HealthError(400, "Invalid sample format");
  const fields: readonly unknown[] = input;
  const [sequence, elapsed, raw, celsius, error, count, hz, edges, level, encoder] = fields;
  return {
    sequence: unsigned(sequence),
    elapsed: unsigned(elapsed),
    ...temperature(raw, celsius, error),
    ...fanReading(count, hz, edges, level, inverted),
    encoder: rotation(encoder ?? null),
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
    const accepted: Sample[] = [];
    let last = this.#rows.at(-1);
    let missing = 0;
    for (const row of batch) {
      const point = sample(row, inverted);
      if (last && point.sequence <= last.sequence) continue;
      if (last && point.elapsed < last.elapsed) throw new HealthError(400, "Pico time moved backwards");
      missing += point.sequence - (last?.sequence ?? -1) - 1;
      accepted.push(point);
      last = point;
    }
    if (!accepted.length) return;
    this.#rows = this.#rows.concat(accepted).slice(-capture.windowSamples);
    this.#skipped += missing;
    this.#lastUpdate = Date.now();
  }
  #rpm() {
    const [start] = this.#rows;
    const end = this.#rows.at(-1);
    const pulses = capture.pulsesPerRevolution;
    if (!start || !end || start.edges === null || end.edges === null || !pulses) return null;
    const interval = end.elapsed - start.elapsed;
    if (interval <= 0) return null;
    const delta = (end.edges - start.edges + counterRange) % counterRange;
    return Math.round((delta * minuteMs) / interval / pulses);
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
