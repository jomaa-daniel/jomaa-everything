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
const target = (id) => inventory + "/" + encodeURIComponent(id);
export function createPicoGateway({ get, post }) {
  return {
    inventory: (signal) => get(inventory, signal).then(inventoryResponse),
    catalog: (signal) => get(inventory + "/catalog", signal),
    inspect: (id, signal) => get(target(id) + "/state", signal),
    run: (id, signal) =>
      get(runId(id), signal).then(({ run }) => {
        const result = imageRun(run);
        if (result.id !== id) throw new Error("Imaging run does not match the request");
        return result;
      }),
    flash: (id, body, signal) =>
      post(target(id) + "/flash", body, signal).then(({ run }) => {
        const result = imageRun(run);
        if (result.targetId !== id) throw new Error("Imaging target does not match the request");
        return result;
      }),
  };
}
