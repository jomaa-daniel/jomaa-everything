import { $, vsys } from "./dom.js";
import { arrowStep } from "/debug/pointer-drag.js";

const zoomLevels = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5];
const gap = 10;
const bounds = (node) => node.getBoundingClientRect();
const pitchOf = (canvas) => parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch"));
const empty = () => ({ top: 0, right: 0, bottom: 0, left: 0 });

function extent(parts) {
  const rectangles = parts.map(bounds);
  return {
    left: Math.min(...rectangles.map((r) => r.left)),
    top: Math.min(...rectangles.map((r) => r.top)),
    right: Math.max(...rectangles.map((r) => r.right)),
    bottom: Math.max(...rectangles.map((r) => r.bottom)),
  };
}

// Consumers and supply stages occupy opposite sides of the Pico.
function columns(scene) {
  const pico = $("pico-board");
  const parts = scene.parts.filter((part) => part !== pico && part.offsetWidth);
  const sources = new Map(parts.map((part) => [part, []]));
  const order = new Map();
  for (const [load, pin] of scene.links()) {
    const part = load.closest(".part"),
      source = pin.closest(".part");
    if (!source || !sources.has(part)) continue;
    sources.get(part).push(source);
    if (!order.has(part)) order.set(part, [...pin.parentElement.children].indexOf(pin));
  }
  const supply = new Set();
  function mark(part) {
    if (!sources.has(part) || supply.has(part)) return;
    supply.add(part);
    sources.get(part).forEach(mark);
  }
  const vsysPin = scene.ports.find((port) => port.dataset.port === vsys);
  mark(scene.power.powerTarget(vsysPin)?.closest(".part"));

  const ranks = new Map();
  function depth(part) {
    if (!ranks.has(part)) {
      ranks.set(part, 1);
      ranks.set(part, 1 + Math.max(0, ...(sources.get(part) ?? []).map(depth)));
    }
    return ranks.get(part);
  }
  const groups = Map.groupBy(parts, (part) => (supply.has(part) ? -depth(part) : depth(part)));
  const ranksInOrder = [...groups.keys()].sort((a, b) => a - b);
  const banks = [...ranksInOrder.filter((i) => i > 0), 0, ...ranksInOrder.filter((i) => i < 0)];
  const rows = Math.max(1, ...Array.from(groups.values(), (group) => group.length));
  const layout = {};
  banks.forEach((rank, index) => {
    const column = index + 1;
    if (!rank) layout[pico.id] = `1 / ${column} / span ${rows}`;
    else {
      const bank = groups.get(rank);
      bank.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      bank.forEach((part, row) => {
        layout[part.id] = `${row + 1} / ${column}`;
      });
    }
  });
  return layout;
}

function region(canvas, part) {
  const top = gap - Math.min(part.querySelector(".grip").offsetTop, 0);
  return {
    left: gap,
    top,
    width: Math.max(1, canvas.clientWidth - part.offsetWidth - 2 * gap),
    height: Math.max(1, canvas.clientHeight - part.offsetHeight - top - gap),
  };
}

function nearestSlot({ parts, canvas }, part, point) {
  const board = bounds(canvas),
    piece = bounds(part),
    layer = bounds($("wire-traces"));
  const origin = region(canvas, part);
  const scale = board.width / canvas.offsetWidth;
  const pitch = pitchOf(canvas) * scale;
  const w = origin.width * scale,
    h = origin.height * scale;
  const obstacles = parts.filter((node) => !node.hidden && node !== part).map(bounds);
  const free = (x, y) =>
    obstacles.every(
      (rect) =>
        x + piece.width <= rect.left - pitch ||
        x >= rect.right + pitch ||
        y + piece.height <= rect.top - pitch ||
        y >= rect.bottom + pitch,
    );
  let best,
    minimum = Infinity;
  const right = layer.right - board.right + w,
    bottom = layer.bottom - board.bottom + h;
  for (let y = layer.top - board.top; y <= bottom; y += pitch) {
    const top = board.top + origin.top * scale + y;
    const dy = top + piece.height / 2 - point.y;
    if (dy * dy >= minimum) continue;
    for (let x = layer.left - board.left; x <= right; x += pitch) {
      const left = board.left + origin.left * scale + x;
      const dx = left + piece.width / 2 - point.x;
      const d = dx * dx + dy * dy;
      if (d >= minimum || !free(left, top)) continue;
      minimum = d;
      best = { x: x / w, y: y / h };
    }
  }
  return best;
}

export function createViewport(scene) {
  const { canvas } = scene;
  const view = $("board-scroll"),
    plane = $("pan-plane");
  let margins = empty(),
    focus,
    drag,
    moved;
  const offset = () => ({ x: view.scrollLeft - margins.left, y: view.scrollTop - margins.top });
  const scroll = (x, y) => view.scrollTo(x + margins.left, y + margins.top);
  function extend({ top, left, right, bottom }) {
    top = Math.max(margins.top, Math.ceil(top));
    bottom = Math.max(margins.bottom, Math.ceil(bottom));
    left = Math.max(margins.left, Math.ceil(left));
    right = Math.max(margins.right, Math.ceil(right));
    if (top === margins.top && bottom === margins.bottom && left === margins.left && right === margins.right) return;
    const { x, y } = offset();
    margins = { top, left, right, bottom };
    plane.style.padding = `${top}px ${right}px ${bottom}px ${left}px`;
    view.style.backgroundPosition = `${left}px ${top}px`;
    scroll(x, y);
  }
  function pan(x, y) {
    extend({ left: -x, right: x, top: -y, bottom: y });
    scroll(x, y);
  }
  function reset() {
    drag?.part?.classList.remove("moving");
    view.classList.remove("panning");
    focus = drag = moved = undefined;
    margins = empty();
    plane.style.padding = view.style.backgroundPosition = "";
    scroll(0, 0);
  }
  $("center-view").onclick = () => {
    const parts = scene.parts.filter((part) => part.offsetWidth);
    if (!parts.length) return;
    const box = extent(parts),
      frame = bounds(view),
      { x, y } = offset();
    pan(
      x + (box.left + box.right - view.clientWidth) / 2 - frame.left,
      y + (box.top + box.bottom - view.clientHeight) / 2 - frame.top,
    );
  };

  function setZoom(value) {
    const scale = zoomLevels.includes(value) ? value : 1;
    scene.diagram.zoom = scale;
    canvas.style.transform = `scale(${scale})`;
    $("zoom-in").disabled = scale === zoomLevels.at(-1);
    $("zoom-out").disabled = scale === zoomLevels[0];
    $("zoom-reset").textContent = Math.round(scale * 100) + "%";
  }
  function zoom(delta) {
    const { diagram } = scene;
    const width = view.clientWidth / 2,
      height = view.clientHeight / 2;
    const center = () => ({ x: offset().x + width, y: offset().y + height });
    const before = center();
    if (!focus || focus.last.x !== before.x || focus.last.y !== before.y)
      focus = { x: before.x / diagram.zoom, y: before.y / diagram.zoom };
    setZoom(delta ? zoomLevels[zoomLevels.indexOf(diagram.zoom) + delta] : 1);
    pan(focus.x * diagram.zoom - width, focus.y * diagram.zoom - height);
    focus.last = center();
    scene.save();
    scene.draw();
  }
  $("zoom-reset").onclick = () => zoom(0);
  $("zoom-out").onclick = () => zoom(-1);
  $("zoom-in").onclick = () => zoom(1);

  function positionParts() {
    const { positions, grid } = scene.diagram;
    canvas.classList.toggle("formatted", !!grid);
    for (const part of scene.parts) part.style.gridArea = grid?.[part.id] ?? (grid ? "auto" : "");
    for (const part of scene.parts) {
      const point = positions[part.id];
      if (!point || !part.offsetWidth) {
        part.style.translate = "";
        continue;
      }
      const area = region(canvas, part);
      const x = area.left + area.width * point.x - part.offsetLeft;
      const y = area.top + area.height * point.y - part.offsetTop;
      part.style.translate = `${x}px ${y}px`;
    }
  }
  function arrange(format) {
    if (scene.selection?.shared) return;
    reset();
    scene.diagram.positions = {};
    if (format) {
      scene.menu.close();
      scene.diagram.grid = columns(scene);
      setZoom(1);
    } else delete scene.diagram.grid;
    positionParts();
    if (format) {
      const fit = Math.min(1, view.clientWidth / canvas.offsetWidth);
      setZoom(zoomLevels.findLast((level) => level <= fit) ?? zoomLevels[0]);
    }
    scene.draw();
    scene.save();
  }
  $("format-layout").onclick = () => arrange(true);
  $("reset-layout").onclick = () => arrange(false);

  function relocate(part) {
    const { positions } = scene.diagram;
    const { left, top, width, height } = region(canvas, part);
    const point = positions[part.id] ?? { x: (part.offsetLeft - left) / width, y: (part.offsetTop - top) / height };
    return (dx, dy) => {
      positions[part.id] = { x: point.x + dx / width, y: point.y + dy / height };
      scene.redraw();
    };
  }
  const movable = () => scene.diagram && !scene.selection.shared && !scene.selection.saving;
  function bindMovement(part) {
    const grip = part.querySelector(".grip");
    grip.title = (grip.popoverTargetElement ? "Click to edit · " : "") + "Drag to move or focus and use the arrow keys";
    grip.onkeydown = (event) => {
      const step = arrowStep(event.key);
      if (!step || !movable()) return;
      event.preventDefault();
      const amount = event.shiftKey ? 1 : gap;
      relocate(part)(amount * step.x, amount * step.y);
      scene.save();
    };
  }
  view.addEventListener("pointerdown", (event) => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    moved = undefined;
    const { target, pointerId, clientX, clientY } = event;
    const part = target.closest(".part,#pico-board");
    if (part ? !movable() || target.closest("button:not(.grip),label,select,input") : target.closest("button,.hit"))
      return;
    const handle = part ? (target.closest(".grip") ?? part) : view;
    handle.setPointerCapture(pointerId);
    const { x, y } = offset();
    const scale = canvas.offsetWidth / bounds(canvas).width;
    const move = part ? relocate(part) : (dx, dy) => pan(x - dx, y - dy);
    if (!part) view.classList.add("panning");
    drag = { part, pointerId, handle, clientX, clientY, move, scale: part ? scale : 1 };
  });
  view.addEventListener("pointermove", (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    const { clientX, clientY, part, handle, move, scale } = drag;
    const dx = event.clientX - clientX,
      dy = event.clientY - clientY;
    if (part && !moved) {
      if (!dx && !dy) return;
      moved = handle;
      part.classList.add("moving");
      const panel = part.querySelector(".part-settings");
      if (panel?.matches(":popover-open")) panel.hidePopover();
    }
    move(dx * scale, dy * scale);
  });
  view.addEventListener("lostpointercapture", (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    if (drag.part) {
      drag.part.classList.remove("moving");
      scene.save();
    } else view.classList.remove("panning");
    drag = undefined;
  });
  view.addEventListener(
    "click",
    (event) => {
      if (event.detail && moved && moved.contains(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      moved = undefined;
    },
    true,
  );

  function sizeDrawing(svg) {
    const board = bounds(canvas),
      pitch = pitchOf(canvas);
    const { zoom } = scene.diagram;
    const nodes = [...scene.parts, canvas.querySelector(".usb-port")].filter((node) => node.offsetWidth);
    const box = extent(nodes);
    const step = (pitch * board.width) / canvas.offsetWidth;
    const margin = (distance) => (distance > 0 ? (Math.ceil(distance / step) + 2) * pitch : 0);
    const left = margin(board.left - box.left),
      right = margin(box.right - board.right);
    const top = margin(board.top - box.top),
      bottom = margin(box.bottom - board.bottom);
    view.style.setProperty("--dot-gap", pitch * zoom + "px");
    Object.assign(svg.style, {
      left: -left + "px",
      top: -top + "px",
      width: `calc(100% + ${left + right}px)`,
      height: `calc(100% + ${top + bottom}px)`,
    });
    extend({
      left: left * zoom,
      top: top * zoom,
      right: (canvas.offsetWidth + right) * zoom - view.clientWidth,
      bottom: bottom * zoom,
    });
    const origin = bounds(svg);
    return {
      origin,
      step: (origin.width / parseFloat(getComputedStyle(svg).width)) * pitch,
      obstacles: nodes.map(bounds),
    };
  }
  return {
    bindMovement,
    positionParts,
    sizeDrawing,
    setZoom,
    reset,
    placeSplice(part, point) {
      const slot = nearestSlot(scene, part, point);
      if (slot) scene.diagram.positions[part.id] = slot;
    },
  };
}
