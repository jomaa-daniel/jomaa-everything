import type { DeviceCatalog } from "../layout/catalog.js";
import { DeviceEdit, RoomEdit, TypeEdit } from "../layout/protocol.js";
import type { LayoutChanges } from "../layout/changes.js";
import { OrganizationError, type Organization } from "../organization.js";
import { JsonShapeError, type Fields } from "../json.js";
import type { Log } from "../log.js";
import { Capability, type Router } from "../http/router.js";
import { HttpError, readBody, writeJSON } from "../http/message.js";

/** Decode each management request into a single operation before queueing it. */
export class Management {
  constructor(
    private readonly catalog: DeviceCatalog,
    private readonly changes: LayoutChanges,
    private readonly log: Log,
  ) {}
  register(router: Router) {
    router.get("/api/manage", Capability.Manage, ({ res }) => {
      writeJSON(res, 200, this.catalog.management());
    });
    router.post("/api/manage", Capability.Manage, async ({ req, res }) => {
      const body = await readBody(req);
      try {
        await this.changes.manage(this.#decode(body));
      } catch (error) {
        if (error instanceof JsonShapeError || error instanceof HttpError) throw error;
        if (error instanceof OrganizationError) throw new HttpError(400, error.message);
        this.log.error("management update failed", { error });
        throw new HttpError(500, "Management update failed. Refresh and try again.");
      }
      writeJSON(res, 200, { ok: true });
    });
  }
  #decode(body: Fields): (org: Organization) => void | Promise<void> {
    const action = body.string("action");
    switch (action) {
      case TypeEdit.Create: {
        const name = body.only("action", "name").string("name") ?? "";
        return (org) => {
          org.createType(name);
        };
      }
      case TypeEdit.Rename: {
        const id = body.only("action", "id", "name").string("id") ?? "";
        const name = body.string("name") ?? "";
        return (org) => {
          org.renameType(id, name);
        };
      }
      case TypeEdit.Delete: {
        const id = body.only("action", "id").string("id") ?? "";
        return (org) => {
          org.deleteType(id);
        };
      }
      case RoomEdit.Create: {
        body.string("id");
        const name = body.only("action", "id", "name").string("name") ?? "";
        return () => this.changes.createRoom(name);
      }
      case RoomEdit.Rename: {
        const id = body.only("action", "id", "name").string("id");
        const name = body.string("name") ?? "";
        return () => this.changes.renameRoom(id, name);
      }
      case RoomEdit.Delete: {
        body.string("name");
        const id = body.only("action", "id", "name").string("id");
        return (org) => this.changes.deleteRoom(org, id);
      }
      case DeviceEdit.Rename: {
        body.only("action", "key", "name").required("key", "name");
        const key = body.string("key") ?? "",
          name = (body.string("name") ?? "").trim();
        return () => this.changes.rename(key, name);
      }
      case DeviceEdit.Assign: {
        const key = body.only("action", "key", "typeId", "groupIds").required("key").string("key") ?? "";
        const type = body.has("typeId") ? body.string("typeId") : undefined;
        if (body.has("groupIds") && !Array.isArray(body.value("groupIds")))
          throw new HttpError(400, "groupIds must be a list");
        const groups = body.has("groupIds")
          ? body.list("groupIds").map((value) => {
              if (typeof value !== "string") throw new HttpError(400, "Invalid group");
              return value;
            })
          : undefined;
        return (org) => this.changes.assign(org, key, groups, type);
      }
      default:
        throw new HttpError(400, "Unknown management action");
    }
  }
}
