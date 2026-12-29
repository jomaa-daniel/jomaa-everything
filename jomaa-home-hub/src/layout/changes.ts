import type { Config } from "../config.js";
import { DeviceIdentity } from "./identity.js";
import type { Log } from "../log.js";
import type { MatterAdmin } from "../matter/nodes.js";
import { MatterNotReadyError } from "../matter/nodes.js";
import type { Organization } from "../organization.js";
import { editLayout, assignMatterGroup, MembershipEdit } from "../group-assignment.js";
import type { DeviceCatalog } from "./catalog.js";
import { HttpError } from "../http/message.js";

import { RoomEdit, DeviceEdit } from "./protocol.js";

export interface LayoutView {
  prepareLayout(config: Config): () => void;
}

function displayName(value: string) {
  const name = value.trim();
  if (!name || name.length > 80) throw new HttpError(400, "Name must contain 1 to 80 characters");
  return name;
}

/** Both APIs validate inside one queue and publish only a successfully persisted graph. */
export class LayoutChanges {
  readonly #views = new Set<LayoutView>();
  #tail = Promise.resolve();
  constructor(
    hub: LayoutView,
    private readonly matter: MatterAdmin,
    private readonly catalog: DeviceCatalog,
    private readonly organization: Organization | null,
    private readonly path: string | null,
    private readonly log: Log,
  ) {
    this.attach(hub);
  }

  attach(view: LayoutView) {
    this.#views.add(view);
  }

  removeNode(id: number, signal: AbortSignal) {
    return this.#serialize(async () => {
      signal.throwIfAborted();
      await this.matter.removeNode(id, signal);
      this.organization?.removeDevice(DeviceIdentity.matter(id));
    });
  }

  #serialize(change: () => Promise<void>) {
    const task = this.#tail.then(change);
    this.#tail = task.catch(() => {});
    return task;
  }
  #manage(change: (org: Organization) => void | Promise<void>) {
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
      const config = await update;
      const commits = Array.from(this.#views, (view) => view.prepareLayout(config));
      for (const commit of commits) commit();
    } catch (error) {
      this.log.warn("layout update failed", { error });
      throw new HttpError(409, "Group changes could not be saved. Refresh and try again.");
    }
  }
  createType(name: string) {
    return this.#manage((org) => {
      org.createType(name);
    });
  }
  renameType(id: string, name: string) {
    return this.#manage((org) => {
      org.renameType(id, name);
    });
  }
  deleteType(id: string) {
    return this.#manage((org) => {
      org.deleteType(id);
    });
  }
  createRoom(name: string) {
    return this.#manage(() =>
      this.#publish(editLayout(this.#path(), { action: RoomEdit.Create, name: displayName(name) })),
    );
  }
  renameRoom(id: string, name: string) {
    return this.#manage(() =>
      this.#publish(editLayout(this.#path(), { action: RoomEdit.Rename, id, name: displayName(name) })),
    );
  }
  deleteRoom(id: string) {
    return this.#manage(async (org) => {
      await this.#publish(editLayout(this.#path(), { action: RoomEdit.Delete, id }));
      org.removeGroup(id);
    });
  }
  renameLight(key: DeviceIdentity, name: string) {
    return this.#manage(() => {
      const id = this.catalog.lightId(key);
      if (!id) throw new HttpError(400, "Govee device not found");
      return this.#publish(editLayout(this.#path(), { action: DeviceEdit.Rename, id, name: displayName(name) }));
    });
  }

  assign(key: DeviceIdentity, groups: string[] | undefined, typeId: string | null | undefined) {
    return this.#manage(async (org) => {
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
        else org.assignGroups(device.key, groups);
      }
      if (typeId !== undefined) org.assign(device.key, typeId);
    });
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
