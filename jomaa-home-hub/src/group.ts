import { errorMessage, noFeatures, type Command, type Device, type Features, type State } from "./device.js";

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
    const error = await this.#across(this.leaves(), (member) => member.apply(command, signal));
    if (error) throw error;
  }
  async state(signal: AbortSignal): Promise<State> {
    const lights = this.leaves();
    const states = new Map<string, State>();
    const error = await this.#across(lights, async (member) => {
      states.set(member.id, await member.state(signal));
    });
    const result = roomState(lights, (id) => states.get(id));
    if (!result) throw error ?? new Error("group has no members");
    return result;
  }
  features(): Features {
    const result = { ...noFeatures };
    for (const member of this.leaves()) {
      const features = member.features();
      result.brightness ||= features.brightness;
      result.color ||= features.color;
      result.colorTemperature ||= features.colorTemperature;
    }
    return result;
  }
  async #across(lights: readonly Device[], run: (member: Device) => Promise<void>) {
    const results = await Promise.allSettled(lights.map(async (member) => run(member)));
    const failed = new Map<string, unknown>();
    results.forEach((result, index) => {
      const member = lights[index];
      if (member && result.status === "rejected") failed.set(member.id, result.reason);
    });
    return failed.size ? new GroupError(failed) : null;
  }
}

export function failures(id: string, err: unknown): Record<string, string> {
  if (!(err instanceof GroupError)) return { [id]: errorMessage(err) };
  const result: Record<string, string> = {};
  for (const [member, reason] of err.failed) Object.assign(result, failures(member, reason));
  return result;
}

export function leaves(device: Device): Device[] {
  return device.leaves?.() ?? [device];
}

export function summarize(room: Group, states: Readonly<Record<string, State>>): State | null {
  return roomState(leaves(room), (id) => (Object.hasOwn(states, id) ? states[id] : undefined));
}
