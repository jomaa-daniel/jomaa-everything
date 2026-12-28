import { layout, header } from "/debug/prototype-config.js";
import { addPartButton, components, picoParts } from "/manage/circuit.js";
import { PrototypeBoard, pointKey, onBoard, net } from "/debug/prototype-model.js";
import { prototypeFiles } from "./ui/board/prototype-files.js";
import { prototypeGeometry } from "./ui/board/prototype-geometry.js";
import { bindPrototypeGestures } from "./ui/board/prototype-gestures.js";
import { boardRenderer } from "./ui/board/prototype-renderer.js";
import { wireInspector } from "./ui/board/prototype-wires.js";
import { $, say, button } from "./ui/board/prototype-dom.js";

export function openPrototype(storage) {
  const controller = new AbortController();
  const { signal } = controller;
  const on = (target, event, listener) => target.addEventListener(event, listener, { signal });
  const model = new PrototypeBoard(layout, header, { ...components, ...picoParts });
  const geometry = prototypeGeometry(model);
  const files = prototypeFiles(storage, model, geometry);
  files.load();
  const initial = () => ({
    selected: model.first,
    selectedSignal: net.pwm,
    hoveredWire: null,
    editingWire: null,
    moving: false,
    start: null,
    dragPoint: null,
  });
  const state = initial();
  const editor = { model, geometry, state, change, choose, cancel, position, unmount };
  const inspector = wireInspector(editor, on);
  const view = boardRenderer(editor, inspector);
  const stop = bindPrototypeGestures(editor, view, inspector, on, signal);

  function change(edit, message = "") {
    if (signal.aborted) return false;
    try {
      edit();
    } catch (error) {
      say(error.message, true);
      return false;
    }
    say(message);
    files.save();
    view.renderParts();
    return true;
  }
  function cancel() {
    state.start = state.dragPoint = state.hoveredWire = null;
    state.moving = false;
    say();
    view.render();
  }
  function position(part, point) {
    change(() => {
      model.position(part, point.x, point.y);
      state.selected = part.id;
      state.moving = false;
    });
  }
  function unmount(part) {
    change(() => {
      model.unmount(part);
      state.start = null;
      state.moving = false;
    });
  }
  function choose(point, location) {
    if (state.moving) {
      if (!location) return say("Choose a hole to place the part.", true);
      return position(model.part(state.selected), location);
    }
    if (!state.start) {
      state.selectedSignal = model.signalAt(point) ?? state.selectedSignal;
      state.start = point;
      say();
      view.render();
      return;
    }
    if (pointKey(state.start) === pointKey(point)) return cancel();
    const changed = change(() => {
      state.selectedSignal = model.connect(state.start, point, state.selectedSignal);
      state.start = null;
    });
    if (!changed) view.render();
  }
  function replace(load, message) {
    change(() => {
      load();
      Object.assign(state, initial());
      $("signal-picker").open = false;
      $("isolate").checked = false;
    }, message);
  }
  function choosePosition() {
    state.start = null;
    state.moving = true;
    say();
    view.render();
    $("pads").querySelector("[data-x][data-y]").focus();
  }
  on($("move"), "click", choosePosition);
  on($("mount"), "click", () => {
    const part = model.part(state.selected);
    if (!onBoard(part)) return choosePosition();
    unmount(part);
  });
  on($("rotate"), "click", () =>
    change(() => {
      model.rotate(model.part(state.selected));
      state.start = null;
    }),
  );
  on($("remove"), "click", () =>
    change(() => {
      model.remove(state.selected);
      state.start = null;
      state.selected = model.first;
      state.moving = false;
    }),
  );
  on($("reset"), "click", () => {
    if (confirm("Clear all parts and jumpers from this layout?")) replace(() => model.clear(), "Layout cleared.");
  });
  on($("starter"), "click", () => {
    if (confirm("Replace this drawing with the starter layout?"))
      replace(() => model.reset(), "Starter layout loaded.");
  });
  $("signals").replaceChildren(
    ...Object.entries(model.nets).map(([id, { label, color }]) => {
      const control = button(label);
      control.dataset.signal = id;
      control.style.setProperty("--signal", color);
      on(control, "click", () => {
        state.selectedSignal = id;
        $("signal-picker").open = false;
        $("signal").focus();
        cancel();
      });
      return control;
    }),
  );
  $("library").replaceChildren(
    ...Object.entries(model.library).map(([type, { label, mountable }]) => {
      return addPartButton(type, mountable ? label : label + " · Off board", () =>
        change(() => {
          state.selected = model.add(type, $("external").checked);
          state.start = null;
          state.moving = false;
        }),
      );
    }),
  );
  files.bind(on, signal, replace);
  $("isolate").checked = false;
  $("signal-picker").open = false;
  view.renderParts();
  return () => {
    controller.abort();
    stop();
    for (const id of ["pads", "parts", "traces", "graphics", "wires", "handles", "library", "signals"])
      $(id).replaceChildren();
    say();
  };
}
