import { $, element, group } from "../dom.js";
export const nativeArrows =
  'textarea, select, input:not([type="checkbox"]):not([type="radio"]), [contenteditable="true"], [data-native-arrows]';
export const next = ["Tab", "Next"],
  activate = ["Enter", "Activate"],
  toggle = ["Space", "Toggle"];
const navigate = ["↑↓←→", "Navigate"];
function commandsFor(control) {
  if (control.matches("[data-native-arrows]")) return [["↑↓", "Scroll"], ["PageUp/Down", "Pages"], next];
  if (control.matches(nativeArrows)) {
    const keys = control.matches('select,input[type="range"],input[type="number"]')
      ? ["Arrows", "Adjust"]
      : ["←→", "Edit"];
    return [keys, ["Alt+↑↓", "Fields"], next];
  }
  if (control.closest("tbody")) {
    const action = control.matches('input[type="checkbox"]') ? toggle : activate;
    return [["↑↓", "Rows"], ["←→", "Actions"], action];
  }
  if (control.closest("[data-tui-nav], .management-list, .swatches, #color-grid"))
    return [navigate, activate, ["Tab", "Next panel"]];
  if (control.matches("input[type=checkbox],input[type=radio]")) return [["↑↓", "Options"], toggle, next];
  return [navigate, activate, next];
}
export function updateUIHints() {
  const control = document.activeElement;
  renderHints(commandsFor(control), control.closest("dialog"));
}
export function renderHints(commands, dialog = false) {
  const list = $("command-hints");
  if (!list) return;
  const entries = dialog ? [...commands, ["Esc", "Close"]] : commands;
  list.replaceChildren(
    ...entries.map(([key, hint]) => group("span", "key-command", element("kbd", key), element("span", hint))),
  );
}
