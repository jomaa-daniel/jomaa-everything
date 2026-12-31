import { errorMessage, type Command, type Device, type Features, type State } from "./device.js";

export class GroupError extends Error {
  constructor(readonly failed: ReadonlyMap<string, unknown>) {
    const descriptions = [...failed.keys()].sort().map((id) => `${id}: ${errorMessage(failed.get(id))}`);
    super(`${descriptions.length} device(s) failed: ${descriptions.join("; ")}`);
    this.name = "GroupError";
  }
}

/** The first lit device wins. When all are off, use the first response in layout order. */
export function roomState(members: readonly Device[], read: (id: string) => State | undefined): State | null {
  let first: State | null = null;
  for (const member of members) {
    const state = read(member.id);
    if (!state) continue;
    if (state.on) return state;
    first ??= state;
  }
  return first;
}

/** Settle every device independently, keeping layout order even when replies arrive out of order. */
async function across<T>(devices: readonly Device[], run: (device: Device) => Promise<T>) {
  const values = new Map<Device, T>();
  const failed = new Map<string, unknown>();
  const results = await Promise.allSettled(devices.map(async (device) => run(device)));
  for (const [index, device] of devices.entries()) {
    const result = results[index];
    if (result?.status === "fulfilled") values.set(device, result.value);
    else failed.set(device.id, result?.reason);
  }
  return { values, failed };
}

export async function readLights(devices: readonly Device[], signal: AbortSignal) {
  const { values, failed } = await across(devices, (device) => device.state(signal));
  const states = Object.fromEntries(Array.from(values, ([device, state]) => [device.id, state]));
  return {
    observed: values,
    failed,
    devices: states,
    state: roomState(devices, (id) => (Object.hasOwn(states, id) ? states[id] : undefined)),
  };
}

/** Each physical device participates once, in layout order, even in overlapping rooms. */
export class Group implements Device {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly members: readonly Device[],
  ) {}
  leaves() {
    return [...new Set(this.members.flatMap(leaves))];
  }
  async apply(command: Command, signal: AbortSignal): Promise<void> {
    const { failed } = await across(this.leaves(), (device) => device.apply(command, signal));
    if (failed.size) throw new GroupError(failed);
  }
  async state(signal: AbortSignal): Promise<State> {
    const { state, failed } = await readLights(this.leaves(), signal);
    if (state) return state;
    if (failed.size) throw new GroupError(failed);
    throw new Error("group has no members");
  }
  features(): Features {
    const lights = this.leaves().map((device) => device.features());
    return {
      brightness: lights.some((f) => f.brightness),
      color: lights.some((f) => f.color),
      colorTemperature: lights.some((f) => f.colorTemperature),
    };
  }
}

export function failures(id: string, err: unknown): Record<string, string> {
  if (!(err instanceof GroupError)) return { [id]: errorMessage(err) };
  return Object.fromEntries(
    Array.from(err.failed, ([member, reason]) => Object.entries(failures(member, reason))).flat(),
  );
}

export function leaves(device: Device): Device[] {
  return device.leaves?.() ?? [device];
}

export function summarize(room: Group, states: Readonly<Record<string, State>>): State | null {
  return roomState(leaves(room), (id) => (Object.hasOwn(states, id) ? states[id] : undefined));
}
