import {
  roomKind,
  isLightKind,
} from "../../jomaa-home-hub/dist/lights/protocol.js";

export function expect(condition) {
  if (!condition)
    throw Object.assign(new SyntaxError(), { name: "BadResponse" });
}
export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function record(value) {
  expect(isRecord(value));
  return value;
}
function list(value) {
  expect(Array.isArray(value));
  return value;
}
function text(value) {
  expect(typeof value === "string");
  return value;
}

export function roomMembers({ kind, members }) {
  if (kind === roomKind) return list(members);
  expect(isLightKind(kind));
  return null;
}

function target(raw) {
  const item = record(raw);
  const { brightness, color, colorTemperature } = record(item.features);
  for (const flag of [brightness, color, colorTemperature])
    expect(typeof flag === "boolean");
  const members = roomMembers(item);
  return {
    id: text(item.id),
    name: text(item.name),
    kind: item.kind,
    members: members ? members.map(text) : [],
    features: { brightness, color, colorTemperature },
  };
}

export function parseTargets(response) {
  const inventory = list(record(response).targets).map(target);
  const lookup = new Map(inventory.map((item) => [item.id, item]));
  expect(lookup.size === inventory.length);
  const verified = new Set(),
    stack = new Set();
  function validate(item) {
    if (verified.has(item)) return;
    expect(item && !stack.has(item));
    stack.add(item);
    for (const member of item.members) validate(lookup.get(member));
    stack.delete(item);
    verified.add(item);
  }
  inventory.forEach(validate);
  return inventory;
}

function keyed(raw, decode) {
  const pairs = Object.entries(record(raw));
  return Object.fromEntries(pairs.map(([id, item]) => [id, decode(item)]));
}
export function parseFailed(raw) {
  return keyed(raw, text);
}
function reading(raw) {
  const { on, brightness, colorTemperaturePct } = record(raw);
  expect(typeof on === "boolean");
  expect(Number.isFinite(brightness) && Number.isFinite(colorTemperaturePct));
  return { on, brightness, colorTemperaturePct };
}
export function parseObservation(raw) {
  const response = record(raw);
  return {
    failed: parseFailed(response.failed),
    devices: keyed(response.devices, reading),
  };
}
