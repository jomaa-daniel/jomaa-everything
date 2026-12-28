const directions = ["out", "in"];

export function activityKey(signal, gpio) {
  return Number.isInteger(gpio) ? `${signal}:${gpio}` : "";
}

export function wireActivity(svg) {
  const expires = new Map();
  const overlays = new WeakMap();
  let timer;

  function paint() {
    clearTimeout(timer);
    const now = performance.now();
    for (const [key, until] of expires) if (until <= now) expires.delete(key);
    for (const path of svg.querySelectorAll("path[data-activity]")) {
      if (!overlays.has(path)) overlays.set(path, {});
      const existing = overlays.get(path);
      for (const direction of directions) {
        const key = path.dataset.activity + ":" + direction;
        if (expires.has(key) && !existing[direction]) {
          const pulse = document.createElementNS(svg.namespaceURI, "path");
          pulse.setAttribute("d", path.getAttribute("d"));
          pulse.setAttribute("class", "flow signal-flow");
          pulse.setAttribute("aria-hidden", "true");
          pulse.dataset.direction = direction;
          path.after(pulse);
          existing[direction] = pulse;
        } else if (!expires.has(key) && existing[direction]) {
          existing[direction].remove();
          delete existing[direction];
        }
      }
    }
    if (expires.size) timer = setTimeout(paint, Math.max(0, Math.min(...expires.values()) - now));
  }

  return {
    confirm(observations, duration) {
      if (!observations.length || duration <= 0) return;
      const until = performance.now() + duration;
      for (const [signal, gpio, direction] of observations) {
        const key = activityKey(signal, gpio);
        if (key) expires.set(key + ":" + direction, until);
      }
      paint();
    },
    clear() {
      expires.clear();
      paint();
    },
    paint,
  };
}
