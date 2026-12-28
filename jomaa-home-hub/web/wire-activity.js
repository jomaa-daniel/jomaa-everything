export const Input = Object.freeze({ attribute: "in" });
export const Output = Object.freeze({ attribute: "out" });

export function wireActivity(svg) {
  const paths = new WeakMap();
  let active = [];
  let timer;

  function observation(signal, gpio, direction) {
    return active.find((pulse) => pulse.signal === signal && pulse.gpio === gpio && pulse.direction === direction);
  }

  function paint() {
    clearTimeout(timer);
    const now = performance.now();
    active = active.filter((pulse) => pulse.until > now);
    for (const path of svg.querySelectorAll("path")) {
      const wire = paths.get(path);
      if (!wire) continue;
      for (const direction of [Output, Input]) {
        const flowing = observation(wire.signal, wire.gpio, direction);
        const existing = wire.overlays.get(direction);
        if (flowing && !existing) {
          const pulse = document.createElementNS(svg.namespaceURI, "path");
          pulse.setAttribute("d", path.getAttribute("d"));
          pulse.setAttribute("class", "flow signal-flow");
          pulse.setAttribute("aria-hidden", "true");
          pulse.dataset.direction = direction.attribute;
          path.after(pulse);
          wire.overlays.set(direction, pulse);
        } else if (!flowing && existing) {
          existing.remove();
          wire.overlays.delete(direction);
        }
      }
    }
    if (active.length) timer = setTimeout(paint, Math.max(0, Math.min(...active.map((pulse) => pulse.until)) - now));
  }

  return {
    bind(path, signal, gpio) {
      if (Number.isInteger(gpio)) paths.set(path, { signal, gpio, overlays: new Map() });
    },
    confirm(observations, duration) {
      if (!observations.length || duration <= 0) return;
      const until = performance.now() + duration;
      for (const [signal, gpio, direction] of observations) {
        if (!Number.isInteger(gpio)) continue;
        const current = observation(signal, gpio, direction);
        if (current) current.until = until;
        else active.push({ signal, gpio, direction, until });
      }
      paint();
    },
    clear() {
      active = [];
      paint();
    },
    paint,
  };
}
