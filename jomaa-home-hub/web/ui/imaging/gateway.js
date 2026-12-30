import { imageRun, imageSummary } from "../../../dist/images/events.js";
import { BootMode } from "./selection.js";
function inventoryResponse(snapshot) {
  const targets = snapshot.targets.map((board) => {
    if (!Object.values(BootMode).includes(board.mode)) throw new Error("Invalid USB mode");
    return { ...board, history: board.history.map(imageSummary) };
  });
  return { ...snapshot, targets };
}
const inventory = "/api/picos";
const runId = (id) => inventory + "/runs/" + encodeURIComponent(id);
export const picoTarget = (id) => inventory + "/" + encodeURIComponent(id);
export function createPicoGateway({ get, post }) {
  return {
    inventory: (signal) => get(inventory, signal).then(inventoryResponse),
    catalog: (signal) => get(inventory + "/catalog", signal),
    inspect: (id, signal) => get(picoTarget(id) + "/state", signal),
    async run(id, signal) {
      const { run } = await get(runId(id), signal);
      const result = imageRun(run);
      if (result.id !== id) throw new Error("Imaging run does not match the request");
      return result;
    },
    async flash(id, body, signal) {
      const { run } = await post(picoTarget(id) + "/flash", body, signal);
      const result = imageRun(run);
      if (result.targetId !== id) throw new Error("Imaging target does not match the request");
      return result;
    },
  };
}
