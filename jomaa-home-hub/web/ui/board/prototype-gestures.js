import { $, element, say } from "./prototype-dom.js";
import { top, bottom, hole, contact, pointKey, footprintBody, onBoard } from "/debug/prototype-model.js";
import { bindPointerDrag } from "/debug/pointer-drag.js";
export function bindPrototypeGestures(editor, view, inspector, on, signal) {
  const { model, state, geometry } = editor;
  const { library } = model;
  const { columns, rows, pitchMillimeters } = model.config.grid;
  const { boardSize, x0, inset, contactName, contactPosition } = geometry;
  const { drawWires } = inspector;
  const { placementPreview, placeBody } = view;
  let partDrag = null;
  const board = $("board");
  const plate = $("plate");
  const viewport = $("viewport");
  const pads = $("pads");
  const dragImage = element("div");
  dragImage.className = "prototype-handles prototype-drag-image";
  dragImage.inert = true;
  dragImage.hidden = true;
  viewport.after(dragImage);
  const padButton = (node) => node?.closest(".prototype-pad");
  const partHandle = (node) => node?.closest("[data-move-part], [data-under-part]:not([data-signal])");
  const choosePad = (node) => {
    const point = JSON.parse(node.dataset.pad);
    editor.choose(point, node.dataset.x === undefined ? null : hole(Number(node.dataset.x), Number(node.dataset.y)));
  };
  function pointerPosition(event) {
    const box = board.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) * boardSize.width) / box.width,
      y: ((event.clientY - box.top) * geometry.planeHeight) / box.height,
    };
  }
  bindPointerDrag(
    board,
    {
      connector: padButton,
      canStart: (pad) => !state.start && !state.moving && !partHandle(pad),
      begin: choosePad,
      move(event) {
        state.dragPoint = pointerPosition(event);
        drawWires();
      },
      finish(target) {
        state.dragPoint = null;
        if (target) choosePad(target);
        else editor.cancel();
        drawWires();
      },
      cancel: editor.cancel,
    },
    { signal: signal },
  );
  function hit(target, { clientX, clientY }) {
    const { left, top, right, bottom } = target.getBoundingClientRect();
    return clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
  }
  function dropPlacement(drag, event) {
    return geometry.placement(drag.part, drag.origin, pointerPosition(event));
  }
  function cancelPartDrag() {
    for (const node of partDrag?.source ?? []) node.classList.remove("prototype-drag-origin");
    dragImage.hidden = true;
    dragImage.replaceChildren();
    partDrag = null;
    placementPreview.hidden = true;
    board.classList.remove("dropping-off");
  }
  bindPointerDrag(
    viewport,
    {
      connector: partHandle,
      canStart: () => !state.moving,
      moveInside: true,
      begin(handle, event) {
        const part = model.part(handle.dataset.movePart ?? handle.dataset.underPart);
        if (state.start) editor.cancel();
        const source = board.querySelectorAll(`[data-move-part="${CSS.escape(part.id)}"]`);
        const { left, top, width, height } = board.getBoundingClientRect();
        partDrag = { part, source, origin: pointerPosition(event), clientX: event.clientX, clientY: event.clientY };
        Object.assign(dragImage.style, {
          left: left + "px",
          top: top + "px",
          width: width + "px",
          height: height + "px",
        });
        dragImage.replaceChildren(...Array.from(source, (node) => node.cloneNode(true)));
        for (const node of source) node.classList.add("prototype-drag-origin");
        dragImage.hidden = false;
      },
      move(event) {
        const dx = event.clientX - partDrag.clientX;
        const dy = event.clientY - partDrag.clientY;
        dragImage.style.transform = `translate(${dx}px, ${dy}px)`;
        const onPlate = hit(plate, event);
        const candidate = onPlate && dropPlacement(partDrag, event);
        placementPreview.hidden = !candidate;
        if (candidate) placeBody(placementPreview, footprintBody(candidate, library, pitchMillimeters));
        board.classList.toggle("dropping-off", !onPlate && hit(viewport, event));
      },
      finish(_, event) {
        const drag = partDrag;
        const { part } = drag;
        cancelPartDrag();
        if (!hit(viewport, event)) return;
        state.selected = part.id;
        if (!hit(plate, event)) {
          if (onBoard(part)) editor.unmount(part);
          return;
        }
        const candidate = dropPlacement(drag, event);
        if (!candidate) return say("Parts overlap or extend beyond the holes.", true);
        editor.position(candidate, candidate);
      },
      cancel: cancelPartDrag,
    },
    { signal: signal },
  );
  on(pads, "keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      editor.cancel();
      return;
    }
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!Object.hasOwn(moves, event.key)) return;
    const active = event.target;
    if (!active.dataset.pad) return;
    event.preventDefault();
    event.stopPropagation();
    const [dx, dy] = moves[event.key];
    const current = JSON.parse(active.dataset.pad);
    if (active.hasAttribute("data-external")) {
      const external = [...pads.querySelectorAll("[data-external]")];
      const next = external[external.indexOf(active) + dx + dy];
      (next ?? pads.querySelector('[data-edge="bottom"]'))?.focus();
      return;
    }
    if ("edge" in current && current.edge === bottom && dy > 0) {
      pads.querySelector("[data-external]")?.focus();
      return;
    }
    if ("edge" in current && dx) {
      const next = [...pads.children].find(
        (button) => button.dataset.pad === pointKey(contact(current.edge, current.number + dx)),
      );
      next?.focus();
      return;
    }
    let x = "edge" in current ? Math.round(contactPosition(current).x - x0) : Number(active.dataset.x);
    let y = "edge" in current ? (current.edge === top ? -1 : rows) : Number(active.dataset.y);
    while (true) {
      x += dx;
      y += dy;
      if (y < 0 || y >= rows) {
        const edge = y < 0 ? top : bottom;
        const number = Math.round(x - inset) + 1;
        pads.querySelector(`[data-edge="${edge}"][data-coordinate="${contactName(contact(edge, number))}"]`)?.focus();
        break;
      }
      if (x < 0 || x >= columns) break;
      const target = pads.querySelector(`[data-x="${x}"][data-y="${y}"]`);
      if (target) {
        target.focus();
        break;
      }
    }
  });

  return () => {
    cancelPartDrag();
    dragImage.remove();
  };
}
