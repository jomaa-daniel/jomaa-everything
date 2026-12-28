import { $, element } from "../dom.js";
export const nativeArrows =
  'textarea, select, input:not([type="checkbox"]):not([type="radio"]), [contenteditable="true"], [data-native-arrows]';

const fields = ["Alt+↑↓", "Fields"];
const activate = ["Enter", "Activate"];
const toggle = ["Space", "Toggle"];
const navigate = ["↑↓←→", "Navigate"];
const next = ["Tab", "Next"];
function commandHints(node) {
  if (node.matches("[data-native-arrows]")) return [["↑↓", "Scroll"], ["PageUp/Down", "Pages"], next];
  if (node.matches(nativeArrows)) {
    const adjust = node.matches('select,input[type="range"],input[type="number"]');
    return [adjust ? ["Arrows", "Adjust"] : ["←→", "Edit"], fields, next];
  }
  if (node.closest("tbody")) return [["↑↓", "Rows"], ["←→", "Actions"], node.type === "checkbox" ? toggle : activate];
  if (node.closest("[data-tui-nav], .management-list, .swatches, #color-grid"))
    return [navigate, activate, ["Tab", "Next panel"]];
  if (node.matches("input[type=checkbox],input[type=radio]")) return [["↑↓", "Options"], toggle, next];
  return [navigate, activate, next];
}
export function updateUIHints() {
  const focus = document.activeElement;
  const commands = commandHints(focus);
  if (focus.closest("dialog")) commands.push(["Esc", "Close"]);
  renderHints(commands);
}

export function renderHints(commands) {
  const list = $("command-hints");
  if (!list) return;
  list.replaceChildren(
    ...commands.map(([key, hint]) => {
      const entry = element("span", undefined, "key-command");
      entry.append(element("kbd", key), element("span", hint));
      return entry;
    }),
  );
}
