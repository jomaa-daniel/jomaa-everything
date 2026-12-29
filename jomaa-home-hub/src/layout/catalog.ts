import type { Hub, DeviceTarget } from "../hub.js";
import type { Organization } from "../organization.js";
import type { MatterAdmin, NodeSummary } from "../matter/nodes.js";
import type { HealthStore } from "../health/store.js";
import { Connectivity } from "../health/connectivity.js";
import { settings } from "../settings.js";
import { HttpError } from "../http/message.js";

import { DeviceIdentity } from "./identity.js";
type HealthReport = ReturnType<HealthStore["list"]>[number];
type Membership = { nodeId: number | null; endpoints: number[]; targetIds: string[] };
export type Resource = {
  key: DeviceIdentity;
  name: string;
  reportedType: string;
  capabilities: string[];
  groupIds: string[];
  layout: Membership | null;
};

function lightFeatures({ features }: DeviceTarget) {
  const result = ["Power"];
  if (features.brightness) result.push("Brightness");
  if (features.color) result.push("Color");
  if (features.colorTemperature) result.push("White temperature");
  return result;
}

/** Both inventory views use the same identities, type assignments and direct memberships. */
export class DeviceCatalog {
  readonly #connectivity: Connectivity;
  constructor(
    private readonly hub: Hub,
    private readonly matter: MatterAdmin,
    private readonly store: HealthStore | null,
    private readonly organization: Organization | null,
  ) {
    this.#connectivity = new Connectivity(hub);
  }

  rooms() {
    return this.hub.rooms();
  }

  #light(target: DeviceTarget): Resource {
    return {
      key: DeviceIdentity.light(target.id),
      name: target.name,
      reportedType: "Light",
      capabilities: lightFeatures(target),
      groupIds: this.hub.directGroupsForTarget(target.id),
      layout: { nodeId: null, endpoints: [], targetIds: [target.id] },
    };
  }
  #node(node: NodeSummary): Resource {
    const key = DeviceIdentity.matter(node.nodeId);
    const controllable = node.lightEndpoints.length > 0;
    return {
      key,
      name: node.label || node.product || `Matter device ${node.nodeId}`,
      reportedType: node.type,
      capabilities: node.capabilities,
      groupIds: controllable ? this.hub.directGroupsForMatter(node.nodeId) : (this.organization?.groups(key) ?? []),
      layout: controllable ? { nodeId: node.nodeId, endpoints: node.lightEndpoints, targetIds: [] } : null,
    };
  }
  #reporter(device: HealthReport): Resource {
    const key = DeviceIdentity.reporter(device.id);
    return {
      key,
      name: device.name,
      reportedType: "Health reporter",
      capabilities: device.capabilities,
      groupIds: this.organization?.groups(key) ?? [],
      layout: null,
    };
  }
  #nodes() {
    return this.matter.ready ? this.matter.nodes() : [];
  }
  #lights() {
    return this.hub.cloudLights().map(({ target }) => this.#light(target));
  }
  #resources() {
    return [
      ...this.#lights(),
      ...this.#nodes().map((n) => this.#node(n)),
      ...(this.store?.list() ?? []).map((d) => this.#reporter(d)),
    ];
  }
  resolve(encoded: string) {
    const found = this.#resources().find((d) => d.key.toJSON() === encoded);
    if (!found) throw new HttpError(400, "Device not found");
    return found.key;
  }
  find(key: DeviceIdentity) {
    return this.#resources().find((d) => d.key.same(key));
  }
  lightId(key: DeviceIdentity) {
    return this.#lights().find((d) => d.key.same(key))?.layout?.targetIds[0];
  }

  management() {
    const org = this.organization;
    if (!org) throw new HttpError(503, "Management is unavailable");
    const devices = this.#resources().map(({ key, name, reportedType, capabilities, groupIds }) => ({
      key: key.toJSON(),
      name,
      source: key.source,
      reportedType,
      capabilities,
      groupIds,
      typeId: org.assignedType(key)?.id ?? null,
    }));
    return { types: org.types(), matterConnected: this.matter.ready, groups: this.rooms(), devices };
  }

  #membership({ key, groupIds, layout }: Resource) {
    const groups =
      layout && layout.nodeId !== null ? this.hub.groupsForMatter(layout.nodeId) : this.hub.groupNames(groupIds);
    return { assignedType: this.organization?.assignedType(key) ?? null, groupIds, groups };
  }

  async diagnostics(store: HealthStore) {
    const lights = await this.#connectivity.govee();
    const { historyLimit, liveRows, reconnectMilliseconds } = settings.i2c;
    return {
      goveeDevices: lights.map((light) => {
        const entry = this.#light(light);
        return { ...light, ...this.#membership(entry), type: entry.reportedType, capabilities: entry.capabilities };
      }),
      matterNodes: this.#nodes().map((node) => ({ ...node, ...this.#membership(this.#node(node)) })),
      devices: store.list().map((d) => ({ ...d, ...this.#membership(this.#reporter(d)) })),
      matterConnected: this.matter.ready,
      retentionDays: store.retentionDays,
      health: settings.health,
      i2c: { historyLimit, liveRows, reconnectMilliseconds },
      groups: this.rooms().map(({ id, name }) => ({ id, name })),
    };
  }
}
