import type { Log } from "../log.js";
import { Rejection } from "../rejection.js";
import { JsonShapeError } from "../json.js";
import type { IncomingMessage } from "node:http";
import { BodyLimitError, checkRequest } from "../request-body.js";
import type { LayoutChanges } from "../layout/changes.js";
import { DeviceEdit, RoomEdit, TypeEdit } from "../layout/protocol.js";
import { HttpError, readBody } from "./message.js";

/** Both HTTP implementations decode the management wire format at the boundary. */
export type LayoutRequests = Pick<
  LayoutChanges,
  | "createRoom"
  | "renameRoom"
  | "deleteRoom"
  | "createType"
  | "renameType"
  | "deleteType"
  | "assign"
  | "renameLight"
  | "assignNode"
  | "removeNode"
> & { readonly catalog: Pick<LayoutChanges["catalog"], "resolve" | "management"> };
export async function updateLayout(req: IncomingMessage, layout: LayoutRequests, log: Pick<Log, "error">) {
  try {
    return await submit(req, layout);
  } catch (error) {
    if (error instanceof Rejection || error instanceof JsonShapeError || error instanceof BodyLimitError) throw error;
    log.error("management update failed", { error });
    throw new HttpError(500, "Management update failed. Refresh and try again.");
  }
}
async function submit(req: IncomingMessage, layout: LayoutRequests) {
  const body = await readBody(req);
  const check = () => {
    checkRequest(req);
  };
  const id = () => body.string("id") ?? "";
  const name = () => body.string("name") ?? "";
  const key = () => body.required("key").string("key") ?? "";
  const action = body.string("action");
  switch (action) {
    case RoomEdit.Create:
    case RoomEdit.Rename:
    case RoomEdit.Delete: {
      body.only("action", "id", "name");
      const room = id(),
        title = name();
      if (action === RoomEdit.Delete) await layout.deleteRoom(check, room);
      else if (action === RoomEdit.Rename) await layout.renameRoom(check, room, title);
      else await layout.createRoom(check, title);
      break;
    }
    case TypeEdit.Create:
      body.only("action", "name");
      await layout.createType(check, name());
      break;
    case TypeEdit.Rename:
      body.only("action", "name", "id");
      await layout.renameType(check, id(), name());
      break;
    case TypeEdit.Delete:
      body.only("action", "id");
      await layout.deleteType(check, id());
      break;
    case DeviceEdit.Rename:
      body.exact("action", "key", "name");
      await layout.renameLight(check, layout.catalog.resolve(key()), name());
      break;
    case DeviceEdit.Assign: {
      body.only("action", "key", "typeId", "groupIds");
      const target = key();
      const type = body.has("typeId") ? body.string("typeId") : undefined;
      const groups = body.has("groupIds") ? body.value("groupIds") : undefined;
      if (groups !== undefined && !Array.isArray(groups)) throw new HttpError(400, "groupIds must be a list");
      const device = layout.catalog.resolve(target);
      const ids = groups?.map((value) => {
        if (typeof value !== "string") throw new HttpError(400, "Invalid group");
        return value;
      });
      await layout.assign(check, device, ids, type);
      break;
    }
    default:
      throw new HttpError(400, "Unknown management action");
  }
  return { ok: true };
}
