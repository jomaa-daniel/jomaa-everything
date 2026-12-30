import { errorMessage, type Device } from "../device.js";
import { leaves, readLights } from "../group.js";
import type { StateResult } from "../hub.js";

/** The report and any correction use the same device readings. */
export async function observe(target: Device, signal: AbortSignal) {
  const { state, observed, failed, devices } = await readLights(leaves(target), signal);
  const report: StateResult = {
    state,
    devices,
    failed: Object.fromEntries(Array.from(failed, ([id, reason]) => [id, errorMessage(reason)])),
  };
  return { report, observed };
}
