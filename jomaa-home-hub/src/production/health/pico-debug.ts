import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Fields, parseJson } from "../json.js";
import { imageConfigFile } from "../../picos.js";
import { encoderReading } from "../pico-wiring.js";
import { HealthError, type HealthStore } from "./store.js";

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

const capture = settings();
const maxDuty = 65535;
const counterRange = 2 ** 30;
const minuteMs = 60000;
function unsigned(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}
function sample(value: unknown, inverted: boolean | null) {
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
type Sample = ReturnType<typeof sample>;
interface Capture {
  session: string;
  bootId: string;
  installId: string;
  revision: number;
  expiry: NodeJS.Timeout;
  samples: Sample[];
  updated: number | null;
  skipped: number;
}

/** A device supplies one rolling window shared by viewers with Devices access. */
export class PicoDebug {
  readonly #active = new Map<string, Capture>();
  constructor(private readonly store: HealthStore) {}
  view(id: string) {
    const device = this.store.get(id);
    const config = this.store.configurations.get(id);
    if (!device.latest || !config || !["online", "degraded"].includes(device.status))
      throw new HealthError(409, "Waiting for a connected Pico");
    if (config.revision !== config.appliedRevision)
      throw new HealthError(409, "Waiting for saved connections to apply");
    const bootId = device.latest.bootId;
    let state = this.#active.get(id);
    if (
      !state ||
      state.bootId !== bootId ||
      state.installId !== config.installId ||
      state.revision !== config.revision
    ) {
      clearTimeout(state?.expiry);
      state = {
        session: randomUUID(),
        bootId,
        installId: config.installId,
        revision: config.revision,
        expiry: setTimeout(() => this.#active.delete(id), capture.leaseMilliseconds).unref(),
        samples: [],
        skipped: 0,
        updated: null,
      };
      this.#active.set(id, state);
    } else state.expiry.refresh();
    const { samples, updated, skipped } = state;
    const first = samples[0],
      last = samples.at(-1);
    let rpm = null;
    if (
      first &&
      last &&
      first.edges !== null &&
      last.edges !== null &&
      capture.pulsesPerRevolution &&
      last.elapsed > first.elapsed
    ) {
      rpm = Math.round(
        (((last.edges - first.edges + counterRange) % counterRange) * minuteMs) /
          (last.elapsed - first.elapsed) /
          capture.pulsesPerRevolution,
      );
    }
    return {
      bootId,
      samples,
      skipped,
      rpm,
      ageMilliseconds: updated === null ? null : Date.now() - updated,
      sampleMilliseconds: capture.sampleMilliseconds,
      reportMilliseconds: capture.reportMilliseconds,
      leaseMilliseconds: capture.leaseMilliseconds,
    };
  }

  report(id: string, value: unknown, installId: string, revision: number) {
    const state = this.#active.get(id);
    const device = state ? this.store.get(id) : null;
    if (
      !state ||
      state.installId !== installId ||
      state.revision !== revision ||
      state.bootId !== device?.latest?.bootId
    )
      return null;
    if (value !== undefined) {
      const f = new Fields(value, "debug")
        .only("session", "bootId", "samples")
        .required("session", "bootId", "samples");
      if (f.string("session") === state.session && f.string("bootId") === state.bootId) {
        const batch = f.list("samples");
        if (!batch.length || batch.length > capture.bufferSamples)
          throw new HealthError(400, "Invalid debug batch size");
        const inverted = this.store.fan.forDevice(device)?.report.inverted ?? capture.inverted;
        const rows = batch.map((value) => sample(value, inverted));
        let previous = state.samples.at(-1);
        const fresh: Sample[] = [];
        let skipped = 0;
        for (const row of rows) {
          if (previous && row.sequence <= previous.sequence) continue;
          if (previous && row.elapsed < previous.elapsed) throw new HealthError(400, "Pico time moved backwards");
          skipped += row.sequence - (previous ? previous.sequence + 1 : 0);
          fresh.push(row);
          previous = row;
        }
        if (fresh.length) {
          state.samples = state.samples.concat(fresh).slice(-capture.windowSamples);
          state.skipped += skipped;
          state.updated = Date.now();
        }
      }
    }
    return state.session;
  }
}
