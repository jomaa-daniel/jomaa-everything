const arrows = new Map([
  ["ArrowLeft", { x: -1, y: 0 }],
  ["ArrowUp", { x: 0, y: -1 }],
  ["ArrowRight", { x: 1, y: 0 }],
  ["ArrowDown", { x: 0, y: 1 }],
]);
export const arrowStep = (key) => arrows.get(key);

/** A connector owns a gesture only after the pointer has left it or moved on a draggable part. */
export function bindPointerDrag(surface, gestures, options) {
  const locate = (event) => gestures.connector(document.elementFromPoint(event.clientX, event.clientY));
  const listen = (name, callback) => surface.addEventListener(name, callback, options);
  let pressed;
  function reset() {
    const prior = pressed;
    pressed = null;
    return prior;
  }
  function cancel() {
    if (reset()?.captured) gestures.cancel();
  }
  function move(event) {
    const entry = pressed;
    if (entry?.pointer !== event.pointerId) return;
    if (!entry.captured) {
      if (!gestures.moveInside && entry.start === locate(event)) return;
      surface.setPointerCapture(entry.pointer);
      entry.captured = true;
      gestures.begin(entry.start, entry.event);
    }
    gestures.move(event);
  }
  listen("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || pressed) return;
    const start = gestures.connector(event.target);
    if (!start || !gestures.canStart(start)) return;
    pressed = { pointer: event.pointerId, event, start, captured: false };
  });
  listen("pointermove", move);
  listen("pointerup", (event) => {
    if (event.pointerId === pressed?.pointer && reset().captured) gestures.finish(locate(event), event);
  });
  for (const end of ["pointercancel", "lostpointercapture"])
    listen(end, (event) => {
      if (event.pointerId === pressed?.pointer) cancel();
    });
  options?.signal?.addEventListener("abort", cancel, { once: true });
}
