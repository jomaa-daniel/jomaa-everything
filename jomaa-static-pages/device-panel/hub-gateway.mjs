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
  function deadline(parent) {
    const timeout = AbortSignal.timeout(requestTimeoutSeconds * 1000);
    return parent ? AbortSignal.any([parent, timeout]) : timeout;
  }
  return {
    prepare: ({ signal }) => refreshPicker({ signal: deadline(signal) }),
    async signIn(credentials, { signal }) {
      const response = await client.login(credentials, deadline(signal));
      expect(isRecord(response));
    },
    async targets({ signal }) {
      return parseTargets(await client.get(targets, deadline(signal)));
    },
    async state(id, { signal }) {
      return parseObservation(
        await client.get(target(id) + "/state", deadline(signal)),
      );
    },
    async command(id, changes) {
      const response = await client.post(
        target(id) + "/command",
        changes,
        deadline(),
      );
      expect(isRecord(response));
      return parseFailed(response.failed);
    },
  };
}
