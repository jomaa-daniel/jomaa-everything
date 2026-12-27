import type { Hub } from "../hub.js";
import type { Log } from "../log.js";
import type { MatterAdmin } from "../matter/nodes.js";
import { MatterNotReadyError } from "../matter/nodes.js";
import type { Organization } from "../organization.js";
import { editLayout, assignMatterGroup, MembershipEdit } from "../group-assignment.js";
import type { DeviceCatalog } from "./catalog.js";
import { HttpError } from "../http/message.js";

import { RoomEdit, DeviceEdit } from "./protocol.js";

function roomName(value: string) {
  const name = value.trim();
  if (!name || name.length > 80) throw new HttpError(400, "Name must contain 1 to 80 characters");
  return name;
}

/** Both APIs validate inside one queue and publish only a successfully persisted graph. */
export class LayoutChanges {
  #tail = Promise.resolve();
  constructor(
    private readonly hub: Hub,
    private readonly matter: MatterAdmin,
    private readonly catalog: DeviceCatalog,
    private readonly organization: Organization | null,
    private readonly path: string | null,
    private readonly log: Log,
  ) {}

  #serialize(change: () => Promise<void>) {
    const task = this.#tail.then(change);
    this.#tail = task.catch(() => {});
    return task;
  }
  manage(change: (org: Organization) => void | Promise<void>) {
    const org = this.organization;
    if (!org || !this.path) throw new HttpError(503, "Management is unavailable");
    return this.#serialize(async () => {
      await change(org);
    });
  }
  #path() {
    if (!this.path) throw new HttpError(503, "group editing is unavailable");
    return this.path;
  }
  #checkGroups(ids: string[]) {
    const known = new Set(this.catalog.rooms().map((group) => group.id));
    if (ids.some((id) => !known.has(id))) throw new HttpError(400, "Group not found");
  }
  async #publish(update: ReturnType<typeof editLayout>) {
    try {
      this.hub.reload(await update);
    } catch (error) {
      this.log.warn("layout update failed", { error });
      throw new HttpError(409, "Group changes could not be saved. Refresh and try again.");
    }
  }
  createRoom(value: string) {
    return this.#publish(editLayout(this.#path(), { action: RoomEdit.Create, name: roomName(value) }));
  }
  renameRoom(id: string | null, value: string) {
    return this.#publish(editLayout(this.#path(), { action: RoomEdit.Rename, id, name: roomName(value) }));
  }
  async deleteRoom(org: Organization, id: string | null) {
    await this.#publish(editLayout(this.#path(), { action: RoomEdit.Delete, id }));
    if (id) org.removeGroup(id);
  }
  rename(key: string, name: string) {
    const id = this.catalog.lightId(key);
    if (!id) throw new HttpError(400, "Govee device not found");
    if (!name || name.length > 80) throw new HttpError(400, "Name must contain 1 to 80 characters");
    return this.#publish(editLayout(this.#path(), { action: DeviceEdit.Rename, id, name }));
  }
  async assign(org: Organization, key: string, groups: string[] | undefined, typeId: string | null | undefined) {
    const device = this.catalog.find(key);
    if (!device) throw new HttpError(400, "Device not found");
    if (groups === undefined && typeId === undefined) throw new HttpError(400, "No assignment changes supplied");
    if (typeId !== undefined && typeId !== null && !org.types().some((t) => t.id === typeId))
      throw new HttpError(400, "Type not found");
    if (groups) {
      this.#checkGroups(groups);
      if (device.layout)
        await this.#publish(
          editLayout(this.#path(), {
            action: MembershipEdit.Assign,
            ...device.layout,
            name: device.name,
            groupIds: groups,
          }),
        );
      else org.assignGroups(key, groups);
    }
    if (typeId !== undefined) org.assign(key, typeId);
  }
  assignNode(nodeId: number, groupId: string | null) {
    return this.#serialize(async () => {
      const path = this.#path();
      if (groupId !== null && !this.catalog.rooms().some((room) => room.id === groupId))
        throw new HttpError(400, "selected group does not exist");
      if (!this.matter.ready) throw new HttpError(503, new MatterNotReadyError().message);
      const node = this.matter.nodes().find((n) => n.nodeId === nodeId);
      if (!node) throw new HttpError(404, "Matter node not found");
      if (groupId !== null && !node.lightEndpoints.length)
        throw new HttpError(400, "this device has no light or plug endpoints");
      await this.#publish(assignMatterGroup(path, node, groupId));
    });
  }
}
