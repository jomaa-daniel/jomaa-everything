import { $, setText } from "./dom.js";
import { components, addPartButton } from "/manage/circuit.js";
import { terminalFor } from "/debug/wiring-draft.js";

export function spliceMenu(scene) {
  const menu = $("wire-menu");
  const { attached, powerTarget, powerType, sourceKey } = scene.power;
  let anchor;
  function close() {
    if (menu.matches(":popover-open")) menu.hidePopover();
  }
  function open(port, point) {
    const { diagram, selection } = scene;
    const valid = () =>
      selection === scene.selection &&
      diagram === scene.diagram &&
      selection?.editable &&
      !scene.choice &&
      port.isConnected &&
      attached(port);
    if (!valid()) return;
    const terminal = terminalFor(port.dataset.signal);
    const read = () => (terminal ? terminal.assigned(selection.wiring) : powerTarget(port));
    const source = read();
    const connection = { rail: terminal?.signal ?? powerType(port), signal: terminal?.signal };
    function connect(part) {
      if (terminal) return;
      diagram.connect(part.querySelector("[data-port]").dataset.port, sourceKey(source));
      diagram.connect(port.dataset.port, sourceKey(part.querySelector("[data-source]")));
    }
    for (const { button, insertion, kind } of choices) {
      button.hidden = !insertion.accepts(connection.rail);
      button.onclick = () => {
        close();
        if (valid() && source === read()) scene.add(kind, { connection, point, connect });
      };
    }
    setText("wire-name", port.ariaLabel);
    anchor = scene.canvas.getBoundingClientRect();
    menu.showPopover();
    const offset = (value, limit) => Math.max(8, Math.min(value + 4, limit - 8)) + "px";
    menu.style.left = offset(point.x, innerWidth - menu.offsetWidth);
    menu.style.top = offset(point.y, innerHeight - menu.offsetHeight);
    menu.querySelector("button:not([hidden])").focus({ preventScroll: true });
  }
  const choices = [];
  for (const [kind, { insertion }] of Object.entries(components)) {
    if (!insertion) continue;
    const button = addPartButton(kind, insertion.label);
    button.dataset.mode = kind;
    menu.append(button);
    choices.push({ kind, button, insertion });
  }
  window.addEventListener("resize", close);
  document.addEventListener(
    "scroll",
    ({ target }) => {
      if (!menu.matches(":popover-open") || menu.contains(target)) return;
      const { x, y } = scene.canvas.getBoundingClientRect();
      if (anchor.x !== x || anchor.y !== y) close();
    },
    true,
  );
  return { open, close };
}
