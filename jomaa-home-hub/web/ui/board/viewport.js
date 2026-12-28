import { $ } from "./dom.js";
export function createViewport(scene) {
  const canvas = scene.canvas;
  let moving = null;
  const viewport = $("board-scroll");
  const plane = $("pan-plane");
  let pan;
  let zoomFocus;
  let margin = { left: 0, top: 0, right: 0, bottom: 0 };
  function resetPlane() {
    zoomFocus = null;
    margin = { left: 0, top: 0, right: 0, bottom: 0 };
    plane.style.padding = "";
    viewport.style.backgroundPosition = "";
    viewport.scrollTo(0, 0);
  }
  // Preserve the grid origin in the viewport when extending its top or left edge.
  function extendPlane(left, top, right, bottom) {
    const x = viewport.scrollLeft - margin.left;
    const y = viewport.scrollTop - margin.top;
    const next = {
      left: Math.max(margin.left, Math.ceil(left)),
      top: Math.max(margin.top, Math.ceil(top)),
      right: Math.max(margin.right, Math.ceil(right)),
      bottom: Math.max(margin.bottom, Math.ceil(bottom)),
    };
    if (Object.keys(next).every((key) => margin[key] === next[key])) return;
    margin = next;
    plane.style.padding = `${margin.top}px ${margin.right}px ${margin.bottom}px ${margin.left}px`;
    viewport.style.backgroundPosition = margin.left + "px " + margin.top + "px";
    viewport.scrollTo(x + margin.left, y + margin.top);
  }
  function panTo(x, y) {
    extendPlane(-x, -y, x, y);
    viewport.scrollTo(x + margin.left, y + margin.top);
  }
  function centerView() {
    const bounds = scene.parts.filter((part) => part.offsetWidth).map((part) => part.getBoundingClientRect());
    if (!bounds.length) return;
    const view = viewport.getBoundingClientRect();
    const middle = (start, end) =>
      (Math.min(...bounds.map((box) => box[start])) + Math.max(...bounds.map((box) => box[end]))) / 2;
    panTo(
      viewport.scrollLeft - margin.left + middle("left", "right") - view.left - viewport.clientWidth / 2,
      viewport.scrollTop - margin.top + middle("top", "bottom") - view.top - viewport.clientHeight / 2,
    );
  }
  $("center-view").onclick = centerView;
  viewport.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest(".part,#pico-board,.hit,button")) return;
    pan = {
      id: event.pointerId,
      x: viewport.scrollLeft - margin.left + event.clientX,
      y: viewport.scrollTop - margin.top + event.clientY,
    };
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add("panning");
  });
  viewport.addEventListener("pointermove", (event) => {
    if (pan?.id !== event.pointerId) return;
    const x = pan.x - event.clientX,
      y = pan.y - event.clientY;
    panTo(x, y);
  });
  viewport.addEventListener("lostpointercapture", (event) => {
    if (pan?.id !== event.pointerId) return;
    pan = null;
    viewport.classList.remove("panning");
  });
  const zooms = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5];
  function setZoom(value) {
    scene.diagram.zoom = zooms.includes(value) ? value : 1;
    canvas.style.transform = `scale(${scene.diagram.zoom})`;
    $("zoom-reset").textContent = Math.round(scene.diagram.zoom * 100) + "%";
    $("zoom-out").disabled = scene.diagram.zoom === zooms[0];
    $("zoom-in").disabled = scene.diagram.zoom === zooms.at(-1);
  }
  for (const [id, step] of [
    ["zoom-out", -1],
    ["zoom-in", 1],
    ["zoom-reset", 0],
  ]) {
    $(id).onclick = () => {
      const halfWidth = viewport.clientWidth / 2;
      const halfHeight = viewport.clientHeight / 2;
      const cx = viewport.scrollLeft - margin.left + halfWidth;
      const cy = viewport.scrollTop - margin.top + halfHeight;
      // Keep the exact board point across rounded browser scroll offsets.
      if (zoomFocus?.cx !== cx || zoomFocus.cy !== cy)
        zoomFocus = { x: cx / scene.diagram.zoom, y: cy / scene.diagram.zoom };
      setZoom(step ? zooms[zooms.indexOf(scene.diagram.zoom) + step] : 1);
      panTo(zoomFocus.x * scene.diagram.zoom - halfWidth, zoomFocus.y * scene.diagram.zoom - halfHeight);
      zoomFocus.cx = viewport.scrollLeft - margin.left + halfWidth;
      zoomFocus.cy = viewport.scrollTop - margin.top + halfHeight;
      scene.save();
      scene.draw();
    };
  }
  function space(part) {
    const grip = part.querySelector(".grip");
    const top = Math.max(0, -grip.offsetTop) + 10;
    return {
      top,
      x: Math.max(1, canvas.clientWidth - part.offsetWidth - 20),
      y: Math.max(1, canvas.clientHeight - part.offsetHeight - top - 10),
    };
  }
  function positionParts() {
    canvas.classList.toggle("formatted", Boolean(scene.diagram?.grid));
    for (const part of scene.parts) {
      const cell = scene.diagram?.grid?.[part.id];
      part.style.gridArea = cell ?? (scene.diagram?.grid ? "auto" : "");
    }
    for (const part of scene.parts) {
      const point = scene.diagram?.positions[part.id];
      if (!point || !part.offsetWidth) {
        part.style.translate = "";
        continue;
      }
      const area = space(part);
      const dx = 10 + area.x * point.x - part.offsetLeft;
      const dy = area.top + area.y * point.y - part.offsetTop;
      part.style.translate = `${dx}px ${dy}px`;
    }
  }
  function positionOf(part) {
    const area = space(part);
    return (
      scene.diagram.positions[part.id] ?? {
        x: (part.offsetLeft - 10) / (area.x || 1),
        y: (part.offsetTop - area.top) / (area.y || 1),
      }
    );
  }
  function movePart(part, origin, dx, dy) {
    const area = space(part);
    scene.diagram.positions[part.id] = { x: origin.x + dx / area.x, y: origin.y + dy / area.y };
    positionParts();
    scene.draw();
  }
  function finishMove(event) {
    if (moving?.id !== event.pointerId || moving.handle !== event.target) return;
    moving.part.classList.remove("moving");
    moving = null;
    scene.save();
  }
  function bindMovement(part) {
    const grip = part.querySelector(".grip");
    grip.title = (grip.popoverTargetElement ? "Click to edit · " : "") + "Drag to move or focus and use the arrow keys";
    grip.addEventListener("keydown", (event) => {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (scene.selection?.shared || !delta || scene.selection?.saving) return;
      event.preventDefault();
      const step = event.shiftKey ? 1 : 10;
      movePart(part, positionOf(part), delta[0] * step, delta[1] * step);
      scene.save();
    });
    let dragged = false;
    grip.addEventListener(
      "click",
      (event) => {
        if (dragged && event.detail) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        dragged = false;
      },
      true,
    );
    part.addEventListener("pointerdown", (event) => {
      dragged = false;
      if (scene.selection?.shared) return;
      if (
        scene.selection?.saving ||
        !event.isPrimary ||
        event.button !== 0 ||
        event.target.closest("button:not(.grip),label,select,input")
      )
        return;
      const box = canvas.getBoundingClientRect();
      moving = {
        part,
        handle: event.target.closest(".grip") ?? part,
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        origin: positionOf(part),
        scale: canvas.offsetWidth / box.width,
      };
      moving.handle.setPointerCapture(event.pointerId);
    });
    part.addEventListener("pointermove", (event) => {
      if (moving?.id !== event.pointerId || moving.part !== part) return;
      if (!dragged) {
        if (event.clientX === moving.x && event.clientY === moving.y) return;
        dragged = true;
        part.classList.add("moving");
        if (grip.popoverTargetElement?.matches(":popover-open")) grip.popoverTargetElement.hidePopover();
      }
      movePart(
        part,
        moving.origin,
        (event.clientX - moving.x) * moving.scale,
        (event.clientY - moving.y) * moving.scale,
      );
    });
    part.addEventListener("lostpointercapture", finishMove);
  }
  $("format-layout").onclick = () => {
    if (scene.selection?.shared) return;
    scene.menu.close();
    const pico = $("pico-board");
    const visible = scene.parts.filter((part) => part !== pico && part.offsetWidth);
    const inputs = new Map(visible.map((part) => [part, []]));
    for (const [port, source] of scene.links()) {
      const load = port.closest(".part");
      const supply = source.closest(".part");
      if (load && supply) inputs.get(load).push(source);
    }
    // Each downstream part occupies a column beyond its deepest input.
    const depths = new Map();
    function depth(part) {
      if (depths.has(part)) return depths.get(part);
      depths.set(part, 0);
      const level = Math.max(0, ...inputs.get(part).map((pin) => 1 + depth(pin.closest(".part"))));
      depths.set(part, level);
      return level;
    }
    const right = new Set();
    function collectPowerInputs(part) {
      if (!inputs.has(part) || right.has(part)) return;
      right.add(part);
      for (const pin of inputs.get(part)) collectPowerInputs(pin.closest(".part"));
    }
    const powerInput = pico.querySelector('[data-port="vsys"]');
    collectPowerInputs(scene.power.powerTarget(powerInput)?.closest(".part"));
    const leftColumns = new Map();
    const rightColumns = new Map();
    for (const part of visible) {
      const columns = right.has(part) ? rightColumns : leftColumns;
      const level = depth(part);
      if (!columns.has(level)) columns.set(level, []);
      columns.get(level).push(part);
    }
    const left = [...leftColumns.keys()].sort((a, b) => a - b).map((level) => leftColumns.get(level));
    const supply = [...rightColumns.keys()].sort((a, b) => b - a).map((level) => rightColumns.get(level));
    const grid = {};
    const order = (part) => {
      const source = inputs.get(part)[0];
      return source ? [...source.parentElement.children].indexOf(source) : 0;
    };
    const columns = [...left, [pico], ...supply];
    const rows = Math.max(...columns.map((column) => column.length));
    columns.forEach((column, index) => {
      if (column[0] === pico) grid[pico.id] = "1 / " + (index + 1) + " / span " + rows;
      else {
        column.sort((a, b) => order(a) - order(b));
        column.forEach((part, i) => (grid[part.id] = i + 1 + " / " + (index + 1)));
      }
    });
    resetPlane();
    scene.diagram.grid = grid;
    scene.diagram.positions = {};
    setZoom(1);
    positionParts();
    const fit = $("board-scroll").clientWidth / canvas.offsetWidth;
    setZoom(zooms.findLast((value) => value <= Math.min(1, fit)) ?? zooms[0]);
    scene.draw();
    scene.save();
  };
  $("reset-layout").onclick = () => {
    if (scene.selection?.shared) return;
    resetPlane();
    delete scene.diagram.grid;
    scene.diagram.positions = {};
    scene.save();
    positionParts();
    scene.draw();
  };

  function placeSplice(part, point) {
    const board = canvas.getBoundingClientRect();
    const area = space(part);
    const scale = board.width / canvas.offsetWidth;
    const box = part.getBoundingClientRect();
    const obstacles = scene.parts
      .filter((other) => other !== part && !other.hidden)
      .map((other) => other.getBoundingClientRect());
    const step = parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch")) * scale;
    let best = Infinity;
    const region = $("wire-traces").getBoundingClientRect();
    for (let y = region.top - board.top; y <= region.bottom - board.bottom + area.y * scale; y += step) {
      const top = board.top + area.top * scale + y;
      for (let x = region.left - board.left; x <= region.right - board.right + area.x * scale; x += step) {
        const left = board.left + 10 * scale + x;
        const score = (left + box.width / 2 - point.x) ** 2 + (top + box.height / 2 - point.y) ** 2;
        if (
          score >= best ||
          obstacles.some(
            (obstacle) =>
              left < obstacle.right + step &&
              left + box.width > obstacle.left - step &&
              top < obstacle.bottom + step &&
              top + box.height > obstacle.top - step,
          )
        )
          continue;
        best = score;
        scene.diagram.positions[part.id] = { x: x / (area.x * scale || 1), y: y / (area.y * scale || 1) };
      }
    }
  }
  function sizeDrawing(svg) {
    const box = canvas.getBoundingClientRect();
    const scale = box.width / canvas.offsetWidth;
    const pitch = parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch"));
    viewport.style.setProperty("--dot-gap", pitch * scene.diagram.zoom + "px");
    const step = pitch * scale;
    const extra = (distance) => (distance > 0 ? (Math.ceil(distance / step) + 2) * pitch : 0);
    let left = 0,
      top = 0,
      right = 0,
      bottom = 0;
    for (const part of [...scene.parts, canvas.querySelector(".usb-port")]) {
      if (!part.offsetWidth) continue;
      const rect = part.getBoundingClientRect();
      left = Math.max(left, extra(box.left - rect.left));
      top = Math.max(top, extra(box.top - rect.top));
      right = Math.max(right, extra(rect.right - box.right));
      bottom = Math.max(bottom, extra(rect.bottom - box.bottom));
    }
    svg.style.left = -left + "px";
    svg.style.top = -top + "px";
    svg.style.width = `calc(100% + ${left + right}px)`;
    svg.style.height = `calc(100% + ${top + bottom}px)`;
    extendPlane(
      left * scene.diagram.zoom,
      top * scene.diagram.zoom,
      (canvas.offsetWidth + right) * scene.diagram.zoom - viewport.clientWidth,
      bottom * scene.diagram.zoom,
    );
  }

  return {
    positionParts,
    bindMovement,
    placeSplice,
    setZoom,
    sizeDrawing,
    reset() {
      moving = null;
      resetPlane();
    },
  };
}
