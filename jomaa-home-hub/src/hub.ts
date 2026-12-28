import type { Config } from "./config.js";
import type { Driver, roomKind, testKind } from "./lights/protocol.js";
import { validate, type Device, type Features, type State, type Command } from "./device.js";
import type { GoveeClient } from "./govee.js";
import { failures, type Group } from "./group.js";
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
  readonly #sync = new Synchronizer();
  #graph = new TargetGraph();
  #build: (config: Config) => TargetGraph = () => {
    throw new Error("hub has no configured device factory");
  };

  static build(config: Config, govee: GoveeClient, matter: MatterNodes) {
    const hub = new Hub();
    hub.#build = (layout) => TargetGraph.build(layout, govee, matter);
    hub.reload(config);
    return hub;
  }
  #peer: { applyLayout(config: Config): void } | undefined;
  pair(peer: { applyLayout(config: Config): void }) {
    this.#peer = peer;
  }
  reload(config: Config) {
    this.applyLayout(config);
    this.#peer?.applyLayout(config);
  }
  applyLayout(config: Config) {
    this.#graph = this.#build(config);
  }
  addDevice(...binding: DeviceBinding) {
    this.#graph.register(...binding);
  }
  addRoom(group: Group) {
    this.#graph.addRoom(group);
  }
  get(id: string): Device | null {
    return this.#graph.get(id);
  }
  list(): Target[] {
    return this.#graph.list();
  }
  rooms() {
    return this.#graph.rooms();
  }
  cloudLights() {
    return this.#graph.cloudLights();
  }
  groupsForMatter(nodeId: number) {
    return this.#graph.groupsForMatter(nodeId);
  }
  directGroupsForMatter(nodeId: number) {
    return this.#graph.directGroupsForMatter(nodeId);
  }
  directGroupsForTarget(id: string) {
    return this.#graph.directGroupsForTarget(id);
  }
  groupNames(ids: string[]) {
    return this.#graph.groupNames(ids);
  }
  async state(id: string, signal: AbortSignal): Promise<StateResult> {
    return (await observe(this.#graph.require(id), signal)).report;
  }
  async command(
    id: string,
    command: Command,
    clientId: string,
    revision: number | null,
    signal: AbortSignal,
  ): Promise<Record<string, string>> {
    const target = this.#graph.require(id);
    validate(command);
    this.#sync.note(clientId, revision);
    try {
      signal.throwIfAborted();
      await target.apply(command, signal);
      return {};
    } catch (err) {
      return failures(id, err);
    }
  }
  async sync(id: string, want: Desired, signal: AbortSignal): Promise<SyncResult> {
    const graph = this.#graph;
    return this.#sync.sync(graph.require(id), want, signal, () => graph === this.#graph);
  }
}
