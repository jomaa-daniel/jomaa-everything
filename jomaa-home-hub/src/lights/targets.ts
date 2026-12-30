import type { Config } from "../config.js";
import { Driver, roomKind, type testKind } from "./protocol.js";
import type { Device } from "../device.js";
import { Group } from "../group.js";
import { GoveeLight, type GoveeClient } from "../govee.js";
import { MatterLight } from "../matter/light.js";
import type { MatterNodes } from "../matter/nodes.js";
import type { RoomTarget, Target } from "../hub.js";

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

type Entry = DeviceBinding | [typeof roomKind, Group];

function describe([kind, device]: Entry): Target {
  return kind === roomKind ? roomTarget(device) : { ...description(device), kind };
}

/** Each registered target retains its driver and position in the layout. */
export class TargetGraph {
  #items = new Map<string, Entry>();
  static build(config: Config, govee: GoveeClient, matter: MatterNodes) {
    const graph = new TargetGraph();
    for (const endpoint of config.devices) {
      if (endpoint.driver === Driver.Govee) graph.register(endpoint.driver, new GoveeLight(govee, endpoint));
      else graph.register(endpoint.driver, new MatterLight(matter, endpoint));
    }
    for (const { id, name, members } of config.rooms) {
      const devices = members.map((key) => graph.require(key));
      graph.addRoom(new Group(id, name, devices));
    }
    return graph;
  }
  #insert(entry: Entry) {
    const { id } = entry[1];
    if (this.#items.has(id)) throw new Error(`duplicate id ${JSON.stringify(id)}`);
    this.#items.set(id, entry);
  }
  register(...entry: DeviceBinding) {
    this.#insert(entry);
  }
  addRoom(room: Group) {
    this.#insert([roomKind, room]);
  }
  get(id: string) {
    return this.#items.get(id)?.[1] ?? null;
  }
  require(id: string) {
    const target = this.get(id);
    if (!target) throw new NotFoundError();
    return target;
  }
  list() {
    return Array.from(this.#items.values(), describe);
  }
  #groups() {
    const rooms: Group[] = [];
    for (const [kind, device] of this.#items.values()) if (kind === roomKind) rooms.push(device);
    return rooms;
  }
  rooms() {
    return this.#groups().map(roomTarget);
  }
  cloudLights() {
    return Array.from(this.#items.values()).flatMap(([kind, device]) =>
      kind === Driver.Govee ? [{ device, target: { ...description(device), kind } }] : [],
    );
  }
  #onNode(nodeId: number) {
    return ({ id }: Device) => {
      const entry = this.#items.get(id);
      return entry?.[0] === Driver.Matter && entry[1].nodeId === nodeId;
    };
  }
  #direct(matches: (device: Device) => boolean) {
    return this.#groups()
      .filter((room) => room.members.some(matches))
      .map((room) => room.id);
  }
  directGroupsForMatter(nodeId: number) {
    return this.#direct(this.#onNode(nodeId));
  }
  directGroupsForTarget(id: string) {
    return this.#direct((device) => device.id === id);
  }
  groupsForMatter(nodeId: number) {
    const matches = this.#onNode(nodeId);
    return this.#groups()
      .filter((room) => room.leaves().some(matches))
      .map((room) => room.name);
  }
  groupNames(ids: readonly string[]) {
    const selected = new Set(ids);
    const included = ({ id }: Device): boolean => {
      const entry = this.#items.get(id);
      return entry?.[0] === roomKind && (selected.has(id) || entry[1].members.some(included));
    };
    return this.#groups()
      .filter(included)
      .map((room) => room.name);
  }
}
