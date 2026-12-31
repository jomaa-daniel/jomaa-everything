import type { MatterNode, NodeSummary } from "./nodes.js";
import { isObject } from "../json.js";

export const Cluster = { Power: 6, Level: 8, Color: 0x0300 } as const;
export type Cluster = (typeof Cluster)[keyof typeof Cluster];
export enum ColorAttribute {
  Hue = 0,
  CurrentX = 3,
  Temperature = 7,
  MinTemperature = 0x400b,
  MaxTemperature = 0x400c,
}
export const vendorAttribute = "0/40/1";
const productAttribute = "0/40/3";
const nameAttribute = "0/40/5";
const sensorClusters = new Map<number, string>([
  [1026, "Temperature sensing"],
  [1029, "Humidity sensing"],
  [1030, "Occupancy sensing"],
  [1024, "Light sensing"],
  [69, "Contact sensing"],
  [91, "Air quality"],
  [257, "Door lock"],
  [258, "Window covering"],
  [513, "Thermostat"],
  [514, "Fan"],
  [144, "Power monitoring"],
  [145, "Energy monitoring"],
  [1286, "Media playback"],
]);

const Descriptor = { DeviceTypes: 0, Servers: 1 } as const;
const descriptorCluster = 29;

/** Descriptor lists can advertise sensors even when no measurements have arrived. */
class Descriptors {
  readonly types = new Set<number>();
  readonly #clusters = new Set<number>();
  add(cluster: number, attribute: number, value: unknown) {
    this.#clusters.add(cluster);
    if (cluster !== descriptorCluster || !Array.isArray(value)) return;
    const entries: readonly unknown[] = value;
    if (attribute === Descriptor.Servers) {
      for (const id of entries) if (typeof id === "number") this.#clusters.add(id);
    } else if (attribute === Descriptor.DeviceTypes) {
      for (const entry of entries) {
        const id = isObject(entry) ? entry["0"] : undefined;
        if (typeof id === "number" && Number.isInteger(id) && id >= 0) this.types.add(id);
      }
    }
  }
  *sensors() {
    for (const [cluster, label] of sensorClusters) if (this.#clusters.has(cluster)) yield label;
  }
}

/** Endpoint zero describes the node and cannot be commanded as a light. */
function capabilities(attributes: MatterNode["attributes"]) {
  const descriptors = new Descriptors();
  const controls = new Set<number>(),
    colors = new Set<number>();
  const lights: number[] = [];
  for (const [path, value] of Object.entries(attributes)) {
    const match = /^(0|[1-9]\d*)\/(\d+)\/(\d+)$/.exec(path);
    if (!match) continue;
    const endpoint = Number(match[1]),
      cluster = Number(match[2]),
      attribute = Number(match[3]);
    descriptors.add(cluster, attribute, value);
    if (!endpoint) continue;
    if (cluster === Cluster.Color) colors.add(attribute);
    if (attribute !== 0) continue;
    controls.add(cluster);
    if (cluster === Cluster.Power && typeof value === "boolean") lights.push(endpoint);
  }
  const labels: string[] = [];
  if (controls.has(Cluster.Power)) labels.push("Power");
  if (controls.has(Cluster.Level)) labels.push("Brightness");
  if (colors.has(ColorAttribute.Hue) || colors.has(ColorAttribute.CurrentX)) labels.push("Color");
  if (colors.has(ColorAttribute.Temperature)) labels.push("White temperature");
  labels.push(...descriptors.sensors());
  return { lights: lights.sort((a, b) => a - b), types: descriptors.types, labels };
}
export function summarize(
  node: MatterNode,
  typeName: (id: number) => string | null = (id) => `Device type 0x${id.toString(16)}`,
): NodeSummary {
  const { nodeId, available, isBridge, displayName, attributes, lastSeen, uptimeSeconds, uptimeObservedAt } = node;
  const details = capabilities(attributes);
  const text = (raw: unknown) => (typeof raw === "string" && raw ? raw : null);
  const names = Array.from(details.types, typeName).filter((name) => name !== null);
  return {
    nodeId,
    available,
    isBridge,
    lastSeen,
    uptimeSeconds,
    uptimeObservedAt,
    label: displayName ?? text(attributes[nameAttribute]),
    vendor: text(attributes[vendorAttribute]),
    product: text(attributes[productAttribute]),
    type: isBridge ? "Bridge" : names.join(", ") || "Unknown",
    lightEndpoints: details.lights,
    capabilities: details.labels,
  };
}
