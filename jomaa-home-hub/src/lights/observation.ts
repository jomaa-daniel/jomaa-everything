import { errorMessage, type State, type Device } from "../device.js";
import { leaves, roomState } from "../group.js";
import type { StateResult } from "../hub.js";

/** Every read is shared by the summary and any subsequent correction of this snapshot. */
export async function observe(target: Device, signal: AbortSignal) {
  const lights = [...new Set(leaves(target))];
  const devices: Record<string, State> = {};
  const failed: Record<string, string> = {};
  const readings = await Promise.allSettled(lights.map(async (light) => light.state(signal)));
  const observed = new Map<Device, State>();
  for (const [index, light] of lights.entries()) {
    const reading = readings[index];
    if (!reading) continue;
    if (reading.status === "rejected") failed[light.id] = errorMessage(reading.reason);
    else {
      observed.set(light, reading.value);
      devices[light.id] = reading.value;
    }
  }
  const state = roomState(lights, (id) => (Object.hasOwn(devices, id) ? devices[id] : undefined));
  const report: StateResult = { state, devices, failed };
  return { report, observed };
}
