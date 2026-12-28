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

/** A room's commands and reads run independently for each direct member. */
export class Group implements Device {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly members: readonly Device[],
  ) {}
  leaves() {
    return this.members.flatMap(leaves);
  }
  async apply(command: Command, signal: AbortSignal): Promise<void> {
    const error = await this.#across((member) => member.apply(command, signal));
    if (error) throw error;
  }
  async state(signal: AbortSignal): Promise<State> {
    const { states, error } = await this.memberStates(signal);
    const result = roomState(this.members, (id) => states.get(id));
    if (!result) throw error ?? new Error("group has no members");
    return result;
  }
  features(): Features {
    const result = { ...noFeatures };
    for (const member of this.members) {
      const features = member.features();
      result.brightness ||= features.brightness;
      result.color ||= features.color;
      result.colorTemperature ||= features.colorTemperature;
    }
    return result;
  }
  async memberStates(signal: AbortSignal) {
    const states = new Map<string, State>();
    const error = await this.#across(async (member) => {
      states.set(member.id, await member.state(signal));
    });
    return { states, error };
  }
  async #across(run: (member: Device) => Promise<void>) {
    const results = await Promise.allSettled(this.members.map(async (member) => run(member)));
    const failed = new Map<string, unknown>();
    results.forEach((result, index) => {
      const member = this.members[index];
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
