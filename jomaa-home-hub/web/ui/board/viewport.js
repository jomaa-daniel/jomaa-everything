import { $ } from "./dom.js";
import { arrowStep } from "/debug/pointer-drag.js";

const zoomLevels = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5];
const gap = 10;
const points = (x, y) => ({ x, y });
const dimensions = (x, y, width, height) => ({ x, y, width, height });
const zeroInsets = () => ({ top: 0, right: 0, bottom: 0, left: 0 });
const boundsOf = (node) => node.getBoundingClientRect();
const pitchOf = (canvas) => parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch"));

// Both scrolling and component movement own one captured primary pointer.
function trackDrag(surface, begin, move, finish) {
  let drag;
  surface.addEventListener("pointerdown", (event) => {
    if (drag || event.button !== 0 || !event.isPrimary) return;
    const state = begin(event);
    if (!state) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, state };
    (state.handle ?? surface).setPointerCapture(drag.id);
  });
  surface.addEventListener("pointermove", (event) => {
    if (drag?.id === event.pointerId) move(drag.state, event.clientX - drag.x, event.clientY - drag.y);
  });
  surface.addEventListener("lostpointercapture", (event) => {
    if (event.pointerId !== drag?.id) return;
    const { state } = drag;
    drag = null;
    finish(state);
  });
}

class PanPlane {
  view = $("board-scroll");
  plane = $("pan-plane");
  margins = zeroInsets();
  constructor() {
    trackDrag(
      this.view,
      ({ target }) => {
        if (target.closest(".part,#pico-board,.hit,button")) return;
        this.view.classList.add("panning");
        return this.offset();
      },
      ({ x, y }, dx, dy) => this.pan(points(x - dx, y - dy)),
      () => this.view.classList.remove("panning"),
    );
  }
  offset() {
    return points(this.view.scrollLeft - this.margins.left, this.view.scrollTop - this.margins.top);
  }
  center() {
    const { x, y } = this.offset();
    return points(x + this.view.clientWidth / 2, y + this.view.clientHeight / 2);
  }
  reset() {
    this.focus = null;
    this.margins = zeroInsets();
    this.plane.style.removeProperty("padding");
    this.view.style.removeProperty("background-position");
    this.view.scrollTo({ left: 0, top: 0 });
  }
  scroll({ x, y }) {
    this.view.scrollTo(this.margins.left + x, this.margins.top + y);
  }
  extend(insets) {
    const offset = this.offset();
    let changed = false;
    for (const edge of Object.keys(this.margins)) {
      const wanted = Math.ceil(insets[edge]);
      if (wanted <= this.margins[edge]) continue;
      this.margins[edge] = wanted;
      changed = true;
    }
    if (!changed) return;
    const { top, right, bottom, left } = this.margins;
    this.plane.style.padding = [top, right, bottom, left].map((px) => px + "px").join(" ");
    this.view.style.backgroundPosition = left + "px " + top + "px";
    this.scroll(offset);
  }
  pan(point) {
    const { x, y } = point;
    this.extend({ top: -y, right: x, bottom: y, left: -x });
    this.scroll(point);
  }
  centerParts(parts) {
    const visible = parts.filter((part) => part.offsetWidth).map(boundsOf);
    if (!visible.length) return;
    const view = boundsOf(this.view);
    const center = points(
      (Math.min(...visible.map((b) => b.left)) + Math.max(...visible.map((b) => b.right))) / 2,
      (Math.min(...visible.map((b) => b.top)) + Math.max(...visible.map((b) => b.bottom))) / 2,
    );
    const { x, y } = this.offset();
    this.pan(
      points(
        x + center.x - view.left - this.view.clientWidth / 2,
        y + center.y - view.top - this.view.clientHeight / 2,
      ),
    );
  }
  // Keep the original board point when the browser rounds a scroll offset.
  zoom(oldScale, apply) {
    const before = this.center();
    if (this.last?.x !== before.x || this.last.y !== before.y || !this.focus)
      this.focus = points(before.x / oldScale, before.y / oldScale);
    const scale = apply();
    this.pan(
      points(this.focus.x * scale - this.view.clientWidth / 2, this.focus.y * scale - this.view.clientHeight / 2),
    );
    this.last = this.center();
  }
}

function gridColumns(scene) {
  const pico = $("pico-board");
  const visible = scene.parts.filter((n) => n !== pico && n.offsetWidth > 0);
  const inputs = new Map(visible.map((node) => [node, []]));
  for (const [terminal, output] of scene.links()) {
    const load = terminal.closest(".part");
    if (output.closest(".part")) inputs.get(load)?.push(output);
  }
  const sources = (part) => (inputs.get(part) ?? []).map((pin) => pin.closest(".part"));
  const supply = new Set();
  const root = scene.power.powerTarget(pico.querySelector('[data-port="vsys"]'))?.closest(".part");
  if (inputs.has(root)) supply.add(root);
  for (const source of supply) for (const upstream of sources(source)) if (inputs.has(upstream)) supply.add(upstream);
  const levels = new Map();
  function level(part) {
    if (levels.has(part)) return levels.get(part);
    levels.set(part, 0);
    let longest = 0;
    for (const source of sources(part)) longest = Math.max(longest, 1 + level(source));
    levels.set(part, longest);
    return longest;
  }
  const banks = Map.groupBy(visible, (part) => (1 + level(part)) * (supply.has(part) ? -1 : 1));
  banks.set(0, [pico]);
  const rows = Math.max(...Array.from(banks.values(), (bank) => bank.length));
  const order = (part) => {
    const pin = inputs.get(part)[0];
    return pin ? [...pin.parentElement.children].indexOf(pin) : 0;
  };
  const plan = {};
  // Place consumers before the Pico and supply stages after it.
  const ranks = [...banks.keys()].sort((a, b) => Math.sign(b) - Math.sign(a) || a - b);
  for (const [column, rank] of ranks.entries()) {
    if (rank === 0) {
      plan[pico.id] = `1 / ${column + 1} / span ${rows}`;
      continue;
    }
    const bank = banks.get(rank).sort((a, b) => order(a) - order(b));
    for (const [row, part] of bank.entries()) plan[part.id] = `${row + 1} / ${column + 1}`;
  }
  return plan;
}

function moveRegion(canvas, part) {
  const grip = part.querySelector(".grip");
  const top = gap - Math.min(grip.offsetTop, 0);
  const width = canvas.clientWidth - 2 * gap - part.offsetWidth;
  const height = canvas.clientHeight - part.offsetHeight - top - gap;
  return dimensions(gap, top, Math.max(width, 1), Math.max(height, 1));
}
function translate(part, canvas, point) {
  if (!part.offsetWidth || !point) {
    part.style.removeProperty("translate");
    return;
  }
  const { x, y, width, height } = moveRegion(canvas, part);
  part.style.translate = x + width * point.x - part.offsetLeft + "px " + (y + height * point.y - part.offsetTop) + "px";
}

export function createViewport(scene) {
  const { canvas } = scene;
  const plane = new PanPlane();
  let motion;
  $("center-view").onclick = () => plane.centerParts(scene.parts);
  function setZoom(scale) {
    const zoom = zoomLevels.includes(scale) ? scale : 1;
    scene.diagram.zoom = zoom;
    canvas.style.transform = "scale(" + zoom + ")";
    $("zoom-reset").textContent = Math.round(100 * zoom) + "%";
    $("zoom-in").disabled = zoom === zoomLevels.at(-1);
    $("zoom-out").disabled = zoom === zoomLevels[0];
    return zoom;
  }
  const changeZoom = (step) => {
    const zoom = scene.diagram.zoom;
    plane.zoom(zoom, () => setZoom(step === 0 ? 1 : zoomLevels[zoomLevels.indexOf(zoom) + step]));
    scene.save();
    scene.draw();
  };
  $("zoom-in").onclick = () => changeZoom(1);
  $("zoom-out").onclick = () => changeZoom(-1);
  $("zoom-reset").onclick = () => changeZoom(0);

  function positionParts() {
    const { grid, positions } = scene.diagram ?? {};
    canvas.classList.toggle("formatted", !!grid);
    for (const element of scene.parts) element.style.gridArea = grid?.[element.id] ?? (grid ? "auto" : "");
    scene.parts.forEach((element) => translate(element, canvas, positions?.[element.id]));
  }
  function positionOf(part) {
    const stored = scene.diagram.positions[part.id];
    if (stored) return stored;
    const { x, y, width, height } = moveRegion(canvas, part);
    return points((part.offsetLeft - x) / width, (part.offsetTop - y) / height);
  }
  function move(part, origin, dx, dy) {
    const region = moveRegion(canvas, part);
    scene.diagram.positions[part.id] = points(origin.x + dx / region.width, origin.y + dy / region.height);
    scene.redraw();
  }
  function bindMovement(part) {
    const grip = part.querySelector(".grip");
    const enabled = () => !scene.selection?.shared && !scene.selection?.saving;
    const panel = grip.popoverTargetElement;
    grip.title = (panel ? "Click to edit · " : "") + "Drag to move or focus and use the arrow keys";
    grip.addEventListener("keydown", (event) => {
      const direction = arrowStep(event.key);
      if (!enabled() || !direction) return;
      event.preventDefault();
      const amount = event.shiftKey ? 1 : gap;
      move(part, positionOf(part), amount * direction.x, amount * direction.y);
      scene.save();
    });
    let moved = false;
    grip.addEventListener(
      "click",
      (event) => {
        if (moved && event.detail) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        moved = false;
      },
      true,
    );
    trackDrag(
      part,
      ({ target }) => {
        moved = false;
        if (motion || !enabled() || target.closest("button:not(.grip),label,select,input")) return;
        motion = {
          handle: target.closest(".grip") ?? part,
          origin: positionOf(part),
          scale: canvas.offsetWidth / boundsOf(canvas).width,
        };
        return motion;
      },
      (drag, dx, dy) => {
        if (motion !== drag) return;
        if (!moved) {
          if (!dx && !dy) return;
          moved = true;
          part.classList.add("moving");
          if (panel?.matches(":popover-open")) panel.hidePopover();
        }
        move(part, drag.origin, dx * drag.scale, dy * drag.scale);
      },
      (drag) => {
        if (drag !== motion) return;
        motion = null;
        part.classList.remove("moving");
        scene.save();
      },
    );
  }
  function arrange(format) {
    if (scene.selection?.shared) return;
    plane.reset();
    scene.diagram.positions = {};
    if (format) {
      scene.menu.close();
      scene.diagram.grid = gridColumns(scene);
      setZoom(1);
    } else delete scene.diagram.grid;
    positionParts();
    if (format) {
      const available = Math.min(1, plane.view.clientWidth / canvas.offsetWidth);
      setZoom(zoomLevels.findLast((z) => z <= available) ?? zoomLevels[0]);
    }
    scene.draw();
    scene.save();
  }
  $("format-layout").onclick = () => arrange(true);
  $("reset-layout").onclick = () => arrange(false);

  function placeSplice(part, point) {
    const board = boundsOf(canvas),
      piece = boundsOf(part),
      layer = boundsOf($("wire-traces"));
    const scale = board.width / canvas.offsetWidth;
    const region = moveRegion(canvas, part);
    const width = region.width * scale,
      height = region.height * scale;
    const pitch = pitchOf(canvas) * scale;
    const obstacles = scene.parts.filter((other) => !other.hidden && other !== part).map(boundsOf);
    const clear = (x, y) => {
      for (const obstacle of obstacles) {
        if (x + piece.width <= obstacle.left - pitch || x >= obstacle.right + pitch) continue;
        if (y + piece.height > obstacle.top - pitch && y < obstacle.bottom + pitch) return false;
      }
      return true;
    };
    let nearest = Infinity;
    for (let y = layer.top - board.top; y <= layer.bottom - board.bottom + height; y += pitch) {
      const top = board.top + region.y * scale + y;
      const dy = top + piece.height / 2 - point.y;
      if (dy * dy >= nearest) continue;
      for (let x = layer.left - board.left; x <= layer.right - board.right + width; x += pitch) {
        const left = board.left + region.x * scale + x;
        const dx = left + piece.width / 2 - point.x;
        const distance = dx * dx + dy * dy;
        if (distance < nearest && clear(left, top)) {
          nearest = distance;
          scene.diagram.positions[part.id] = points(x / width, y / height);
        }
      }
    }
  }
  function sizeDrawing(svg) {
    const board = boundsOf(canvas);
    const zoom = scene.diagram.zoom;
    const pitch = pitchOf(canvas);
    const step = (pitch * board.width) / canvas.offsetWidth;
    const margins = zeroInsets();
    plane.view.style.setProperty("--dot-gap", pitch * zoom + "px");
    for (const part of [...scene.parts, canvas.querySelector(".usb-port")]) {
      if (!part.offsetWidth) continue;
      const bounds = boundsOf(part);
      for (const key of Object.keys(margins)) {
        const low = key === "left" || key === "top";
        const delta = low ? board[key] - bounds[key] : bounds[key] - board[key];
        if (delta > 0) margins[key] = Math.max(margins[key], (Math.ceil(delta / step) + 2) * pitch);
      }
    }
    const { left, top, right, bottom } = margins;
    Object.assign(svg.style, {
      left: -left + "px",
      top: -top + "px",
      width: "calc(100% + " + (left + right) + "px)",
      height: "calc(100% + " + (top + bottom) + "px)",
    });
    plane.extend({
      left: left * zoom,
      top: top * zoom,
      right: (canvas.offsetWidth + right) * zoom - plane.view.clientWidth,
      bottom: bottom * zoom,
    });
  }
  return {
    positionParts,
    bindMovement,
    placeSplice,
    setZoom,
    sizeDrawing,
    reset() {
      motion = null;
      plane.reset();
    },
  };
}
