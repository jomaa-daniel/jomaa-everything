const LOGIN_PATH = "/api/login";
const TARGETS_PATH = "/api/targets";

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

const targetPath = (id, action) =>
  `${TARGETS_PATH}/${encodeURIComponent(id)}/${action}`;

/** Adapts the hub's JSON routes to the Lights controller's device operations. */
export function createLightsGateway({
  client,
  requestTimeoutSeconds,
  refreshPicker,
}) {
  function deadline(signal) {
    const timeout = AbortSignal.timeout(requestTimeoutSeconds * 1000);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  return {
    prepare({ signal }) {
      return refreshPicker({ signal: deadline(signal) });
    },

    async signIn(credentials, { signal }) {
      const response = await client.request(LOGIN_PATH, {
        method: "POST",
        body: credentials,
        signal: deadline(signal),
      });
      expect(isRecord(response));
    },

    async targets({ signal }) {
      return parseTargets(
        await client.request(TARGETS_PATH, { signal: deadline(signal) }),
      );
    },

    async state(id, { signal }) {
      return parseObservation(
        await client.request(targetPath(id, "state"), {
          signal: deadline(signal),
        }),
      );
    },

    async command(id, changes) {
      const result = await client.request(targetPath(id, "command"), {
        method: "POST",
        body: changes,
        signal: deadline(),
      });
      expect(isRecord(result));
      return parseFailed(result.failed);
    },
  };
}
