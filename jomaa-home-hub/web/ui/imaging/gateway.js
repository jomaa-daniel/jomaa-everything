const inventory = "/api/picos";
const runId = (id) => inventory + "/runs/" + encodeURIComponent(id);
const target = (id) => inventory + "/" + encodeURIComponent(id);
export function createPicoGateway(client) {
  async function readRun(path, options) {
    const response = await client.request(path, options);
    return response.run;
  }
  const query = (path, signal) => client.request(path, { signal });
  return {
    inventory: (signal) => query(inventory, signal),
    catalog: (signal) => query(inventory + "/catalog", signal),
    inspect: (id, signal) => query(target(id) + "/state", signal),
    run: (id, signal) => readRun(runId(id), { signal }),
    flash: (id, body, signal) => readRun(target(id) + "/flash", { body, method: "POST", signal }),
  };
}
