import { $, element } from "../dom.js";
import { panels } from "./workspace.js";
export function updateCommands(workspace, updateUIHints) {
  const activeTab = workspace.tab;
  const selectedKey = workspace.selected;
  const searchQuery = workspace.search;
  const renamingKey = workspace.renaming?.key;

  if (document.activeElement.closest("#pico-panel")) {
    updateUIHints();
    return;
  }
  if (activeTab === panels.imaging) {
    updateUIHints();
    return;
  }
  const target = document.activeElement;
  let commands;
  if (target.closest(".tabs")) {
    commands = [
      ["←→", "Tabs"],
      ["Tab", "Panel"],
      ["/", "Search"],
    ];
    if (activeTab === panels.devices && selectedKey) commands.splice(1, 0, ["↓", "Devices"]);
  } else if (target === $("device-search")) {
    commands = [
      ["↓", "Select"],
      ["Esc", searchQuery ? "Clear search" : "Devices"],
      ["Tab", "Next"],
    ];
  } else if (target.closest("#inventory-filters")) {
    commands = [
      ["↑↓", "Filter"],
      ["Tab", "Next"],
    ];
  } else if (target.closest("#device-editor")) {
    commands =
      target.type === "checkbox"
        ? [["Space", "Toggle group"]]
        : target.matches("input") || target === $("save-device-name")
          ? [["Enter", "Save"]]
          : target === $("edit-device-name")
            ? [["Enter", "Rename"]]
            : [["Enter", "Activate"]];
    commands.push(
      ["Tab", "Next"],
      ["Esc", renamingKey === selectedKey && target.closest("#device-rename") ? "Cancel" : "Devices"],
    );
  } else if (target.closest(".editing")) {
    commands = [
      ["Enter", target.tagName === "INPUT" ? "Save" : "Activate"],
      ["Esc", "Cancel"],
      ["Tab", "Actions"],
    ];
  } else if (target.closest(".create-form")) {
    commands = [
      ["Enter", activeTab === panels.types ? "Add type" : "Add group"],
      ["Tab", "Next"],
    ];
  } else if (activeTab === panels.devices) {
    commands = [
      ["↑↓", "Select"],
      ["Enter", "Details"],
      ["Tab", "Details"],
      ["/", "Search"],
    ];
  } else {
    commands = [
      ["Enter", "Activate"],
      ["Tab", "Next"],
      ["/", "Devices"],
    ];
  }
  const hints = $("command-hints");
  hints.replaceChildren();
  for (const [key, label] of commands) {
    const command = element("span", undefined, "key-command");
    command.append(element("kbd", key), element("span", label));
    hints.append(command);
  }
}
