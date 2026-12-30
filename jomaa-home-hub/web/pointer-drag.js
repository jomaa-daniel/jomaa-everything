const arrows = new Map([
  ["ArrowLeft", { x: -1, y: 0 }],
  ["ArrowUp", { x: 0, y: -1 }],
  ["ArrowRight", { x: 1, y: 0 }],
  ["ArrowDown", { x: 0, y: 1 }],
]);
export const arrowStep = (key) => arrows.get(key);

export function bindPointerDrag(surface, gestures, options) {
  let press;
  const on = (type, handler) => surface.addEventListener(type, handler, options);
  const locate = ({ clientX, clientY }) => gestures.connector(document.elementFromPoint(clientX, clientY));
  function end(event) {
    if (!press || (event && event.pointerId !== press.event.pointerId)) return;
    const { dragging } = press;
    press = undefined;
    return dragging;
  }
  function cancel(event) {
    if (end(event)) gestures.cancel();
  }
  on("pointerdown", (event) => {
    if (press || !event.isPrimary || event.button !== 0) return;
    const start = gestures.connector(event.target);
    if (start && gestures.canStart(start)) press = { start, event };
  });
  on("pointermove", (event) => {
    if (press?.event.pointerId !== event.pointerId) return;
    if (!press.dragging) {
      const { start } = press;
      if (!gestures.moveInside && locate(event) === start) return;
      if (!surface.contains(start) || !gestures.canStart(start)) return cancel(event);
      surface.setPointerCapture(event.pointerId);
      press.dragging = true;
      gestures.begin(start, press.event);
    }
    gestures.move(event);
  });
  on("pointerup", (event) => {
    if (end(event)) gestures.finish(locate(event), event);
  });
  on("pointercancel", cancel);
  on("lostpointercapture", cancel);
  options?.signal?.addEventListener("abort", () => cancel(), { once: true });
}
