import type { Hub } from "../hub.js";
import type { LayoutChanges } from "../layout/changes.js";
import { MatterError, MatterNotReadyError, nodeName, type MatterAdmin } from "../matter/nodes.js";
import { HttpError, readBody, withTimeout } from "../http/message.js";
import { Capability, type Router, type RequestContext } from "../http/router.js";
import { runtime } from "../runtime-settings.js";
import { checkRequest } from "../request-body.js";

function selected({ params: [raw = ""] }: RequestContext) {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || !/^[1-9]\d*$/.test(raw)) throw new HttpError(400, "invalid Matter node ID");
  return id;
}
function text(value: string | null, key: string) {
  if (value) return value;
  throw new HttpError(400, key + " is required");
}
const deadline = ({ signal }: RequestContext) => withTimeout(signal, runtime.commandTimeoutMs);
const pairing = ({ signal }: RequestContext) => withTimeout(signal, runtime.commissionTimeoutMs);
const guard =
  ({ req }: RequestContext) =>
  () => {
    checkRequest(req);
  };

export class MatterRoutes {
  constructor(
    private readonly radio: MatterAdmin,
    private readonly hub: Pick<Hub, "groupsForMatter" | "directGroupsForMatter">,
    private readonly changes: Pick<LayoutChanges, "assignNode" | "removeNode">,
  ) {}
  async #send<T>(operation: (radio: MatterAdmin) => Promise<T> | T) {
    if (!this.radio.ready) throw new HttpError(503, new MatterNotReadyError().message);
    try {
      return await operation(this.radio);
    } catch (error) {
      if (error instanceof MatterError) throw new HttpError(502, error.message);
      if (error instanceof DOMException) throw new HttpError(504, error.message);
      if (error instanceof MatterNotReadyError) throw new HttpError(503, error.message);
      throw error;
    }
  }
  register(routes: Router) {
    const api = routes.json(Capability.Devices, "/api/matter");
    api.get("/nodes", () => this.#send((radio) => ({ nodes: radio.nodes() })));
    api.get("/discover", (ctx) => this.#send(async (radio) => ({ devices: await radio.discover(deadline(ctx)) })));
    api.post("/register", (ctx) => this.#register(ctx), 201);
    api.post("/commission", async (ctx) => {
      const input = (await readBody(ctx.req)).only("code", "networkOnly");
      const code = text(input.string("code"), "code"),
        networkOnly = input.bool("networkOnly") ?? false;
      return { node: await this.#send((radio) => radio.commission(code, networkOnly, pairing(ctx))) };
    });
    api.post("/wifi", async ({ req }) => {
      const input = (await readBody(req)).only("password", "ssid");
      const ssid = text(input.string("ssid"), "ssid"),
        password = input.string("password") ?? "";
      await this.#send((radio) => radio.setWiFiCredentials(ssid, password));
      return { ok: true };
    });
    api.post("/thread", async ({ req }) => {
      const dataset = text((await readBody(req)).only("dataset").string("dataset"), "dataset");
      await this.#send((radio) => radio.setThreadDataset(dataset));
      return { ok: true };
    });
    const member = "/nodes/{nodeId}";
    api.patch(member + "/group", async (ctx) => {
      const nodeId = selected(ctx);
      const input = await readBody(ctx.req);
      await this.changes.assignNode(guard(ctx), nodeId, input.exact("groupId").string("groupId"));
      return {
        node: { nodeId, groups: this.hub.groupsForMatter(nodeId), groupIds: this.hub.directGroupsForMatter(nodeId) },
      };
    });
    api.patch(member + "/name", async (ctx) => {
      const id = selected(ctx);
      const input = (await readBody(ctx.req)).only("name");
      try {
        const name = nodeName(input.string("name") ?? "");
        return {
          node: await this.#send((radio) => {
            if (!radio.nodes().some((n) => n.nodeId === id)) throw new HttpError(404, "Matter node not found");
            return radio.rename(id, name);
          }),
        };
      } catch (reason) {
        if (reason instanceof RangeError) throw new HttpError(400, reason.message);
        throw reason;
      }
    });
    api.delete(member, async (ctx) => {
      const id = selected(ctx);
      await this.#send(() => this.changes.removeNode(guard(ctx), id, deadline(ctx)));
      return { ok: true };
    });
  }
  async #register(ctx: RequestContext) {
    const input = (await readBody(ctx.req)).only("code", "instanceName");
    const raw = input.string("code")?.trim() ?? "",
      instance = input.string("instanceName");
    const qr = raw.startsWith("MT:"),
      code = qr ? raw : raw.replaceAll(/[\s-]/g, "");
    if (!code || !instance) throw new HttpError(400, "setup code and selected device are required");
    if (!qr && !/^\d{11}(?:\d{10})?$/.test(code))
      throw new HttpError(400, "use an 11- or 21-digit Matter setup code or an MT: QR payload");
    try {
      return { node: await this.#send((radio) => radio.register(code, instance, pairing(ctx))) };
    } catch (cause) {
      if (!(cause instanceof HttpError))
        throw new HttpError(500, "Matter registration failed. Refresh the inventory before trying again.");
      throw new HttpError(cause.status, cause.message.replaceAll(raw, "[redacted]").replaceAll(code, "[redacted]"));
    }
  }
}
