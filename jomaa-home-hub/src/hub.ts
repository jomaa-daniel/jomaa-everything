import type { Config } from "./config.js";
import type { Driver, roomKind, testKind } from "./lights/protocol.js";
import type { Features, State, Command } from "./device.js";
import type { GoveeClient } from "./govee.js";
import type { MatterNodes } from "./matter/nodes.js";
import { observe } from "./lights/observation.js";
import { Synchronizer } from "./lights/synchronizer.js";
import { TargetGraph, type DeviceBinding } from "./lights/targets.js";
export { NotFoundError } from "./lights/targets.js";

/** A device or room as the API lists it. */
export type Target = DeviceTarget | RoomTarget;

export interface DeviceTarget {
  id: string;
  name: string;
  kind: Kind;
  features: Features;
}

export interface RoomTarget extends Omit<DeviceTarget, "kind"> {
  kind: typeof roomKind;
  members: string[];
}

/** Which driver runs a device; "test" for the stand-ins in tests. */
export type Kind = Driver | typeof testKind;

/** A target's summary state plus each device's own state. */
export interface StateResult {
  /** null when no device under the target answered. */
  state: State | null;
  devices: Record<string, State>;
  failed: Record<string, string>;
}

/**
 * The state a client last asked for. The client owns it and
 * sends it with each sync; the hub only tracks revisions. null fields aren't
 * checked.
 */
export interface Desired extends Omit<Command, "color"> {
  /** "" for clients that don't say. */
  clientId: string;
  revision: number | null;
}

/** What a sync pass found and fixed, by device id. */
export interface SyncResult {
  synchronized: boolean;
  stale: boolean;
  corrected: Record<string, string[]>;
  failed: Record<string, string>;
  observed: Record<string, State>;
}

/** Replacing the topology preserves command history for each client. */
export class Hub {
  #graph = new TargetGraph();
  readonly #sync = new Synchronizer();
  #factory: (config: Config) => TargetGraph = () => {
    throw new Error("hub has no configured device factory");
  };
  static build(config: Config, govee: GoveeClient, matter: MatterNodes) {
    const hub = new Hub();
    hub.#factory = (layout) => TargetGraph.build(layout, govee, matter);
    hub.reload(config);
    return hub;
  }
  reload(config: Config) {
    const publish = this.prepareLayout(config);
    publish();
  }
  prepareLayout(config: Config) {
    const replacement = this.#factory(config);
    return () => {
      this.#graph = replacement;
      this.#sync.retireLayout();
    };
  }
  addDevice(...binding: DeviceBinding) {
    this.#graph.register(...binding);
  }
  addRoom(room: import("./group.js").Group) {
    this.#graph.addRoom(room);
  }
  get(id: string) {
    return this.#graph.get(id);
  }
  list() {
    return this.#graph.list();
  }
  rooms() {
    return this.#graph.rooms();
  }
  cloudLights() {
    return this.#graph.cloudLights();
  }
  groupNames(ids: readonly string[]) {
    return this.#graph.groupNames(ids);
  }
  groupsForMatter(id: number) {
    return this.#graph.groupsForMatter(id);
  }
  directGroupsForMatter(id: number) {
    return this.#graph.directGroupsForMatter(id);
  }
  directGroupsForTarget(id: string) {
    return this.#graph.directGroupsForTarget(id);
  }
  async state(id: string, signal: AbortSignal): Promise<StateResult> {
    return (await observe(this.#graph.require(id), signal)).report;
  }
  async command(
    id: string,
    ...request: [command: Command, clientId: string, revision: number | null, signal: AbortSignal]
  ) {
    const target = this.#graph.require(id);
    return this.#sync.command(target, ...request);
  }
  async sync(id: string, want: Desired, signal: AbortSignal): Promise<SyncResult> {
    return this.#sync.sync(this.#graph.require(id), want, signal);
  }
}
