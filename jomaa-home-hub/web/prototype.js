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
  const state = {};
  function reset() {
    state.selected = model.first;
    state.selectedSignal = net.pwm;
    state.editingWire = null;
    $("isolate").checked = $("signal-picker").open = false;
  }
  reset();
  const editor = {
    state,
    model,
    geometry,
    change,
    choose,
    cancel,
    position: (part, locate) =>
      change(() => {
        model.position(part, locate);
        state.selected = part.id;
      }),
    unmount: (part) => change(() => model.unmount(part)),
  };
  const inspector = wireInspector(editor, on);
  const view = boardRenderer(editor, inspector);
  const stop = bindPrototypeGestures(editor, view, inspector, on, signal);
  function clearGesture() {
    state.start = state.dragPoint = state.hoveredWire = null;
    state.moving = false;
  }
  function change(edit, message = "") {
    if (signal.aborted) return false;
    try {
      edit();
    } catch (error) {
      say(error.message, true);
      return false;
    }
    clearGesture();
    say(message);
    files.save();
    view.render();
    return true;
  }
  function cancel() {
    clearGesture();
    say();
    view.render();
  }
  function choose(point, location) {
    if (state.moving) {
      if (!location) return say("Choose a hole to place the part.", true);
      return editor.position(state.moving, () => location);
    }
    if (!state.start) {
      state.start = point;
      state.selectedSignal = model.signalAt(point) ?? state.selectedSignal;
      say();
      return view.render();
    }
    if (pointKey(state.start) === pointKey(point)) return cancel();
    change(() => {
      state.selectedSignal = model.connect(state.start, point, state.selectedSignal);
    });
  }
  function replace(load, message) {
    change(() => {
      load();
      reset();
    }, message);
  }
  function place() {
    clearGesture();
    state.moving = model.part(state.selected);
    say();
    view.render();
    $("pads").querySelector("[data-x][data-y]").focus();
  }
  on($("move"), "click", place);
  on($("mount"), "click", () => {
    const part = model.part(state.selected);
    if (onBoard(part)) editor.unmount(part);
    else place();
  });
  on($("rotate"), "click", () => change(() => model.rotate(model.part(state.selected))));
  on($("remove"), "click", () =>
    change(() => {
      model.remove(state.selected);
      state.selected = model.first;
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
      control.onclick = () => {
        state.selectedSignal = id;
        $("signal-picker").open = false;
        $("signal").focus();
        cancel();
      };
      return control;
    }),
  );
  $("library").replaceChildren(
    ...Object.entries(model.library).map(([type, { label, mountable }]) =>
      addPartButton(type, mountable ? label : label + " · Off board", () =>
        change(() => {
          state.selected = model.add(type, $("external").checked);
        }),
      ),
    ),
  );
  files.bind(on, signal, replace);
  clearGesture();
  view.render();
  return () => {
    controller.abort();
    stop();
    for (const id of ["pads", "parts", "traces", "graphics", "wires", "handles", "library", "signals"])
      $(id).replaceChildren();
    say();
  };
}
