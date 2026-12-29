import type { IncomingMessage } from "node:http";
import { BodyLimitError } from "../request-body.js";
import type { DeviceCatalog } from "../layout/catalog.js";
import { DeviceEdit, RoomEdit, TypeEdit } from "../layout/protocol.js";
import type { LayoutChanges } from "../layout/changes.js";
import { OrganizationError } from "../organization.js";
import { JsonShapeError, type Fields } from "../json.js";
import type { Log } from "../log.js";
import { Capability, type Router } from "../http/router.js";
import { HttpError, readBody } from "../http/message.js";

export type LayoutRequests = Pick<Management, "update"> & {
  readonly changes: Pick<LayoutChanges, "assignNode" | "removeNode">;
};

/** Decode each management request into a single operation before queueing it. */
export class Management {
  constructor(
    private readonly catalog: DeviceCatalog,
    readonly changes: LayoutChanges,
    private readonly log: Log,
  ) {}
  register(router: Router) {
    const manage = router.json(Capability.Manage);
    manage.get("/api/manage", () => this.catalog.management());
    manage.post("/api/manage", ({ req }) => this.update(req));
  }
  async update(req: IncomingMessage) {
    try {
      await this.#apply(await readBody(req));
    } catch (error) {
      if (error instanceof JsonShapeError) throw new HttpError(400, "bad request body: " + error.message);
      if (error instanceof BodyLimitError) throw new HttpError(413, error.message);
      if (error instanceof HttpError) throw error;
      if (error instanceof OrganizationError) throw new HttpError(400, error.message);
      this.log.error("management update failed", { error });
      throw new HttpError(500, "Management update failed. Refresh and try again.");
    }
    return { ok: true };
  }
  #apply(body: Fields) {
    const writer = this.changes;
    const action = body.string("action");
    switch (action) {
      case TypeEdit.Create:
        return writer.createType(body.only("action", "name").string("name") ?? "");
      case TypeEdit.Rename:
        return writer.renameType(body.only("action", "id", "name").string("id") ?? "", body.string("name") ?? "");
      case TypeEdit.Delete:
        return writer.deleteType(body.only("action", "id").string("id") ?? "");
      case RoomEdit.Create:
      case RoomEdit.Rename:
      case RoomEdit.Delete: {
        const id = body.only("action", "id", "name").string("id") ?? "";
        const name = body.string("name") ?? "";
        if (action === RoomEdit.Create) return writer.createRoom(name);
        if (action === RoomEdit.Rename) return writer.renameRoom(id, name);
        return writer.deleteRoom(id);
      }
      case DeviceEdit.Rename:
        return writer.renameLight(
          this.catalog.resolve(body.exact("action", "key", "name").string("key") ?? ""),
          body.string("name") ?? "",
        );
      case DeviceEdit.Assign: {
        const key = body.only("action", "key", "typeId", "groupIds").required("key").string("key") ?? "";
        const type = body.has("typeId") ? body.string("typeId") : undefined;
        const groups = body.has("groupIds") ? body.value("groupIds") : undefined;
        if (groups !== undefined && !Array.isArray(groups)) throw new HttpError(400, "groupIds must be a list");
        return writer.assign(
          this.catalog.resolve(key),
          groups?.map((group) => {
            if (typeof group !== "string") throw new HttpError(400, "Invalid group");
            return group;
          }),
          type,
        );
      }
      default:
        throw new HttpError(400, "Unknown management action");
    }
  }
}
