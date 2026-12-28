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

function inventoryItem(item) {
  const { id, name, kind, members, features } = record(item);
  const capabilities = record(features);
  const children = kind === "room" ? members : [];
  expect(Array.isArray(children));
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
  return targets.map(inventoryItem);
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
