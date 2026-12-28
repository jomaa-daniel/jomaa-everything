import {
  expect,
  isRecord,
  parseTargets,
  parseObservation,
  parseFailed,
} from "./decoders.mjs";
const login = "/api/login";
const targets = "/api/targets";
const target = (id) => targets + "/" + encodeURIComponent(id);

export function createLightsGateway({
  client,
  requestTimeoutSeconds,
  refreshPicker,
}) {
  const options = (signal) => {
    const deadline = AbortSignal.timeout(requestTimeoutSeconds * 1000);
    return { signal: signal ? AbortSignal.any([signal, deadline]) : deadline };
  };
  const get = (url, signal) => client.request(url, options(signal));
  const send = async (path, body, signal) => {
    const value = await client.request(path, {
      method: "POST",
      body,
      ...options(signal),
    });
    expect(isRecord(value));
    return value;
  };
  return {
    prepare: ({ signal }) => refreshPicker(options(signal)),
    signIn: async (credentials, { signal }) => {
      await send(login, credentials, signal);
    },
    targets: async ({ signal }) => parseTargets(await get(targets, signal)),
    state: async (id, { signal }) =>
      parseObservation(await get(target(id) + "/state", signal)),
    command: async (id, changes) =>
      parseFailed((await send(target(id) + "/command", changes)).failed),
  };
}
