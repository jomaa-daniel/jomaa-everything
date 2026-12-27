import { randomUUID } from "node:crypto";
import { Fields } from "../json.js";
import { HealthError, type HealthStore } from "./store.js";
import { counterRange, minuteMs, capture, sample, type Sample } from "../images/samples.js";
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
