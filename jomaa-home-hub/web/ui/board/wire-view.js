import { $, ground } from "./dom.js";
import { wireGrid } from "./wire-grid.js";
import { terminalFor } from "/debug/wiring-draft.js";
import { components, componentFor, rail } from "/manage/circuit.js";
const left = "left",
  right = "right";

function positionBank(side, buttons) {
  const middle = (buttons.length - 1) / 2;
  for (const [index, pin] of buttons.entries()) {
    const row = String(index - middle);
    if (pin.style.getPropertyValue("--row") !== row) pin.style.setProperty("--row", row);
    if (pin.dataset.side !== side) pin.dataset.side = side;
  }
}
function faceConnections(scene, links) {
  const center = (node) => {
    const rect = node.getBoundingClientRect();
    return (rect.right + rect.left) / 2;
  };
  const board = $("pico-board");
  const middle = center(board);
  const peers = new Map();
  for (const [a, b] of links) {
    peers.set(a, b);
    peers.set(b, a);
  }
  for (const part of scene.parts) {
    if (part.hidden || part === board) continue;
    const component = componentFor(part);
    const x = center(part);
    const toward = (position) => (position > x ? right : left);
    const side = toward(middle);
    if (part.dataset.side !== side) part.dataset.side = side;
    const banks = new Map([
      [left, []],
      [right, []],
    ]);
    for (const pin of part.querySelectorAll(".terminal")) {
      const neighbor = peers.get(pin)?.closest(".part");
      const destination = neighbor ? center(neighbor) : middle;
      let facing = Math.abs(x - destination) < 1 ? side : toward(destination);
      if (!peers.has(pin) && (component?.inline || component?.oppositeTerminals)) {
        const trunk = pin.hasAttribute("data-through") && !pin.previousElementSibling?.hasAttribute("data-through");
        facing = pin.dataset.port || trunk ? left : right;
      }
      banks.get(facing).push(pin);
    }
    for (const [side, bank] of banks) {
      if (scene.diagram.grid && component === components.fan) {
        const lead = (type) => bank.findIndex((pin) => (pin.dataset.kind ?? scene.power.powerType(pin)) === type);
        const pos = lead(rail.external),
          neg = lead(rail.negative);
        if (neg !== -1 && neg < pos) [bank[neg], bank[pos]] = [bank[pos], bank[neg]];
      }
      positionBank(side, bank);
    }
  }
}

function endpoint(button, { left: x0, top: y0 }) {
  const left = !!button.closest('#left-pins, .terminal[data-side="left"]');
  const rect = button.getBoundingClientRect();
  const x = (left ? rect.left : rect.right) - x0;
  const y = (rect.bottom + rect.top) / 2 - y0;
  return { x, y, left };
}

function pathFor(svg, shape, css) {
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", shape);
  path.setAttribute("class", css);
  return path;
}

function spliceTarget(scene, svg, shape, start, signal, path) {
  const hit = pathFor(svg, shape, "hit");
  hit.setAttribute("tabindex", "0");
  hit.setAttribute("role", "button");
  hit.setAttribute("aria-label", "Splice " + start.getAttribute("aria-label"));
  hit.dataset.splice = signal;
  hit.onclick = ({ clientX: x, clientY: y }) => scene.menu.open(start, { x, y });
  hit.onkeydown = (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    const middle = path.getPointAtLength(path.getTotalLength() / 2);
    scene.menu.open(start, middle.matrixTransform(path.getScreenCTM()));
  };
  return hit;
}

export function wireView(scene, activity) {
  const { canvas, power, viewport } = scene;
  const svg = $("wire-traces");
  return () => {
    svg.replaceChildren();
    if (!canvas.offsetWidth || !scene.selection || !scene.diagram) return;
    const { wiring, editable } = scene.selection;
    const links = scene.links();
    faceConnections(scene, links);
    viewport.sizeDrawing(svg);
    const origin = svg.getBoundingClientRect();
    svg.setAttribute("viewBox", [0, 0, origin.width, origin.height].join(" "));
    const scale = origin.width / parseFloat(getComputedStyle(svg).width);
    const step = scale * parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch"));
    const obstacles = [...scene.parts, canvas.querySelector(".usb-port")].flatMap((part) =>
      part.offsetWidth ? [part.getBoundingClientRect()] : [],
    );
    const route = wireGrid(origin, step, obstacles, !!scene.diagram.grid);
    const drawing = (pin, to) => route(endpoint(pin, origin), to);
    const flowing = power.powerFlow();
    const nodes = [];
    for (const [start, end, signal, spliceable = true] of links) {
      const shape = drawing(start, endpoint(end, origin));
      const terminal = terminalFor(signal);
      const path = pathFor(svg, shape, (terminal?.group ?? "power") + "-wire");
      path.dataset.wire = signal;
      const source = terminal ?? terminalFor(start.dataset.kind);
      if (source) activity.bind(path, source.signal, terminal ? terminal.assigned(wiring) : power.gpioFor(start));
      const kind = power.powerType(start);
      if (start.dataset.port && kind === rail.negative) path.dataset.return = "";
      if (spliceable && !scene.choice && editable) nodes.push(spliceTarget(scene, svg, shape, start, signal, path));
      nodes.push(path);
      if (!flowing.has(start)) continue;
      const pulse = pathFor(svg, shape, "flow");
      pulse.setAttribute("aria-hidden", "true");
      pulse.dataset.direction = kind === ground || kind === rail.negative ? "return" : "supply";
      nodes.push(pulse);
    }
    if (scene.drag?.point) {
      const preview = pathFor(svg, drawing(scene.drag.start, scene.drag.point), "preview");
      preview.dataset.wire = "";
      nodes.push(preview);
    }
    svg.append(...nodes);
    activity.paint();
    for (const animation of svg.getAnimations({ subtree: true })) animation.startTime = 0;
  };
}
