const picoPath = "/api/picos";
const targetPath = (id) => `${picoPath}/${encodeURIComponent(id)}`;
export function createPicoGateway(client) {
  return {
    inventory: (signal) => client.request(picoPath, { signal }),
    catalog: (signal) => client.request(`${picoPath}/catalog`, { signal }),
    inspect: (id, signal) => client.request(`${targetPath(id)}/state`, { signal }),
    flash: async (id, body, signal) =>
      (await client.request(`${targetPath(id)}/flash`, { method: "POST", body, signal })).run,
    run: async (id, signal) => (await client.request(`${picoPath}/runs/${encodeURIComponent(id)}`, { signal })).run,
  };
}
