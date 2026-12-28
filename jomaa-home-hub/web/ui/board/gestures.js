import { $ } from "./dom.js";
import { sensorAddresses, wiringGroups, wiringParts } from "/debug/pico-pins.js";
import { bindPointerDrag } from "/debug/pointer-drag.js";

export function bindGestures(scene) {
  function activate(button) {
    if (!button || button.disabled || !scene.selection?.editable) return;
    if (button === scene.choice) scene.choice = null;
    else if (scene.power.attached(button)) {
      scene.choice = null;
      scene.power.detach(button);
    } else if (!scene.choice) scene.choice = button;
    else {
      const apply = scene.power.pair(scene.choice, button);
      if (!apply) return;
      apply();
      scene.choice = null;
    }
    scene.changed();
  }

  const edit = (fn) => () => {
    const selection = scene.selection;
    if (!selection?.editable) return;
    fn(selection.draft, selection);
    scene.changed();
  };
  $("cancel-wire").onclick = () => scene.cancelWire();
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && scene.choice) scene.cancelWire();
  });
  for (const group of wiringGroups) {
    $("add-" + group).onclick = edit((draft, { board }) => draft.add(group, board));
    $("remove-" + group).onclick = edit((draft, selection) => {
      const defaults = selection.catalog.defaults;
      draft.remove(group, selection.standalone ? defaults : (selection.desired ?? defaults));
      if (wiringParts[group] === wiringParts.button) {
        scene.diagram.resetButton();
        scene.diagram.disconnect("button-ground");
      }
      scene.choice = null;
    });
  }
  $("button-target").onchange = edit((draft, { board }) => {
    if (draft.retarget(board, $("button-target").value)) scene.diagram.resetButton();
  });
  $("encoder-target").onchange = edit((draft, { board }) => {
    if (draft.setSwitchTarget(board, $("encoder-target").value)) scene.diagram.resetSwitch();
  });
  $("sensor-address").replaceChildren(
    ...sensorAddresses.map((address) => new Option("0x" + address.toString(16), String(address))),
  );
  $("sensor-address").onchange = edit((draft) => draft.setAddress(Number($("sensor-address").value)));
  $("strip-pixels").oninput = edit((draft) => draft.setPixels($("strip-pixels").valueAsNumber));
  $("strip-color").oninput = edit((draft) => draft.setColor($("strip-color").value));
  const connector = (node) =>
    node?.closest("button[data-signal],button[data-gpio],button[data-source],button[data-port]");
  scene.canvas.addEventListener("click", (event) => activate(connector(event.target)));
  bindPointerDrag(scene.canvas, {
    connector,
    canStart: (start) => !start.disabled && !scene.power.attached(start) && !scene.choice,
    begin(start) {
      scene.drag = { start };
      scene.choice = start;
      scene.render();
    },
    move(event) {
      if (!scene.drag) return;
      const box = $("wire-traces").getBoundingClientRect();
      scene.drag.point = { x: event.clientX - box.left, y: event.clientY - box.top };
      scene.draw();
    },
    finish(target) {
      if (!scene.drag) return;
      scene.drag = null;
      if (scene.power.pair(scene.choice, target)) activate(target);
      else scene.cancelWire();
      scene.draw();
    },
    cancel() {
      scene.drag = null;
      scene.cancelWire();
    },
  });
}
