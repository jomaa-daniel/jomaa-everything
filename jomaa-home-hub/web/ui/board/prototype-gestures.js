import { $, element } from "./prototype-dom.js";
import { footprintBody, onBoard, hole } from "/debug/prototype-model.js";
import { bindPointerDrag, arrowStep } from "/debug/pointer-drag.js";

function contains(node, { clientX, clientY }) {
  const { left, right, top, bottom } = node.getBoundingClientRect();
  return left <= clientX && clientX <= right && top <= clientY && clientY <= bottom;
}

export function bindPrototypeGestures(editor, view, inspector, on, signal) {
  const { geometry, state, model } = editor;
  const { pads, placementPreview, placeBody } = view;
  const board = $("board"),
    viewport = $("viewport"),
    plate = $("plate");
  function project({ clientX, clientY }) {
    const box = board.getBoundingClientRect();
    return hole(
      ((clientX - box.left) * geometry.boardSize.width) / box.width,
      ((clientY - box.top) * geometry.planeHeight) / box.height,
    );
  }
  on(pads.root, "keydown", (event) => {
    const direction = arrowStep(event.key);
    if (direction) {
      event.preventDefault();
      pads.move(event.target, direction.x, direction.y);
    } else if (event.key === "Escape") editor.cancel();
    else return;
    event.stopPropagation();
  });

  const handle = (node) => node?.closest("[data-move-part],[data-under-part]:not([data-signal])");
  const ghost = Object.assign(element("div", undefined, "prototype-handles prototype-drag-image"), {
    inert: true,
    hidden: true,
  });
  viewport.after(ghost);
  let drag;
  function clear() {
    for (const node of drag?.originals ?? []) node.classList.remove("prototype-drag-origin");
    drag = undefined;
    ghost.hidden = placementPreview.hidden = true;
    ghost.replaceChildren();
    board.classList.remove("dropping-off");
  }
  bindPointerDrag(
    viewport,
    {
      connector: handle,
      moveInside: true,
      canStart: () => !state.moving,
      begin(node, event) {
        if (state.start) editor.cancel();
        const part = model.part(node.dataset.movePart ?? node.dataset.underPart);
        const originals = board.querySelectorAll('[data-move-part="' + CSS.escape(part.id) + '"]');
        const { left, top, width, height } = board.getBoundingClientRect();
        Object.assign(ghost.style, { left: left + "px", top: top + "px", width: width + "px", height: height + "px" });
        for (const original of originals) {
          ghost.append(original.cloneNode(true));
          original.classList.add("prototype-drag-origin");
        }
        ghost.hidden = false;
        const origin = project(event);
        drag = { part, originals, event, locate: (point) => geometry.placement(part, origin, project(point)) };
      },
      move(point) {
        const { part, event, locate } = drag;
        ghost.style.transform = `translate(${point.clientX - event.clientX}px, ${point.clientY - event.clientY}px)`;
        const mounted = contains(plate, point);
        board.classList.toggle("dropping-off", !mounted && contains(viewport, point));
        const candidate = mounted && model.placement(part, locate(point));
        placementPreview.hidden = !candidate;
        if (candidate)
          placeBody(placementPreview, footprintBody(candidate, model.library, model.config.grid.pitchMillimeters));
      },
      finish(_, point) {
        const { part, locate } = drag;
        clear();
        if (model.part(part.id) !== part || !contains(viewport, point)) return;
        state.selected = part.id;
        if (contains(plate, point)) editor.position(part, locate(point));
        else if (onBoard(part)) editor.unmount(part);
      },
      cancel: clear,
    },
    { signal },
  );

  bindPointerDrag(
    board,
    {
      connector: (node) => node?.closest(".prototype-pad"),
      canStart: (pad) => !handle(pad) && !state.moving && !state.start,
      begin: pads.choose,
      move(point) {
        state.dragPoint = project(point);
        inspector.drawWires();
      },
      finish(node) {
        state.dragPoint = null;
        if (node) pads.choose(node);
        else editor.cancel();
        inspector.drawWires();
      },
      cancel: editor.cancel,
    },
    { signal },
  );
  return () => {
    clear();
    ghost.remove();
  };
}
