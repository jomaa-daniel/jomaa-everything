import { errorMessage, noChange, type Command, type Device, type State } from "../device.js";
import type { Desired, SyncResult } from "../hub.js";
import { Observation } from "./observation.js";

// Quantizing white temperature and brightness can shift their percentages by one point.
const tolerance = 1;

function correction(device: Device, current: State, want: Desired) {
  const command = { ...noChange };
  if (want.on !== null && want.on !== current.on) command.on = want.on;
  if (want.on === false) return command;
  const capabilities = device.features();
  if (
    capabilities.brightness &&
    want.brightness !== null &&
    Math.abs(current.brightness - want.brightness) > tolerance
  ) {
    command.brightness = want.brightness;
  }
  if (
    capabilities.colorTemperature &&
    want.colorTemperaturePct !== null &&
    Math.abs(current.colorTemperaturePct - want.colorTemperaturePct) > tolerance
  ) {
    command.colorTemperaturePct = want.colorTemperaturePct;
  }
  return command;
}

/** Every target commanded by the same client participates in its revision sequence. */
export class Synchronizer {
  readonly #latest = new Map<string, number>();
  note(clientId: string, revision: number | null) {
    const id = clientId || "default";
    if (revision !== null && revision > (this.#latest.get(id) ?? 0)) this.#latest.set(id, revision);
    return () => revision !== null && revision < (this.#latest.get(id) ?? 0);
  }
  async sync(target: Device, want: Desired, signal: AbortSignal): Promise<SyncResult> {
    const stale = this.note(want.clientId, want.revision);
    const cancelled = (observed: Record<string, State>): SyncResult => ({
      synchronized: false,
      stale: true,
      corrected: {},
      failed: {},
      observed,
    });
    if (stale()) return cancelled({});

    const snapshot = await Observation.read(target, signal);
    const { devices: observed, failed } = snapshot.report();
    const corrected: Record<string, string[]> = {};
    const fixes = new Map<Device, Command>();
    snapshot.forEach((device, state) => {
      const command = correction(device, state, want);
      const fields = Object.entries(command)
        .filter(([, value]) => value !== null)
        .map(([key]) => key);
      if (fields.length) {
        fixes.set(device, command);
        corrected[device.id] = fields;
      }
    });
    if (fixes.size && stale()) return cancelled(observed);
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
    return {
      synchronized: fixes.size === 0 && Object.keys(failed).length === 0,
      stale: false,
      corrected,
      failed,
      observed,
    };
  }
}
