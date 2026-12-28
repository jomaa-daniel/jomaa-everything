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

/** A node can advertise capabilities through its descriptors or through individual endpoint reports. */
class NodeCapabilities {
  readonly #clusters = new Set<number>();
  readonly #attributes = new Map<number, Set<number>>();
  readonly types = new Set<number>();
  readonly lights: number[] = [];
  constructor(node: MatterNode) {
    for (const [path, value] of Object.entries(node.attributes)) {
      const match = /^(0|[1-9]\d*)\/(\d+)\/(\d+)$/.exec(path);
      if (!match) continue;
      const endpoint = Number(match[1]),
        cluster = Number(match[2]),
        attribute = Number(match[3]);
      this.#clusters.add(cluster);
      if (cluster === 29 && Array.isArray(value)) this.descriptor(attribute, value);
      if (!endpoint) continue;
      const present = this.#attributes.get(cluster) ?? new Set<number>();
      present.add(attribute);
      this.#attributes.set(cluster, present);
      if (cluster === Cluster.Power && attribute === 0 && typeof value === "boolean") this.lights.push(endpoint);
    }
    this.lights.sort((a, b) => a - b);
  }
  private descriptor(attribute: number, entries: readonly unknown[]) {
    for (const entry of entries) {
      if (attribute === 1 && typeof entry === "number") this.#clusters.add(entry);
      if (attribute !== 0 || !isObject(entry)) continue;
      const id = entry["0"];
      if (typeof id === "number" && Number.isInteger(id) && id >= 0) this.types.add(id);
    }
  }
  labels() {
    const labels: string[] = [];
    if (this.#attributes.get(Cluster.Power)?.has(0)) labels.push("Power");
    if (this.#attributes.get(Cluster.Level)?.has(0)) labels.push("Brightness");
    const color = this.#attributes.get(Cluster.Color);
    if (color?.has(ColorAttribute.Hue) || color?.has(ColorAttribute.CurrentX)) labels.push("Color");
    if (color?.has(ColorAttribute.Temperature)) labels.push("White temperature");
    for (const [cluster, label] of sensorClusters) if (this.#clusters.has(cluster)) labels.push(label);
    return labels;
  }
}
export function summarize(
  node: MatterNode,
  typeName: (id: number) => string | null = (id) => `Device type 0x${id.toString(16)}`,
): NodeSummary {
  const { nodeId, available, isBridge, displayName, attributes, lastSeen, uptimeSeconds, uptimeObservedAt } = node;
  const details = new NodeCapabilities(node);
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
    capabilities: details.labels(),
  };
}
