import type { Config } from "../config.js";
import { Driver, roomKind, type testKind } from "./protocol.js";
import type { Device } from "../device.js";
import { Group } from "../group.js";
import { GoveeLight, type GoveeClient } from "../govee.js";
import { MatterLight } from "../matter/light.js";
import type { MatterNodes } from "../matter/nodes.js";
import type { DeviceTarget, RoomTarget, Target } from "../hub.js";

export class NotFoundError extends Error {
  constructor() {
    super("no device or room with that id");
    this.name = "NotFoundError";
  }
}

export type DeviceBinding =
  [typeof Driver.Matter, MatterLight] | [typeof Driver.Govee, GoveeLight] | [typeof testKind, Device];

function description(device: Device) {
  return { id: device.id, name: device.name, features: device.features() };
}
function roomTarget(room: Group): RoomTarget {
  return { ...description(room), kind: roomKind, members: room.members.map((member) => member.id) };
}

/** Registration indexes each role while the concrete driver is known. Reads use the device's current state. */
export class TargetGraph {
  readonly #items = new Map<string, { device: Device; describe: () => Target }>();
  readonly #rooms = new Map<string, Group>();
  readonly #matter = new Map<string, number>();
  readonly #cloud = new Map<GoveeLight, () => DeviceTarget>();

  static build(config: Config, govee: GoveeClient, matter: MatterNodes) {
    const graph = new TargetGraph();
    for (const endpoint of config.devices) {
      if (endpoint.driver === Driver.Govee) graph.register(endpoint.driver, new GoveeLight(govee, endpoint));
      else graph.register(endpoint.driver, new MatterLight(matter, endpoint));
    }
    for (const { id, name, members } of config.rooms)
      graph.addRoom(
        new Group(
          id,
          name,
          members.map((key) => graph.require(key)),
        ),
      );
    return graph;
  }
  #insert(device: Device, describe: () => Target) {
    if (this.#items.has(device.id)) throw new Error(`duplicate id ${JSON.stringify(device.id)}`);
    this.#items.set(device.id, { device, describe });
  }
  register(...[kind, device]: DeviceBinding) {
    const describe = () => ({ ...description(device), kind });
    this.#insert(device, describe);
    if (kind === Driver.Govee) this.#cloud.set(device, describe);
    if (kind === Driver.Matter) this.#matter.set(device.id, device.nodeId);
  }
  addRoom(group: Group) {
    this.#insert(group, () => roomTarget(group));
    this.#rooms.set(group.id, group);
  }
  get(id: string) {
    return this.#items.get(id)?.device ?? null;
  }
  require(id: string) {
    const device = this.get(id);
    if (!device) throw new NotFoundError();
    return device;
  }
  list() {
    return Array.from(this.#items.values(), (item) => item.describe());
  }
  rooms() {
    return Array.from(this.#rooms.values(), roomTarget);
  }
  cloudLights() {
    return Array.from(this.#cloud, ([device, describe]) => ({ device, target: describe() }));
  }
  #direct(matches: (id: string) => boolean) {
    return Array.from(this.#rooms.values())
      .filter((room) => room.members.some((member) => matches(member.id)))
      .map((room) => room.id);
  }
  directGroupsForMatter(nodeId: number) {
    return this.#direct((id) => this.#matter.get(id) === nodeId);
  }
  directGroupsForTarget(id: string) {
    return this.#direct((key) => key === id);
  }
  groupsForMatter(nodeId: number) {
    return this.#names((room) => room.leaves().some((light) => this.#matter.get(light.id) === nodeId));
  }
  #names(includes: (group: Group) => boolean) {
    return Array.from(this.#rooms.values())
      .filter(includes)
      .map((room) => room.name);
  }
  groupNames(ids: readonly string[]) {
    const chosen = new Set(ids);
    const includes = (room: Group): boolean =>
      chosen.has(room.id) ||
      room.members.some(({ id }) => {
        const group = this.#rooms.get(id);
        return group !== undefined && includes(group);
      });
    return this.#names(includes);
  }
}
