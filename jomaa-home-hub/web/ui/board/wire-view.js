import { $, ground } from "./dom.js";
import { wireGrid } from "./wire-grid.js";
import { terminalFor } from "/debug/wiring-draft.js";
import { components, componentFor, rail } from "/manage/circuit.js";
const left = { attribute: "left" },
  right = { attribute: "right" };

function positionBank(side, buttons) {
  const middle = (buttons.length - 1) / 2;
  buttons.forEach((pin, index) => {
    const row = String(index - middle);
    if (pin.style.getPropertyValue("--row") !== row) pin.style.setProperty("--row", row);
    if (pin.dataset.side !== side.attribute) pin.dataset.side = side.attribute;
  });
}

function faceConnections(scene, links) {
  const center = (node) => {
    const { left, right } = node.getBoundingClientRect();
    return (left + right) / 2;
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
    const facing = (position) => (position > x ? right : left);
    const side = facing(middle);
    if (part.dataset.side !== side.attribute) part.dataset.side = side.attribute;
    const banks = Map.groupBy(part.querySelectorAll(".terminal"), (pin) => {
      if (!peers.has(pin) && (component?.inline || component?.oppositeTerminals)) {
        const first = pin.hasAttribute("data-through") && !pin.previousElementSibling?.hasAttribute("data-through");
        return pin.dataset.port || first ? left : right;
      }
      const other = peers.get(pin)?.closest(".part");
      if (!other) return side;
      const destination = center(other);
      return Math.abs(x - destination) < 1 ? side : facing(destination);
    });
    for (const [direction, bank] of banks) {
      if (scene.diagram.grid && component === components.fan) {
        const lead = (type) => bank.findIndex((pin) => (pin.dataset.kind ?? scene.power.powerType(pin)) === type);
        const pos = lead(rail.external),
          neg = lead(rail.negative);
        if (neg !== -1 && neg < pos) [bank[neg], bank[pos]] = [bank[pos], bank[neg]];
      }
      positionBank(direction, bank);
    }
  }
}

function allowSplice(hit, menu, contact, signal) {
  hit.tabIndex = 0;
  hit.setAttribute("role", "button");
  hit.setAttribute("aria-label", "Splice " + contact.ariaLabel);
  hit.dataset.splice = signal;
  hit.onclick = (event) => menu.open(contact, { x: event.clientX, y: event.clientY });
  hit.onkeydown = (event) => {
    if (!["Enter", " "].includes(event.key)) return;
    event.preventDefault();
    const middle = hit.getPointAtLength(hit.getTotalLength() / 2);
    menu.open(contact, middle.matrixTransform(hit.getScreenCTM()));
  };
}

function drawing(svg, scene) {
  const { origin, step, obstacles } = scene.viewport.sizeDrawing(svg);
  const route = wireGrid(origin, step, obstacles, !!scene.diagram.grid);
  svg.setAttribute("viewBox", `0 0 ${origin.width} ${origin.height}`);
  function endpoint(button) {
    const frame = button.getBoundingClientRect();
    const left = !!button.closest('#left-pins,.terminal[data-side="left"]');
    return { left, x: (left ? frame.left : frame.right) - origin.left, y: frame.top + frame.height / 2 - origin.top };
  }
  const layer = document.createDocumentFragment();
  function path(shape, style) {
    const line = document.createElementNS(svg.namespaceURI, "path");
    line.setAttribute("d", shape);
    line.setAttribute("class", style);
    layer.append(line);
    return line;
  }
  return { path, endpoint, route, layer };
}

export function wireView(scene, activity) {
  const svg = $("wire-traces");
  return () => {
    svg.replaceChildren();
    const { selection, diagram, power, drag } = scene;
    if (!selection || !diagram || !scene.canvas.offsetWidth) return;
    const links = scene.links();
    faceConnections(scene, links);
    const { route, endpoint, path, layer } = drawing(svg, scene);
    const live = power.powerFlow();
    for (const [a, b, signal, splice = true] of links) {
      const shape = route(endpoint(a), endpoint(b));
      if (splice && selection.editable && !scene.choice) allowSplice(path(shape, "hit"), scene.menu, a, signal);
      const terminal = terminalFor(signal);
      const wire = path(shape, (terminal?.group ?? "power") + "-wire");
      wire.dataset.wire = signal;
      const kind = power.powerType(a);
      if (a.dataset.port && kind === rail.negative) wire.dataset.return = "";
      const source = terminal ?? terminalFor(a.dataset.kind);
      if (source) {
        const gpio = terminal ? terminal.assigned(selection.wiring) : power.gpioFor(a);
        activity.bind(wire, source.signal, gpio);
      }
      if (live.has(a)) {
        const flow = path(shape, "flow");
        flow.setAttribute("aria-hidden", "true");
        flow.dataset.direction = [ground, rail.negative].includes(kind) ? "return" : "supply";
      }
    }
    if (drag?.point) path(route(endpoint(drag.start), drag.point), "preview").dataset.wire = "";
    svg.append(layer);
    activity.paint();
    svg.getAnimations({ subtree: true }).forEach((animation) => {
      animation.startTime = 0;
    });
  };
}
