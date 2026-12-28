export function bindPointerDrag(
  surface,
  { connector, canStart, begin, move, finish, cancel, moveInside = false },
  options,
) {
  const atPointer = (event) => connector(document.elementFromPoint(event.clientX, event.clientY));
  let drag = null;

  surface.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      const start = connector(event.target);
      if (start && canStart(start)) drag = { start, down: event, id: event.pointerId, active: false };
    },
    options,
  );
  surface.addEventListener(
    "pointermove",
    (event) => {
      if (drag?.id !== event.pointerId) return;
      if (!drag.active) {
        if (!moveInside && atPointer(event) === drag.start) return;
        drag.active = true;
        surface.setPointerCapture(event.pointerId);
        begin(drag.start, drag.down);
      }
      move(event);
    },
    options,
  );
  surface.addEventListener(
    "pointerup",
    (event) => {
      if (drag?.id !== event.pointerId) return;
      const active = drag.active;
      drag = null;
      if (active) finish(atPointer(event), event);
    },
    options,
  );
  function cancelDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const active = drag.active;
    drag = null;
    if (active) cancel();
  }
  surface.addEventListener("pointercancel", cancelDrag, options);
  surface.addEventListener("lostpointercapture", cancelDrag, options);
}
