/** Owns one primary pointer from the first movement through a drop or cancellation. */
export function bindPointerDrag(surface, gestures, options) {
  let drag;
  const pointAt = ({ clientX, clientY }) => gestures.connector(document.elementFromPoint(clientX, clientY));
  const on = (type, listener) => surface.addEventListener(type, listener, options);
  on("pointerdown", (event) => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    const source = gestures.connector(event.target);
    if (source && gestures.canStart(source)) drag = { down: event, source, active: false };
  });
  on("pointermove", (event) => {
    if (drag?.down.pointerId !== event.pointerId) return;
    if (!drag.active) {
      if (!gestures.moveInside && pointAt(event) === drag.source) return;
      drag.active = true;
      surface.setPointerCapture(event.pointerId);
      gestures.begin(drag.source, drag.down);
    }
    gestures.move(event);
  });
  function release(event, complete) {
    if (drag?.down.pointerId !== event.pointerId) return;
    const { active } = drag;
    drag = undefined;
    if (!active) return;
    if (complete) gestures.finish(pointAt(event), event);
    else gestures.cancel();
  }
  on("pointerup", (event) => release(event, true));
  on("pointercancel", (event) => release(event, false));
  on("lostpointercapture", (event) => release(event, false));
  options?.signal?.addEventListener(
    "abort",
    () => {
      if (drag) release(drag.down, false);
    },
    { once: true },
  );
}
