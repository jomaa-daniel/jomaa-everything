import { Driver, type Config } from "../config.js";
import type { Device } from "../device.js";
import { leaves, Group } from "../group.js";
import { GoveeLight, type GoveeClient } from "../govee.js";
import { MatterLight } from "../matter/light.js";
import type { MatterNodes } from "../matter/nodes.js";
import type { DeviceTarget, Target } from "../hub.js";

export class NotFoundError extends Error {
  constructor() {
    super("no device or room with that id");
    this.name = "NotFoundError";
  }
}

export type DeviceBinding = [typeof Driver.Matter, MatterLight] | [typeof Driver.Govee, GoveeLight] | ["test", Device];

export const roomKind = "room";
type Binding = DeviceBinding | [typeof roomKind, Group];

function describe([kind, device]: DeviceBinding): DeviceTarget {
  return { kind, id: device.id, name: device.name, features: device.features() };
}

/** A complete topology. Each registration keeps the identity its driver supplied. */
export class TargetGraph {
  readonly #items = new Map<string, Binding>();

  static build(config: Config, govee: GoveeClient, matter: MatterNodes) {
    const graph = new TargetGraph();
    for (const endpoint of config.devices) {
      if (endpoint.driver === Driver.Govee) graph.register(Driver.Govee, new GoveeLight(govee, endpoint));
      else graph.register(Driver.Matter, new MatterLight(matter, endpoint));
    }
    for (const room of config.rooms) {
      graph.addRoom(
        new Group(
          room.id,
          room.name,
          room.members.map((id) => graph.require(id)),
        ),
      );
    }
    return graph;
  }

  #insert(binding: Binding) {
    const id = binding[1].id;
    if (this.#items.has(id)) throw new Error(`duplicate id ${JSON.stringify(id)}`);
    this.#items.set(id, binding);
  }
  register(...binding: DeviceBinding) {
    this.#insert(binding);
  }
  addRoom(group: Group) {
    this.#insert([roomKind, group]);
  }
  get(id: string): Device | null {
    return this.#items.get(id)?.[1] ?? null;
  }
  require(id: string): Device {
    const device = this.get(id);
    if (!device) throw new NotFoundError();
    return device;
  }
  list(): Target[] {
    return [...this.#items.values()].map((entry): Target => {
      if (entry[0] !== roomKind) return describe(entry);
      const [kind, room] = entry;
      return { kind, id: room.id, name: room.name, features: room.features(), members: room.members.map((m) => m.id) };
    });
  }

  cloudLights() {
    return [...this.#items.values()].flatMap((entry) =>
      entry[0] === Driver.Govee ? [{ target: describe(entry), device: entry[1] }] : [],
    );
  }

  #rooms(matches: (room: Group) => boolean) {
    const rooms: Group[] = [];
    for (const [kind, device] of this.#items.values()) {
      if (kind === roomKind && matches(device)) rooms.push(device);
    }
    return rooms;
  }

  #belongs(member: Device, nodeId: number) {
    const entry = this.#items.get(member.id);
    return entry?.[0] === Driver.Matter && entry[1].nodeId === nodeId;
  }
  groupsForMatter(nodeId: number) {
    return this.#rooms((room) => leaves(room).some((m) => this.#belongs(m, nodeId))).map((room) => room.name);
  }
  directGroupsForMatter(nodeId: number) {
    return this.#rooms((room) => room.members.some((m) => this.#belongs(m, nodeId))).map((room) => room.id);
  }
  directGroupsForTarget(id: string) {
    return this.#rooms((room) => room.members.some((m) => m.id === id)).map((room) => room.id);
  }
  groupNames(ids: readonly string[]) {
    const matches = new Set(ids);
    const contains = (group: Group): boolean => {
      if (matches.has(group.id)) return true;
      return group.members.some((member) => {
        const binding = this.#items.get(member.id);
        return binding?.[0] === roomKind && contains(binding[1]);
      });
    };
    return this.#rooms(contains).map((room) => room.name);
  }
}
