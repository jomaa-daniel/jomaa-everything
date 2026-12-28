import { $, setText } from "./dom.js";
import { components } from "/manage/circuit.js";
import { terminalFor } from "/debug/wiring-draft.js";
import { Signal } from "/debug/pico-pins.js";
export function spliceMenu(scene) {
  const {
    canvas,
    power: { attached, powerType, powerTarget, sourceKey },
  } = scene;
  const menu = $("wire-menu");
  let menuAnchor;
  function closeWireMenu() {
    if (menu.matches(":popover-open")) menu.hidePopover();
  }
  function openWireMenu(port, point) {
    if (!attached(port) || scene.selection.saving || scene.choice || !scene.selection.editable) return;
    const signal = port.dataset.signal;
    const rail = signal ?? powerType(port);
    const owner = scene.diagram;
    const source = signal ? scene.selection.draft.assigned(terminalFor(signal)) : powerTarget(port);
    setText("wire-name", port.getAttribute("aria-label"));
    for (const button of menu.querySelectorAll("button")) {
      const kind = button.dataset.mode;
      button.hidden =
        (!components[kind].inline && rail !== "external") ||
        (kind === "parallel" && [Signal.Tach, "analog"].includes(rail));
      button.onclick = () => {
        closeWireMenu();
        if (
          scene.selection.saving ||
          scene.diagram !== owner ||
          !scene.selection.editable ||
          !port.isConnected ||
          !attached(port) ||
          source !== (signal ? scene.selection.draft.assigned(terminalFor(signal)) : powerTarget(port))
        )
          return;
        const item = { kind, id: "part-" + crypto.randomUUID(), rail, signal };
        if (!scene.diagram.add(item)) return;
        const part = scene.insert(item);
        if (!signal) {
          const input = part.querySelector("[data-port]");
          const through = part.querySelector("[data-source]");
          scene.diagram.power[input.dataset.port] = sourceKey(source);
          scene.diagram.power[port.dataset.port] = sourceKey(through);
        }
        scene.index();
        scene.viewport.positionParts();
        scene.viewport.placeSplice(part, point);
        scene.save();
        scene.cancelWire();
        part.scrollIntoView({ block: "nearest", inline: "nearest" });
      };
    }
    menuAnchor = canvas.getBoundingClientRect();
    menu.showPopover();
    menu.style.left = Math.max(8, Math.min(point.x + 4, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(point.y + 4, innerHeight - menu.offsetHeight - 8)) + "px";
    menu.querySelector("button:not([hidden])").focus({ preventScroll: true });
  }
  window.addEventListener("resize", closeWireMenu);
  const onScroll = ({ target }) => {
    if (menu.contains(target) || !menu.matches(":popover-open")) return;
    const { x, y } = canvas.getBoundingClientRect();
    if (menuAnchor.x !== x || menuAnchor.y !== y) closeWireMenu();
  };
  document.addEventListener("scroll", onScroll, true);

  return { open: openWireMenu, close: closeWireMenu };
}
