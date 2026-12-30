import { Connectivity } from "../health/connectivity.js";
import type { HealthStore } from "../health/store.js";
import type { DeviceTarget, Hub } from "../hub.js";
import type { MatterAdmin, NodeSummary } from "../matter/nodes.js";
import type { Organization } from "../organization.js";
import { Rejection } from "../rejection.js";
import { settings } from "../settings.js";
import { DeviceIdentity } from "./identity.js";

export function nodeLayout(node: NodeSummary) {
  return {
    name: node.label || node.product || "Matter device " + String(node.nodeId),
    nodeId: node.nodeId,
    endpoints: node.lightEndpoints,
    targetIds: [],
  };
}
type Membership = { nodeId: number | null; endpoints: number[]; targetIds: string[] };

export class DeviceCatalog {
  readonly #status: Connectivity;
  constructor(
    private readonly hub: Hub,
    private readonly matter: Pick<MatterAdmin, "ready" | "nodes">,
    private readonly health: HealthStore | null,
    private readonly types: Pick<Organization, "groups" | "types" | "assignedType"> | null,
  ) {
    this.#status = new Connectivity(hub);
  }
  requireRooms(ids: string[], reason = "Group not found") {
    const available = new Set(this.hub.rooms().map((room) => room.id));
    if (!ids.every((id) => available.has(id))) throw new Rejection(400, reason);
  }
  #describe(
    key: DeviceIdentity,
    name: string,
    reportedType: string,
    capabilities: string[],
    layout: Membership | null,
  ) {
    const nodeId = layout?.nodeId;
    const lightId = layout?.targetIds[0];
    const groupIds = lightId
      ? this.hub.directGroupsForTarget(lightId)
      : nodeId != null
        ? this.hub.directGroupsForMatter(nodeId)
        : (this.types?.groups(key) ?? []);
    const assignedType = this.types?.assignedType(key) ?? null;
    return {
      key,
      layout,
      name,
      lightId,
      view: {
        name,
        reportedType,
        capabilities,
        key: key.toJSON(),
        source: key.source,
        groupIds,
        typeId: assignedType?.id ?? null,
      },
      details: () => ({
        groupIds,
        assignedType,
        groups: nodeId == null ? this.hub.groupNames(groupIds) : this.hub.groupsForMatter(nodeId),
      }),
    };
  }
  #lamp({ id, name, features }: DeviceTarget) {
    const actions = ["Power"];
    if (features.brightness) actions.push("Brightness");
    if (features.color) actions.push("Color");
    if (features.colorTemperature) actions.push("White temperature");
    return this.#describe(DeviceIdentity.light(id), name, "Light", actions, {
      nodeId: null,
      endpoints: [],
      targetIds: [id],
    });
  }
  #node(node: NodeSummary) {
    const spec = nodeLayout(node);
    return this.#describe(
      DeviceIdentity.matter(node.nodeId),
      spec.name,
      node.type,
      node.capabilities,
      spec.endpoints.length ? spec : null,
    );
  }
  #report(device: ReturnType<HealthStore["list"]>[number]) {
    return this.#describe(
      DeviceIdentity.reporter(device.id),
      device.name,
      "Health reporter",
      device.capabilities,
      null,
    );
  }
  #nodes() {
    return this.matter.ready ? this.matter.nodes() : [];
  }
  *#inventory() {
    for (const binding of this.hub.cloudLights()) yield this.#lamp(binding.target);
    for (const node of this.#nodes()) yield this.#node(node);
    for (const reporter of this.health?.list() ?? []) yield this.#report(reporter);
  }
  resolve(encoded: string) {
    for (const { key } of this.#inventory()) if (key.toJSON() === encoded) return key;
    throw new Rejection(400, "Device not found");
  }
  current(id: DeviceIdentity) {
    for (const item of this.#inventory()) if (item.key.same(id)) return item;
    throw new Rejection(400, "Device not found");
  }
  management() {
    if (!this.types) throw new Rejection(503, "Management is unavailable");
    return {
      types: this.types.types(),
      groups: this.hub.rooms(),
      devices: Array.from(this.#inventory(), (item) => item.view),
      matterConnected: this.matter.ready,
    };
  }
  async diagnostics(store: HealthStore) {
    const connected = await this.#status.govee();
    const { historyLimit, liveRows, reconnectMilliseconds } = settings.i2c;
    return {
      matterConnected: this.matter.ready,
      health: settings.health,
      retentionDays: store.retentionDays,
      i2c: { historyLimit, liveRows, reconnectMilliseconds },
      groups: this.hub.rooms().map(({ id, name }) => ({ id, name })),
      devices: store.list().map((d) => ({ ...d, ...this.#report(d).details() })),
      matterNodes: this.#nodes().map((n) => ({ ...n, ...this.#node(n).details() })),
      goveeDevices: connected.map((d) => {
        const { details, view } = this.#lamp(d);
        return { ...d, ...details(), type: view.reportedType, capabilities: view.capabilities };
      }),
    };
  }
}
