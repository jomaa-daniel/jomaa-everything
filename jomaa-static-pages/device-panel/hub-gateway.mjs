import {
  expect,
  isRecord,
  parseTargets,
  parseObservation,
  parseFailed,
} from "./decoders.mjs";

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
  return {
    prepare: ({ signal }) => refreshPicker(options(signal)),
    signIn: async (credentials, { signal }) =>
      expect(isRecord(await client.login(credentials, options(signal).signal))),
    targets: async ({ signal }) => parseTargets(await get(targets, signal)),
    state: async (id, { signal }) =>
      parseObservation(await get(target(id) + "/state", signal)),
    command: async (id, changes) => {
      const answer = await client.post(
        target(id) + "/command",
        changes,
        options().signal,
      );
      expect(isRecord(answer));
      return parseFailed(answer.failed);
    },
  };
}
