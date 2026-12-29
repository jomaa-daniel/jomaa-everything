import {
  applicable,
  validateLevels,
  errorMessage,
  noChange,
  type Command,
  type Device,
  type State,
} from "../device.js";
import type { Desired, SyncResult } from "../hub.js";
import { observe } from "./observation.js";

// Quantizing white temperature and brightness can shift their percentages by one point.
const tolerance = 1;

function correction(device: Device, current: State, want: Desired) {
  const differs = (actual: number, requested: number | null) =>
    requested !== null && Math.abs(actual - requested) > tolerance ? requested : null;
  if (want.on === false) return { ...noChange, on: current.on ? false : null };
  return applicable(
    {
      on: want.on === current.on ? null : want.on,
      brightness: differs(current.brightness, want.brightness),
      colorTemperaturePct: differs(current.colorTemperaturePct, want.colorTemperaturePct),
      color: null,
    },
    device.features(),
  );
}

/** Every target commanded by the same client participates in its revision sequence. */
export class Synchronizer {
  readonly #latest = new Map<string, { revision: number; pending: AbortController }>();
  #layout = new AbortController();
  retireLayout() {
    const previous = this.#layout;
    this.#layout = new AbortController();
    previous.abort();
  }
  note(clientId: string, revision: number | null) {
    if (revision === null) return this.#layout.signal;
    const latest = this.#latest.get(clientId);
    if (revision < (latest?.revision ?? 0)) return AbortSignal.abort();
    if (revision === latest?.revision) return AbortSignal.any([this.#layout.signal, latest.pending.signal]);
    const pending = new AbortController();
    this.#latest.set(clientId, { revision, pending });
    const lifetime = AbortSignal.any([this.#layout.signal, pending.signal]);
    latest?.pending.abort();
    return lifetime;
  }
  async sync(target: Device, want: Desired, request: AbortSignal): Promise<SyncResult> {
    validateLevels(want);
    const lifetime = this.note(want.clientId, want.revision);
    const stale = () => lifetime.aborted;
    const signal = AbortSignal.any([request, lifetime]);
    const cancelled = (observed: Record<string, State>): SyncResult => ({
      synchronized: false,
      stale: true,
      corrected: {},
      failed: {},
      observed,
    });
    if (stale()) return cancelled({});

    const { report, observed: readings } = await observe(target, signal);
    const { devices: observed, failed } = report;
    const corrected: Record<string, string[]> = {};
    const fixes = new Map<Device, Command>();
    for (const [device, state] of readings) {
      const command = correction(device, state, want);
      const fields = Object.entries(command)
        .filter(([, value]) => value !== null)
        .map(([key]) => key);
      if (fields.length) {
        fixes.set(device, command);
        corrected[device.id] = fields;
      }
    }
    if (stale()) return cancelled(observed);
    await Promise.all(
      [...fixes].map(async ([device, command]) => {
        try {
          signal.throwIfAborted();
          await device.apply(command, signal);
        } catch (err) {
          failed[device.id] = errorMessage(err);
        }
      }),
    );
    if (stale()) return cancelled(observed);
    return {
      synchronized: fixes.size === 0 && Object.keys(failed).length === 0,
      stale: false,
      corrected,
      failed,
      observed,
    };
  }
}
