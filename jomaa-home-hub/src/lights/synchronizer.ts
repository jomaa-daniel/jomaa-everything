import { failures } from "../group.js";
import {
  validate,
  type Command,
  applicable,
  validateLevels,
  errorMessage,
  noChange,
  type Device,
  type State,
} from "../device.js";
import type { Desired, SyncResult } from "../hub.js";
import { observe } from "./observation.js";

// Quantizing white temperature and brightness can shift their percentages by one point.
const tolerance = 1;

function correction(device: Device, current: State, want: Desired) {
  if (want.on === false) return { ...noChange, on: current.on ? false : null };
  const allowed = applicable({ ...want, color: null }, device.features());
  const drift = (desired: number | null, actual: number) =>
    desired !== null && Math.abs(desired - actual) > tolerance ? desired : null;
  return {
    ...noChange,
    on: allowed.on === current.on ? null : allowed.on,
    brightness: drift(allowed.brightness, current.brightness),
    colorTemperaturePct: drift(allowed.colorTemperaturePct, current.colorTemperaturePct),
  };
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
    const previous = this.#latest.get(clientId);
    if (revision < (previous?.revision ?? 0)) return AbortSignal.abort();
    const pending = previous?.revision === revision ? previous.pending : new AbortController();
    const signal = AbortSignal.any([this.#layout.signal, pending.signal]);
    if (pending !== previous?.pending) {
      this.#latest.set(clientId, { revision, pending });
      previous?.pending.abort();
    }
    return signal;
  }
  async command(
    target: Device,
    command: Command,
    clientId: string,
    revision: number | null,
    signal: AbortSignal,
  ): Promise<Record<string, string>> {
    validate(command);
    this.note(clientId, revision);
    try {
      signal.throwIfAborted();
      await target.apply(command, signal);
      return {};
    } catch (error) {
      return failures(target.id, error);
    }
  }
  async sync(target: Device, want: Desired, request: AbortSignal): Promise<SyncResult> {
    validateLevels(want);
    const lifetime = this.note(want.clientId, want.revision);
    const stale = () => lifetime.aborted;
    const cancelled = (observed: Record<string, State>): SyncResult => ({
      synchronized: false,
      stale: true,
      corrected: {},
      failed: {},
      observed,
    });
    if (stale()) return cancelled({});
    const signal = AbortSignal.any([request, lifetime]);
    const {
      observed: readings,
      report: { devices: observed, failed },
    } = await observe(target, signal);
    if (stale()) return cancelled(observed);

    const corrected: Record<string, string[]> = {};
    const fixes = Array.from(readings, ([device, state]) => ({ device, command: correction(device, state, want) }));
    if (stale()) return cancelled(observed);
    await Promise.all(
      fixes.map(async ({ device, command }) => {
        const fields = Object.entries(command).flatMap(([name, value]) => (value === null ? [] : [name]));
        if (!fields.length) return;
        corrected[device.id] = fields;
        try {
          signal.throwIfAborted();
          await device.apply(command, signal);
        } catch (error) {
          failed[device.id] = errorMessage(error);
        }
      }),
    );
    if (stale()) return cancelled(observed);
    const synchronized = Object.keys(corrected).length === 0 && Object.keys(failed).length === 0;
    return { observed, corrected, failed, stale: false, synchronized };
  }
}
