import { MatterDevice } from "../layout/protocol.js";
import { HttpError, writeJSON, readBody, withTimeout } from "../http/message.js";
import { Capability, type RequestContext, type Router } from "../http/router.js";
import { runtime } from "../runtime-settings.js";
import { type Hub } from "../hub.js";
import { type MatterAdmin, MatterError, MatterNotReadyError } from "../matter/nodes.js";
import { type Organization } from "../organization.js";
import { type LayoutChanges } from "../layout/changes.js";

function positiveNode(raw = "") {
  const value = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value)) throw new HttpError(400, "invalid Matter node ID");
  return value;
}
export class MatterRoutes {
  constructor(
    private readonly matter: MatterAdmin,
    private readonly hub: Hub,
    private readonly layout: LayoutChanges,
    private readonly organization: Organization | null,
  ) {}

  register(routes: Router) {
    routes.get("/api/matter/nodes", Capability.Devices, (context) => this.#matterNodes(context));
    routes.get("/api/matter/discover", Capability.Devices, (context) => this.#matterDiscover(context));
    routes.post("/api/matter/register", Capability.Devices, (context) => this.#matterRegister(context));
    routes.patch("/api/matter/nodes/{nodeId}/name", Capability.Devices, (context) => this.#matterRename(context));
    routes.patch("/api/matter/nodes/{nodeId}/group", Capability.Devices, (context) => this.#matterGroup(context));
    routes.delete("/api/matter/nodes/{nodeId}", Capability.Devices, (context) => this.#matterRemove(context));
    routes.post("/api/matter/commission", Capability.Devices, (context) => this.#matterCommission(context));
    routes.post("/api/matter/wifi", Capability.Devices, (context) => this.#matterWiFi(context));
    routes.post("/api/matter/thread", Capability.Devices, (context) => this.#matterThread(context));
  }

  async #matterNodes({ res }: RequestContext): Promise<void> {
    const nodes = await this.#matterCall(() => this.matter.nodes());
    writeJSON(res, 200, { nodes });
  }
  async #matterDiscover({ res, signal }: RequestContext): Promise<void> {
    const devices = await this.#matterCall(() => this.matter.discover(withTimeout(signal, runtime.commandTimeoutMs)));
    writeJSON(res, 200, { devices });
  }

  async #matterRegister({ req, res, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("code", "instanceName");
    const raw = (body.string("code") ?? "").trim();
    const code = raw.startsWith("MT:") ? raw : raw.replace(/[\s-]/g, "");
    const instanceName = body.string("instanceName") ?? "";
    if (code === "" || instanceName === "") throw new HttpError(400, "setup code and selected device are required");
    if (!code.startsWith("MT:") && !/^(?:\d{11}|\d{21})$/.test(code)) {
      throw new HttpError(400, "use an 11- or 21-digit Matter setup code or an MT: QR payload");
    }
    try {
      const node = await this.#matterCall(() =>
        this.matter.register(code, instanceName, withTimeout(signal, runtime.commissionTimeoutMs)),
      );
      writeJSON(res, 201, { node });
    } catch (err) {
      if (err instanceof HttpError) {
        throw new HttpError(err.status, err.message.replaceAll(code, "[redacted]").replaceAll(raw, "[redacted]"));
      }
      throw new HttpError(500, "Matter registration failed. Refresh the inventory before trying again.");
    }
  }

  async #matterRename({ req, res, params }: RequestContext): Promise<void> {
    const nodeId = positiveNode(params[0]);
    const name = ((await readBody(req)).only("name").string("name") ?? "").trim();
    if (name.length < 1 || name.length > 80) throw new HttpError(400, "name must contain 1 to 80 characters");
    const node = await this.#matterCall(() => {
      const subject = this.matter.nodes().find(({ nodeId: id }) => id === nodeId);
      if (!subject) throw new HttpError(404, "Matter node not found");
      return this.matter.rename(subject.nodeId, name);
    });
    writeJSON(res, 200, { node });
  }

  async #matterGroup({ req, res, params }: RequestContext): Promise<void> {
    const nodeId = positiveNode(params[0]);
    const groupId = (await readBody(req)).only("groupId").required("groupId").string("groupId");
    await this.layout.assignNode(nodeId, groupId);
    writeJSON(res, 200, {
      node: { nodeId, groups: this.hub.groupsForMatter(nodeId), groupIds: this.hub.directGroupsForMatter(nodeId) },
    });
  }

  async #matterRemove({ res, params, signal }: RequestContext): Promise<void> {
    const raw = params[0] ?? "";
    const id = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(id)) {
      throw new HttpError(400, "nodeId must be a number");
    }
    await this.#matterCall(() => this.matter.removeNode(id, withTimeout(signal, runtime.commandTimeoutMs)));
    this.organization?.removeDevice(MatterDevice.key(id));
    writeJSON(res, 200, { ok: true });
  }

  async #matterCommission({ req, res, signal }: RequestContext): Promise<void> {
    const body = (await readBody(req)).only("code", "networkOnly");
    const code = body.string("code") ?? "";
    if (code === "") {
      throw new HttpError(400, "code is required");
    }
    const networkOnly = body.bool("networkOnly") ?? false;
    const node = await this.#matterCall(() =>
      this.matter.commission(code, networkOnly, withTimeout(signal, runtime.commissionTimeoutMs)),
    );
    writeJSON(res, 200, { node });
  }

  async #configure({ res }: RequestContext, apply: () => Promise<unknown>) {
    await this.#matterCall(apply);
    writeJSON(res, 200, { ok: true });
  }
  async #matterWiFi(context: RequestContext) {
    const fields = (await readBody(context.req)).only("ssid", "password");
    const network = required(fields.string("ssid"), "ssid");
    await this.#configure(context, () => this.matter.setWiFiCredentials(network, fields.string("password") ?? ""));
  }
  async #matterThread(context: RequestContext) {
    const fields = (await readBody(context.req)).only("dataset");
    const dataset = required(fields.string("dataset"), "dataset");
    await this.#configure(context, () => this.matter.setThreadDataset(dataset));
  }
  async #matterCall<T>(operation: () => T | Promise<T>): Promise<T> {
    try {
      if (!this.matter.ready) throw new MatterNotReadyError();
      return await operation();
    } catch (error) {
      if (error instanceof DOMException) throw new HttpError(504, error.message);
      if (error instanceof MatterNotReadyError) throw new HttpError(503, error.message);
      if (error instanceof MatterError) throw new HttpError(502, error.message);
      throw error;
    }
  }
}
function required(value: string | null, field: string) {
  if (!value) throw new HttpError(400, field + " is required");
  return value;
}
