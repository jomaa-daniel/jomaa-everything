export const Input = Object.freeze({ attribute: "in" });
export const Output = Object.freeze({ attribute: "out" });

class Trace {
  #paths = new Map();
  constructor(base, signal, gpio) {
    this.base = base;
    this.signal = signal;
    this.gpio = gpio;
  }
  show(direction, enabled) {
    const current = this.#paths.get(direction);
    if (!enabled) {
      current?.remove();
      this.#paths.delete(direction);
      return;
    }
    if (current) return;
    const overlay = document.createElementNS(this.base.namespaceURI, "path");
    overlay.setAttribute("d", this.base.getAttribute("d"));
    overlay.setAttribute("class", "flow signal-flow");
    overlay.dataset.direction = direction.attribute;
    overlay.setAttribute("aria-hidden", "true");
    this.base.after(overlay);
    this.#paths.set(direction, overlay);
  }
}

export function wireActivity(svg) {
  const traces = new WeakMap();
  const signals = new Map();
  let timer;
  function paint() {
    clearTimeout(timer);
    const now = performance.now();
    let wake = Infinity;
    for (const [signal, channels] of signals) {
      for (const [gpio, directions] of channels) {
        for (const [direction, deadline] of directions) {
          if (deadline <= now) directions.delete(direction);
          else wake = Math.min(wake, deadline);
        }
        if (!directions.size) channels.delete(gpio);
      }
      if (!channels.size) signals.delete(signal);
    }
    for (const path of svg.querySelectorAll("path")) {
      const trace = traces.get(path);
      if (!trace) continue;
      const active = signals.get(trace.signal)?.get(trace.gpio);
      for (const direction of [Output, Input]) trace.show(direction, active?.has(direction));
    }
    if (Number.isFinite(wake)) timer = setTimeout(paint, wake - now);
  }
  return {
    paint,
    bind(path, signal, gpio) {
      if (Number.isInteger(gpio)) traces.set(path, new Trace(path, signal, gpio));
    },
    confirm(observations, duration) {
      if (duration <= 0 || !observations.length) return;
      const deadline = performance.now() + duration;
      for (const [signal, gpio, direction] of observations) {
        if (!Number.isInteger(gpio)) continue;
        if (!signals.has(signal)) signals.set(signal, new Map());
        const channels = signals.get(signal);
        if (!channels.has(gpio)) channels.set(gpio, new Map());
        channels.get(gpio).set(direction, deadline);
      }
      paint();
    },
    clear() {
      signals.clear();
      paint();
    },
  };
}
