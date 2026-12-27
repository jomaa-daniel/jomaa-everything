import { $, ground } from "./dom.js";
import { wireGrid } from "./wire-grid.js";
import { terminalFor } from "/debug/wiring-draft.js";
export function wireView(scene, activity) {
  const {
    canvas,
    power: { powerType, gpioFor },
  } = scene;
  function faceConnections(links) {
    const center = (part) => {
      const box = part.getBoundingClientRect();
      return box.left + box.width / 2;
    };
    const pico = center($("pico-board"));
    const peers = new Map();
    for (const [a, b] of links) {
      peers.set(a, b);
      peers.set(b, a);
    }
    for (const part of scene.parts) {
      if (part === $("pico-board") || part.hidden) continue;
      const x = center(part);
      const side = x < pico ? "right" : "left";
      if (part.dataset.side !== side) part.dataset.side = side;
      const banks = { left: [], right: [] };
      for (const terminal of part.querySelectorAll(".terminal")) {
        const peer = peers.get(terminal)?.closest(".part");
        const other = peer ? center(peer) : pico;
        let facing = Math.abs(other - x) < 1 ? side : x < other ? "right" : "left";
        if (
          !peer &&
          !peers.has(terminal) &&
          (part.dataset.rail || ["switch", "buck", "boost"].includes(part.dataset.kind))
        ) {
          facing =
            terminal.dataset.port ||
            (terminal.matches("[data-through]") && !terminal.previousElementSibling.matches("[data-through]"))
              ? "left"
              : "right";
        }
        banks[facing].push(terminal);
      }
      for (const [facing, bank] of Object.entries(banks)) {
        if (scene.diagram.grid && part.dataset.kind === "fan") {
          const supply = bank.findIndex((terminal) => (terminal.dataset.kind ?? powerType(terminal)) === "external");
          const back = bank.findIndex((terminal) => (terminal.dataset.kind ?? powerType(terminal)) === "return");
          if (back >= 0 && supply > back) [bank[back], bank[supply]] = [bank[supply], bank[back]];
        }
        bank.forEach((terminal, i) => {
          if (terminal.dataset.side !== facing) terminal.dataset.side = facing;
          const row = String(i - (bank.length - 1) / 2);
          if (terminal.style.getPropertyValue("--row") !== row) terminal.style.setProperty("--row", row);
        });
      }
    }
  }

  function endpoint(button, origin) {
    const box = button.getBoundingClientRect();
    const left = Boolean(button.closest('#left-pins, .terminal[data-side="left"]'));
    return {
      x: (left ? box.left : box.right) - origin.left,
      y: box.top + box.height / 2 - origin.top,
      left,
    };
  }

  // Each cell is a background dot. Wires share the grid and prefer unused tracks.
  function drawWires() {
    const svg = $("wire-traces");
    svg.replaceChildren();
    if (!scene.selection || !scene.diagram || !canvas.offsetWidth) return;
    const { wiring, editable } = scene.selection;
    const { choice, drag } = scene;
    const links = scene.links();
    faceConnections(links);
    scene.viewport.sizeDrawing(svg);
    const origin = svg.getBoundingClientRect();
    svg.setAttribute("viewBox", `0 0 ${origin.width} ${origin.height}`);
    const scale = origin.width / parseFloat(getComputedStyle(svg).width);
    const pitch = parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch")) * scale;
    const obstacles = [...scene.parts, canvas.querySelector(".usb-port")]
      .filter((part) => part.offsetWidth)
      .map((part) => part.getBoundingClientRect());
    const route = wireGrid(origin, pitch, obstacles, Boolean(scene.diagram.grid));
    const flowing = scene.power.powerFlow();
    function wire(start, end, signal, spliceable = true) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", route(endpoint(start, origin), end));
      path.dataset.wire = signal ?? "";
      const terminal = terminalFor(signal);
      const source = terminal ?? terminalFor(start.dataset.kind);
      if (signal && source) {
        activity.bind(path, source.signal, terminal ? terminal.assigned(wiring) : gpioFor(start));
      }
      if (start.dataset.port && powerType(start) === "return") path.dataset.return = "";
      path.setAttribute("class", signal ? (terminal?.group ?? "power") + "-wire" : "preview");
      if (spliceable && signal && !choice && editable) {
        const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
        hit.setAttribute("d", path.getAttribute("d"));
        hit.setAttribute("class", "hit");
        hit.setAttribute("tabindex", "0");
        hit.setAttribute("role", "button");
        hit.setAttribute("aria-label", "Splice " + start.getAttribute("aria-label"));
        hit.dataset.splice = signal;
        hit.onclick = (event) => scene.menu.open(start, { x: event.clientX, y: event.clientY });
        hit.onkeydown = (event) => {
          if (!["Enter", " "].includes(event.key)) return;
          event.preventDefault();
          const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
          scene.menu.open(start, point);
        };
        svg.append(hit);
      }
      svg.append(path);
      if (signal && flowing.has(start)) {
        const pulse = document.createElementNS(svg.namespaceURI, "path");
        pulse.setAttribute("d", path.getAttribute("d"));
        pulse.setAttribute("class", "flow");
        pulse.setAttribute("aria-hidden", "true");
        pulse.dataset.direction = [ground, "return"].includes(powerType(start)) ? "return" : "supply";
        svg.append(pulse);
      }
    }
    for (const [start, end, signal, spliceable] of links) wire(start, endpoint(end, origin), signal, spliceable);
    if (drag?.point) wire(drag.start, drag.point);
    activity.paint();
    // Redrawn paths share the document timeline across polling, zoom and drag.
    for (const animation of svg.getAnimations({ subtree: true })) animation.startTime = 0;
  }

  return drawWires;
}
