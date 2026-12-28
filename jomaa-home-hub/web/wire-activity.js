export const Input = Object.freeze({ attribute: "in" });
export const Output = Object.freeze({ attribute: "out" });

/** Preserve unexpired observations across redraws, but keep paths only for the current frame. */
export function wireActivity(svg) {
  let active = [],
    timer;
  const paths = new WeakMap();
  function paint() {
    clearTimeout(timer);
    const now = performance.now();
    active = active.filter((sample) => sample.expires > now);
    for (const path of svg.querySelectorAll("path")) {
      const trace = paths.get(path);
      if (!trace) continue;
      const live = active.filter((sample) => sample.signal === trace.signal && sample.gpio === trace.gpio);
      for (const direction of [Output, Input]) {
        const visible = live.some((sample) => sample.direction === direction);
        const overlay = trace.paths.get(direction);
        if (visible === !!overlay) continue;
        if (overlay) {
          overlay.remove();
          trace.paths.delete(direction);
        } else {
          const pulse = document.createElementNS(path.namespaceURI, "path");
          pulse.setAttribute("d", path.getAttribute("d"));
          pulse.setAttribute("class", "flow signal-flow");
          pulse.dataset.direction = direction.attribute;
          pulse.setAttribute("aria-hidden", "true");
          path.after(pulse);
          trace.paths.set(direction, pulse);
        }
      }
    }
    if (active.length) timer = setTimeout(paint, Math.min(...active.map((item) => item.expires)) - now);
  }
  return {
    paint,
    bind(path, signal, gpio) {
      if (Number.isInteger(gpio)) paths.set(path, { signal, gpio, paths: new Map() });
    },
    confirm(observations, duration) {
      if (duration <= 0 || !observations.length) return;
      const expires = performance.now() + duration;
      for (const [signal, gpio, direction] of observations) {
        if (!Number.isInteger(gpio)) continue;
        const existing = active.find(
          (item) => item.signal === signal && item.gpio === gpio && item.direction === direction,
        );
        if (existing) existing.expires = expires;
        else active.push({ signal, gpio, direction, expires });
      }
      paint();
    },
    clear() {
      active = [];
      paint();
    },
  };
}
