const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

class BadResponse extends Error {
  name = "BadResponse";
}

function expect(condition) {
  if (!condition) throw new BadResponse();
}

function parseFeatures(value) {
  expect(
    isRecord(value) &&
      typeof value.brightness === "boolean" &&
      typeof value.colorTemperature === "boolean" &&
      typeof value.color === "boolean",
  );
  return {
    brightness: value.brightness,
    colorTemperature: value.colorTemperature,
    color: value.color,
  };
}

function parseTarget(value) {
  expect(
    isRecord(value) &&
      typeof value.id === "string" &&
      typeof value.name === "string" &&
      typeof value.kind === "string",
  );
  const members = value.kind === "room" ? value.members : [];
  expect(
    Array.isArray(members) && members.every((id) => typeof id === "string"),
  );
  return {
    id: value.id,
    name: value.name,
    kind: value.kind,
    members: [...members],
    features: parseFeatures(value.features),
  };
}

function parseTargets(value) {
  expect(isRecord(value) && Array.isArray(value.targets));
  return value.targets.map(parseTarget);
}

function parseLightState(value) {
  expect(
    isRecord(value) &&
      typeof value.on === "boolean" &&
      typeof value.brightness === "number" &&
      typeof value.colorTemperaturePct === "number",
  );
  return {
    on: value.on,
    brightness: value.brightness,
    colorTemperaturePct: value.colorTemperaturePct,
  };
}

function parseFailed(value) {
  expect(isRecord(value));
  return Object.fromEntries(
    Object.entries(value).map(([id, reason]) => {
      expect(typeof reason === "string");
      return [id, reason];
    }),
  );
}

function parseObservation(value) {
  expect(isRecord(value) && isRecord(value.devices));
  return {
    devices: Object.fromEntries(
      Object.entries(value.devices).map(([id, state]) => [
        id,
        parseLightState(state),
      ]),
    ),
    failed: parseFailed(value.failed),
  };
}

export { expect, isRecord, parseTargets, parseObservation, parseFailed };
