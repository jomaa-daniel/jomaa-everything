import { $, element, say } from "./prototype-dom.js";
import { footprintBody, onBoard } from "/debug/prototype-model.js";
import { bindPointerDrag } from "/debug/pointer-drag.js";

const directions = new Map([
  ["ArrowLeft", [-1, 0]],
  ["ArrowUp", [0, -1]],
  ["ArrowRight", [1, 0]],
  ["ArrowDown", [0, 1]],
]);
function handleKeys(pads, editor, event) {
  const move = directions.get(event.key);
  if (event.key === "Escape") {
    event.stopPropagation();
    editor.cancel();
  } else if (move) {
    event.stopPropagation();
    event.preventDefault();
    pads.move(event.target, ...move);
  }
}

function over(node, event) {
  const box = node.getBoundingClientRect();
  return [event.clientX - box.left, event.clientY - box.top].every(
    (value, index) => value >= 0 && value <= (index ? box.height : box.width),
  );
}

class MovePreview {
  board = $("board");
  viewport = $("viewport");
  plate = $("plate");
  ghost = Object.assign(element("div"), {
    className: "prototype-handles prototype-drag-image",
    inert: true,
    hidden: true,
  });
  moveInside = true;
  constructor(editor, view, project) {
    this.editor = editor;
    this.view = view;
    this.project = project;
    this.viewport.after(this.ghost);
  }
  connector(node) {
    return node?.closest("[data-move-part],[data-under-part]:not([data-signal])");
  }
  canStart() {
    return !this.editor.state.moving;
  }
  begin(handle, event) {
    const { state, model } = this.editor;
    if (state.start) this.editor.cancel();
    const part = model.part(handle.dataset.movePart ?? handle.dataset.underPart);
    const bounds = this.board.getBoundingClientRect();
    for (const edge of ["left", "top", "width", "height"]) this.ghost.style[edge] = bounds[edge] + "px";
    const originals = [...this.board.querySelectorAll("[data-move-part]")].filter(
      (node) => node.dataset.movePart === part.id,
    );
    this.active = { part, originals, at: this.project(event), x: event.clientX, y: event.clientY };
    this.ghost.replaceChildren(...originals.map((node) => node.cloneNode(true)));
    originals.forEach((node) => node.classList.add("prototype-drag-origin"));
    this.ghost.hidden = false;
  }
  drop(event) {
    const { part, at } = this.active;
    return this.editor.geometry.placement(part, at, this.project(event));
  }
  move(event) {
    const { x, y } = this.active;
    this.ghost.style.transform = "translate(" + (event.clientX - x) + "px, " + (event.clientY - y) + "px)";
    const mounted = over(this.plate, event);
    const placement = mounted && this.drop(event);
    const { placementPreview, placeBody } = this.view;
    placementPreview.hidden = !placement;
    if (placement) {
      const { library, config } = this.editor.model;
      placeBody(placementPreview, footprintBody(placement, library, config.grid.pitchMillimeters));
    }
    this.board.classList.toggle("dropping-off", !mounted && over(this.viewport, event));
  }
  finish(_, event) {
    const { part } = this.active;
    const inside = over(this.viewport, event),
      mounted = over(this.plate, event);
    const candidate = inside && mounted && this.drop(event);
    this.cancel();
    if (!inside) return;
    this.editor.state.selected = part.id;
    if (!mounted) {
      if (onBoard(part)) this.editor.unmount(part);
    } else if (!candidate) say("Parts overlap or extend beyond the holes.", true);
    else this.editor.position(candidate, candidate);
  }
  cancel() {
    this.ghost.hidden = true;
    this.view.placementPreview.hidden = true;
    this.active?.originals.forEach((node) => node.classList.remove("prototype-drag-origin"));
    this.active = null;
    this.ghost.replaceChildren();
    this.board.classList.remove("dropping-off");
  }
  remove() {
    this.cancel();
    this.ghost.remove();
  }
}
export function bindPrototypeGestures(editor, view, inspector, on, signal) {
  const { state, geometry } = editor;
  const { pads } = view;
  const board = $("board");
  const project = (event) => {
    const { left, top, width, height } = board.getBoundingClientRect();
    return {
      x: ((event.clientX - left) * geometry.boardSize.width) / width,
      y: ((event.clientY - top) * geometry.planeHeight) / height,
    };
  };
  const movement = new MovePreview(editor, view, project);
  const wiring = {
    connector: (node) => node?.closest(".prototype-pad"),
    canStart: (pad) => !state.start && !state.moving && !movement.connector(pad),
    begin: (pad) => pads.choose(pad),
    move(event) {
      state.dragPoint = project(event);
      inspector.drawWires();
    },
    finish(target) {
      state.dragPoint = null;
      if (target) pads.choose(target);
      else editor.cancel();
      inspector.drawWires();
    },
    cancel: editor.cancel,
  };
  bindPointerDrag(board, wiring, { signal });
  bindPointerDrag(movement.viewport, movement, { signal });
  on(pads.root, "keydown", (event) => handleKeys(pads, editor, event));
  return () => movement.remove();
}
