export const Input = Object.freeze({ attribute: "in" });
export const Output = Object.freeze({ attribute: "out" });

function pulse(path, direction) {
  const node = document.createElementNS(path.namespaceURI, "path");
  node.setAttribute("d", path.getAttribute("d"));
  node.setAttribute("class", "flow signal-flow");
  node.setAttribute("aria-hidden", "true");
  node.dataset.direction = direction.attribute;
  path.after(node);
  return node;
}

export function wireActivity(svg) {
  const paths = new Map();
  const active = new Set();
  let timer;
  function paint() {
    clearTimeout(timer);
    const now = performance.now();
    let next = Infinity;
    for (const sample of active) {
      if (sample.expires <= now) active.delete(sample);
      else next = Math.min(next, sample.expires);
    }
    if (active.size) timer = setTimeout(paint, next - now);

    for (const [path, trace] of paths) {
      if (path.parentNode !== svg) {
        paths.delete(path);
        continue;
      }
      for (const [sample, overlay] of trace.overlays) {
        if (active.has(sample)) continue;
        overlay.remove();
        trace.overlays.delete(sample);
      }
      for (const sample of active) {
        if (sample.signal !== trace.signal || sample.gpio !== trace.gpio || trace.overlays.has(sample)) continue;
        trace.overlays.set(sample, pulse(path, sample.direction));
      }
    }
  }
  return {
    paint,
    bind(path, signal, gpio) {
      if (Number.isInteger(gpio)) paths.set(path, { signal, gpio, overlays: new Map() });
    },
    confirm(observations, duration) {
      if (duration <= 0 || !observations.length) return;
      const expires = performance.now() + duration;
      for (const [signal, gpio, direction] of observations) {
        if (!Number.isInteger(gpio)) continue;
        const sample = Array.from(active).find(
          (item) => item.signal === signal && item.gpio === gpio && item.direction === direction,
        ) ?? { signal, gpio, direction };
        sample.expires = expires;
        active.add(sample);
      }
      paint();
    },
    clear() {
      active.clear();
      paint();
    },
  };
}
