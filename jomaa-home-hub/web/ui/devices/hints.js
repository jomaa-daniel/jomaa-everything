import { $ } from "../dom.js";
import { renderHints, next, activate } from "../shell/hints.js";
import { panels } from "./workspace.js";

const cancel = ["Esc", "Cancel"],
  search = ["/", "Search"],
  save = ["Enter", "Save"];
function editor(target) {
  if (target.matches("input[type=checkbox]")) return ["Space", "Toggle group"];
  if (target.matches("input,#save-device-name")) return save;
  return target === $("edit-device-name") ? ["Enter", "Rename"] : activate;
}
export function updateCommands(workspace, defaults) {
  const target = document.activeElement;
  const { tab, selected, renaming } = workspace;
  if (tab === panels.imaging || target.closest("#pico-panel")) return defaults();
  if (target.closest(".tabs")) {
    const hints = [["←→", "Tabs"]];
    if (tab === panels.devices && selected) hints.push(["↓", "Devices"]);
    return renderHints([...hints, ["Tab", "Panel"], search]);
  }
  if (target === $("device-search"))
    return renderHints([["↓", "Select"], ["Esc", workspace.search ? "Clear search" : "Devices"], next]);
  if (target.closest("#inventory-filters")) return renderHints([["↑↓", "Filter"], next]);
  if (target.closest("#device-editor")) {
    const editing = renaming?.key === selected && target.closest("#device-rename");
    return renderHints([editor(target), next, editing ? cancel : ["Esc", "Devices"]]);
  }
  if (target.closest(".editing"))
    return renderHints([target.matches("input") ? save : activate, cancel, ["Tab", "Actions"]]);
  if (target.closest(".create-form"))
    return renderHints([["Enter", tab === panels.types ? "Add type" : "Add group"], next]);
  if (tab === panels.devices) return renderHints([["↑↓", "Select"], ["Enter", "Details"], ["Tab", "Details"], search]);
  renderHints([activate, next, ["/", "Devices"]]);
}
