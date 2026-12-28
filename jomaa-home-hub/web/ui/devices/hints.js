import { $ } from "../dom.js";
import { renderHints } from "../shell/hints.js";
import { panels } from "./workspace.js";

const next = ["Tab", "Next"],
  search = ["/", "Search"],
  cancel = ["Esc", "Cancel"];
function detailAction(target) {
  if (target.matches('input[type="checkbox"]')) return ["Space", "Toggle group"];
  if (target.matches("input,#save-device-name")) return ["Enter", "Save"];
  return ["Enter", target === $("edit-device-name") ? "Rename" : "Activate"];
}
function commands(target, { tab, selected, search: query, renaming }) {
  if (target.closest(".tabs")) {
    const options = [["←→", "Tabs"]];
    if (tab === panels.devices && selected) options.push(["↓", "Devices"]);
    return [...options, ["Tab", "Panel"], search];
  }
  if (target === $("device-search")) return [["↓", "Select"], ["Esc", query ? "Clear search" : "Devices"], next];
  if (target.closest("#inventory-filters")) return [["↑↓", "Filter"], next];
  if (target.closest("#device-editor")) {
    const editing = renaming?.key === selected && target.closest("#device-rename");
    return [detailAction(target), next, editing ? cancel : ["Esc", "Devices"]];
  }
  if (target.closest(".editing"))
    return [["Enter", target.matches("input") ? "Save" : "Activate"], cancel, ["Tab", "Actions"]];
  if (target.closest(".create-form")) return [["Enter", tab === panels.types ? "Add type" : "Add group"], next];
  if (tab === panels.devices) return [["↑↓", "Select"], ["Enter", "Details"], ["Tab", "Details"], search];
  return [["Enter", "Activate"], next, ["/", "Devices"]];
}
export function updateCommands(workspace, defaults) {
  const focused = document.activeElement;
  if (workspace.tab === panels.imaging || focused.closest("#pico-panel")) return defaults();
  renderHints(commands(focused, workspace));
}
