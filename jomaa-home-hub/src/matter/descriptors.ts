import type { MatterNode, NodeSummary } from "./nodes.js";
import { isObject } from "../json.js";
// Basic Information cluster (0x28) attributes on endpoint 0.
const attrVendorName = "0/40/1";
const attrProductName = "0/40/3";
const attrNodeLabel = "0/40/5";

/** The listing form of a node. */
export function summarize(
  n: MatterNode,
  typeName: (id: number) => string | null = (id) => `Device type 0x${id.toString(16)}`,
): NodeSummary {
  const text = (attr: string) => {
    const v = n.attributes[attr];
    return typeof v === "string" && v !== "" ? v : null;
  };
  const types = new Set<number>();
  const clusters = new Set<number>();
  for (const [path, value] of Object.entries(n.attributes)) {
    const parts = path.split("/").map(Number);
    if (parts[1] !== undefined) clusters.add(parts[1]);
    if (/^\d+\/29\/0$/.test(path) && Array.isArray(value)) {
      for (const entry of value) {
        if (isObject(entry)) {
          const id = entry["0"];
          if (typeof id === "number" && Number.isInteger(id) && id >= 0) types.add(id);
        }
      }
    }
    if (/^\d+\/29\/1$/.test(path) && Array.isArray(value)) {
      for (const id of value) if (typeof id === "number") clusters.add(id);
    }
  }
  const paths = Object.keys(n.attributes);
  const capabilities: string[] = [];
  if (paths.some((path) => /^[1-9]\d*\/6\/0$/.test(path))) capabilities.push("Power");
  if (paths.some((path) => /^[1-9]\d*\/8\/0$/.test(path))) capabilities.push("Brightness");
  if (paths.some((path) => /^[1-9]\d*\/768\/(0|3)$/.test(path))) capabilities.push("Color");
  if (paths.some((path) => /^[1-9]\d*\/768\/7$/.test(path))) capabilities.push("White temperature");
  for (const [id, label] of [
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
  ] as const)
    if (clusters.has(id)) capabilities.push(label);
  const descriptions = [...types].map(typeName).filter((name) => name !== null);
  return {
    nodeId: n.nodeId,
    available: n.available,
    isBridge: n.isBridge,
    lightEndpoints: Object.entries(n.attributes)
      .filter(([path, value]) => /^[1-9]\d*\/6\/0$/.test(path) && typeof value === "boolean")
      .map(([path]) => Number(path.split("/")[0]))
      .sort((a, b) => a - b),
    vendor: text(attrVendorName),
    product: text(attrProductName),
    label: n.displayName ?? text(attrNodeLabel),
    lastSeen: n.lastSeen,
    uptimeSeconds: n.uptimeSeconds,
    uptimeObservedAt: n.uptimeObservedAt,
    type: n.isBridge ? "Bridge" : descriptions.join(", ") || "Unknown",
    capabilities,
  };
}
