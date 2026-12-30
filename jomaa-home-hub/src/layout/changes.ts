import type { Config } from "../config.js";
import type { HealthStore } from "../health/store.js";
import type { Hub } from "../hub.js";
import type { Log } from "../log.js";
import { MatterNotReadyError, type MatterAdmin } from "../matter/nodes.js";
import { OrganizationError, type Organization } from "../organization.js";
import { Rejection } from "../rejection.js";
import { assignMatterGroup, editLayout, MembershipEdit, type Update } from "../group-assignment.js";
import { DeviceCatalog } from "./catalog.js";
import { DeviceIdentity } from "./identity.js";
import { DeviceEdit, RoomEdit } from "./protocol.js";

export interface LayoutView {
  prepareLayout(config: Config): () => void;
}
type Guard = () => void;

function label(raw: string) {
  const name = raw.trim();
  if (!name || name.length > 80) throw new Rejection(400, "Name must contain 1 to 80 characters");
  return name;
}

/** The two sites share this queue. Each operation begins with fresh permissions and inventory. */
export class LayoutChanges {
  readonly catalog: DeviceCatalog;
  readonly #views = new Set<LayoutView>();
  #previous = Promise.resolve();

  constructor(
    hub: Hub,
    private readonly matter: MatterAdmin,
    health: HealthStore | null,
    private readonly org: Organization | null,
    private readonly path: string | null,
    private readonly log: Log,
  ) {
    this.catalog = new DeviceCatalog(hub, matter, health, org);
    this.attach(hub);
  }
  attach(view: LayoutView) {
    this.#views.add(view);
  }

  #schedule(check: Guard, run: () => void | Promise<void>) {
    const task = this.#previous
      .then(() => {
        check();
        return run();
      })
      .catch((error: unknown) => {
        if (error instanceof OrganizationError) throw new Rejection(400, error.message);
        throw error;
      });
    this.#previous = task.catch(() => {});
    return task;
  }
  #organization() {
    if (!this.org || !this.path) throw new Rejection(503, "Management is unavailable");
    return this.org;
  }
  #save(edit: Update) {
    return this.#publish((path) => editLayout(path, edit));
  }
  async #publish(write: (path: string) => Promise<Config>) {
    if (!this.path) throw new Rejection(503, "group editing is unavailable");
    try {
      const layout = await write(this.path);
      const ready = Array.from(this.#views, (view) => view.prepareLayout(layout));
      ready.forEach((publish) => {
        publish();
      });
    } catch (error) {
      this.log.warn("layout update failed", { error });
      throw new Rejection(409, "Group changes could not be saved. Refresh and try again.");
    }
  }
  createType(check: Guard, name: string) {
    return this.#schedule(check, () => {
      this.#organization().createType(name);
    });
  }
  renameType(check: Guard, id: string, name: string) {
    return this.#schedule(check, () => {
      this.#organization().renameType(id, name);
    });
  }
  deleteType(check: Guard, id: string) {
    return this.#schedule(check, () => {
      this.#organization().deleteType(id);
    });
  }
  createRoom(check: Guard, name: string) {
    return this.#schedule(check, () => {
      this.#organization();
      return this.#save({ action: RoomEdit.Create, name: label(name) });
    });
  }
  renameRoom(check: Guard, id: string, name: string) {
    return this.#schedule(check, () => {
      this.#organization();
      return this.#save({ action: RoomEdit.Rename, id, name: label(name) });
    });
  }
  deleteRoom(check: Guard, id: string) {
    return this.#schedule(check, async () => {
      const org = this.#organization();
      await this.#save({ action: RoomEdit.Delete, id });
      org.removeGroup(id);
    });
  }
  renameLight(check: Guard, device: DeviceIdentity, name: string) {
    return this.#schedule(check, () => {
      this.#organization();
      const { lightId } = this.catalog.current(device);
      if (!lightId) throw new Rejection(400, "Govee device not found");
      return this.#save({ action: DeviceEdit.Rename, id: lightId, name: label(name) });
    });
  }
  assign(check: Guard, device: DeviceIdentity, groups: string[] | undefined, type: string | null | undefined) {
    return this.#schedule(check, async () => {
      const org = this.#organization();
      const { key, name, layout } = this.catalog.current(device);
      if (groups === undefined && type === undefined) throw new Rejection(400, "No assignment changes supplied");
      if (type != null) org.requireType(type);
      if (groups) {
        this.catalog.requireRooms(groups);
        if (layout) await this.#save({ action: MembershipEdit.Assign, ...layout, name, groupIds: groups });
        else org.assignGroups(key, groups);
      }
      if (type !== undefined) org.assign(key, type);
    });
  }
  assignNode(check: Guard, id: number, group: string | null) {
    return this.#schedule(check, async () => {
      if (!this.path) throw new Rejection(503, "group editing is unavailable");
      const groupIds = group === null ? [] : [group];
      this.catalog.requireRooms(groupIds, "selected group does not exist");
      if (!this.matter.ready) throw new Rejection(503, new MatterNotReadyError().message);
      const node = this.matter.nodes().find((item) => item.nodeId === id);
      if (!node) throw new Rejection(404, "Matter node not found");
      if (groupIds.length && !node.lightEndpoints.length)
        throw new Rejection(400, "this device has no light or plug endpoints");
      await this.#publish((path) => assignMatterGroup(path, node, group));
    });
  }
  removeNode(check: Guard, id: number, signal: AbortSignal) {
    return this.#schedule(check, async () => {
      signal.throwIfAborted();
      await this.matter.removeNode(id, signal);
      this.org?.removeDevice(DeviceIdentity.matter(id));
    });
  }
}
