import { errorMessage, type State, type Device } from "../device.js";
import { leaves, roomState } from "../group.js";
import type { StateResult } from "../hub.js";

/** Every read is shared by the summary and any subsequent correction of this snapshot. */
export class Observation {
  readonly #readings = new Map<Device, State>();
  readonly failed: Record<string, string> = {};
  private constructor(readonly devices: Device[]) {}

  static async read(target: Device, signal: AbortSignal) {
    const snapshot = new Observation([...new Set(leaves(target))]);
    await Promise.all(
      snapshot.devices.map(async (device) => {
        try {
          snapshot.#readings.set(device, await device.state(signal));
        } catch (err) {
          snapshot.failed[device.id] = errorMessage(err);
        }
      }),
    );
    return snapshot;
  }
  report(): StateResult {
    const devices: Record<string, State> = {};
    for (const device of this.devices) {
      const reading = this.#readings.get(device);
      if (reading) devices[device.id] = reading;
    }
    const state = roomState(this.devices, (id) => (Object.hasOwn(devices, id) ? devices[id] : undefined));
    return { state, devices, failed: this.failed };
  }
  forEach(fn: (device: Device, state: State) => void) {
    for (const device of this.devices) {
      const reading = this.#readings.get(device);
      if (reading) fn(device, reading);
    }
  }
}
