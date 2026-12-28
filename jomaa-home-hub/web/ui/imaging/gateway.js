const inventory = "/api/picos";
const runId = (id) => inventory + "/runs/" + encodeURIComponent(id);
const target = (id) => inventory + "/" + encodeURIComponent(id);
export function createPicoGateway({ get, post }) {
  const run = ({ run }) => run;
  return {
    inventory: (signal) => get(inventory, signal),
    catalog: (signal) => get(inventory + "/catalog", signal),
    inspect: (id, signal) => get(target(id) + "/state", signal),
    run: (id, signal) => get(runId(id), signal).then(run),
    flash: (id, body, signal) => post(target(id) + "/flash", body, signal).then(run),
  };
}
