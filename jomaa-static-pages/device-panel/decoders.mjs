import {
  roomKind,
  lightKinds,
} from "../../jomaa-home-hub/dist/lights/protocol.js";
class BadResponse extends SyntaxError {
  name = "BadResponse";
}
export function expect(valid) {
  if (!valid) throw new BadResponse();
}
export const isRecord = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);
function record(value) {
  expect(isRecord(value));
  return value;
}
function text(value) {
  expect(typeof value === "string");
  return value;
}
function flag(value) {
  expect(typeof value === "boolean");
  return value;
}
function number(value) {
  expect(Number.isFinite(value));
  return value;
}

export function roomMembers(target) {
  if (target.kind === roomKind) {
    expect(Array.isArray(target.members));
    return target.members;
  }
  expect(lightKinds.has(target.kind));
  return null;
}
function inventoryItem(item) {
  const { id, name, kind, features } = record(item);
  const capabilities = record(features);
  const children = roomMembers(item) ?? [];
  return {
    id: text(id),
    name: text(name),
    kind: text(kind),
    members: children.map(text),
    features: {
      brightness: flag(capabilities.brightness),
      color: flag(capabilities.color),
      colorTemperature: flag(capabilities.colorTemperature),
    },
  };
}
export function parseTargets(payload) {
  const { targets } = record(payload);
  expect(Array.isArray(targets));
  const inventory = targets.map(inventoryItem);
  const lookup = new Map(inventory.map((target) => [target.id, target]));
  expect(inventory.length === lookup.size);
  const visiting = new Set(),
    done = new Set();
  function visit(target) {
    expect(target && !visiting.has(target));
    if (done.has(target)) return;
    visiting.add(target);
    for (const child of target.members) visit(lookup.get(child));
    visiting.delete(target);
    done.add(target);
  }
  inventory.forEach(visit);
  return inventory;
}
function entries(map, decode) {
  return Object.fromEntries(
    Object.entries(record(map)).map(([id, value]) => [id, decode(value)]),
  );
}
export const parseFailed = (reasons) => entries(reasons, text);

export function parseObservation(payload) {
  const { devices, failed } = record(payload);
  return {
    failed: parseFailed(failed),
    devices: entries(devices, (value) => {
      const { on, brightness, colorTemperaturePct } = record(value);
      return {
        on: flag(on),
        brightness: number(brightness),
        colorTemperaturePct: number(colorTemperaturePct),
      };
    }),
  };
}
