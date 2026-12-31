import { $ } from "./dom.js";
import { sensorAddresses, wiringGroups, wiringParts } from "/debug/pico-pins.js";
import { terminalFor } from "/debug/wiring-draft.js";
import { bindPointerDrag } from "/debug/pointer-drag.js";

function bindInputs(scene) {
  const edit =
    (change) =>
    ({ currentTarget: field }) => {
      const board = scene.selection;
      if (!board?.editable) return;
      change(board.draft, board, field);
      scene.changed();
    };
  for (const group of wiringGroups) {
    $("add-" + group).onclick = edit((draft, owner) => draft.add(group, owner.board));
    $("remove-" + group).onclick = edit((draft, owner) => {
      draft.remove(group, owner.standalone ? owner.catalog.defaults : owner.baseline);
      if (wiringParts[group] === wiringParts.button) {
        scene.diagram.resetButton();
        scene.diagram.disconnect($("button-fields").querySelector("[data-port]").dataset.port);
      }
      scene.release();
    });
  }
  $("sensor-address").replaceChildren(
    ...sensorAddresses.map((value) => new Option("0x" + value.toString(16), String(value))),
  );
  $("sensor-address").onchange = edit((draft, _, field) => draft.setAddress(Number(field.value)));
  $("strip-pixels").oninput = edit((draft, _, field) => draft.setPixels(field.valueAsNumber));
  $("strip-color").oninput = edit((draft, _, field) => draft.setColor(field.value));
  $("button-target").onchange = edit((draft, { board }, field) => {
    if (draft.retarget(board, field.value)) scene.diagram.resetButton();
  });
  $("encoder-target").onchange = edit((draft, { board }, field) => {
    if (draft.setSwitchTarget(board, field.value)) scene.diagram.resetSwitch();
  });
}

export function bindGestures(scene) {
  bindInputs(scene);
  const cancel = () => scene.cancelWire();
  $("cancel-wire").onclick = cancel;
  document.addEventListener("keydown", (event) => {
    if (scene.choice && event.key === "Escape") cancel();
  });
  const connector = (node) =>
    node?.closest("button[data-signal],button[data-port],button[data-source],button[data-gpio]");
  const enabled = (button) => button && !button.disabled && scene.selection?.editable;
  function join(destination) {
    const commit = enabled(destination) && scene.power.pair(scene.choice, destination);
    if (!commit) return cancel();
    commit();
    scene.release();
    scene.changed();
  }
  scene.canvas.addEventListener("click", ({ target }) => {
    const pad = target.closest("[data-through]") ?? connector(target);
    if (!enabled(pad)) return;
    if (scene.choice) return pad === scene.choice ? cancel() : join(pad);
    const via = terminalFor(pad.dataset.through);
    if (via) via.disconnect(scene.selection.wiring);
    else if (scene.power.attached(pad)) scene.power.detach(pad);
    else scene.choice = pad;
    scene.changed();
  });
  bindPointerDrag(scene.canvas, {
    connector,
    canStart: (pad) => enabled(pad) && !scene.choice && !scene.power.attached(pad),
    begin(start) {
      scene.choice = start;
      scene.drag = { start };
      scene.render();
    },
    move({ clientX, clientY }) {
      if (!scene.drag) return;
      const { left, top } = $("wire-traces").getBoundingClientRect();
      scene.drag.point = { x: clientX - left, y: clientY - top };
      scene.draw();
    },
    finish(pad) {
      if (scene.drag) join(pad);
    },
    cancel,
  });
}
