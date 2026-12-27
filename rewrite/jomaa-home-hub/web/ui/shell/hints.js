export const nativeArrows =
  'textarea, select, input:not([type="checkbox"]):not([type="radio"]), [contenteditable="true"], [data-native-arrows]';
export function updateUIHints() {
  const target = document.activeElement;
  let hints;
  if (target.matches("[data-native-arrows]"))
    hints = [
      ["↑↓", "Scroll"],
      ["PageUp/Down", "Pages"],
      ["Tab", "Next"],
    ];
  else if (target.matches("select, input[type='range'], input[type='number']"))
    hints = [
      ["Arrows", "Adjust"],
      ["Alt+↑↓", "Fields"],
      ["Tab", "Next"],
    ];
  else if (target.matches(nativeArrows))
    hints = [
      ["←→", "Edit"],
      ["Alt+↑↓", "Fields"],
      ["Tab", "Next"],
    ];
  else if (target.closest("tbody"))
    hints = [
      ["↑↓", "Rows"],
      ["←→", "Actions"],
      [target.type === "checkbox" ? "Space" : "Enter", target.type === "checkbox" ? "Toggle" : "Activate"],
    ];
  else if (target.closest("[data-tui-nav], .management-list, .swatches, #color-grid"))
    hints = [
      ["↑↓←→", "Navigate"],
      ["Enter", "Activate"],
      ["Tab", "Next panel"],
    ];
  else if (target.type === "checkbox" || target.type === "radio")
    hints = [
      ["↑↓", "Options"],
      ["Space", "Toggle"],
      ["Tab", "Next"],
    ];
  else
    hints = [
      ["↑↓←→", "Navigate"],
      ["Enter", "Activate"],
      ["Tab", "Next"],
    ];
  if (target.closest("dialog")) hints.push(["Esc", "Close"]);
  const box = document.getElementById("command-hints");
  if (!box) return;
  box.replaceChildren();
  for (const [key, label] of hints) {
    const span = document.createElement("span");
    span.className = "key-command";
    const kbd = document.createElement("kbd");
    kbd.textContent = key;
    const text = document.createElement("span");
    text.textContent = label;
    span.append(kbd, text);
    box.append(span);
  }
}
