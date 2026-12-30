import { $ } from "./dom.js";
import {
  buildBody,
  makePart,
  ratings,
  readSettings,
  editableSetting,
  writeSettings,
  components,
  addPartButton,
  picoParts,
  partIcon,
} from "/manage/circuit.js";
import { terminalFor } from "/debug/wiring-draft.js";
import { connectionsFor } from "./connections.js";
import { Diagram } from "./diagram.js";
import { createViewport } from "./viewport.js";
import { wireView } from "./wire-view.js";
import { spliceMenu } from "./splice-menu.js";
import { createPins, renderTerminals } from "./terminal-view.js";
import { updateReadings } from "./power.js";
import { bindGestures } from "./gestures.js";

const nodes = (root, selector) => Array.from(root.querySelectorAll(selector));
const portsOf = (part) => nodes(part, "[data-port]").map((node) => node.dataset.port);
const groupPorts = (group) => portsOf($(group + "-fields"));

function buildPalette(add) {
  ratings($("fan-fields"), "Rated", "Draw");
  for (const [kind, spec] of Object.entries(picoParts)) {
    buildBody($(kind + "-fields"), spec.name);
    $("add-" + kind).replaceChildren(partIcon(kind), spec.paletteName ?? spec.name);
  }
  for (const [kind, spec] of Object.entries(components)) {
    if (spec.inline) continue;
    const button = addPartButton(kind, spec.paletteName ?? spec.name, () => add(kind));
    button.dataset.add = kind;
    $("palette").append(button);
  }
}

export class BoardCanvas {
  canvas = $("canvas");
  pins = new Map();
  motorSpeeds = new WeakMap();
  diagram = null;
  choice = null;
  drag = null;
  #session;
  #callbacks;
  #key;
  #resize = new ResizeObserver(() => {
    if (this.diagram) this.redraw();
  });

  constructor(session, activity, callbacks) {
    this.#session = session;
    this.#callbacks = callbacks;
    this.viewport = createViewport(this);
    this.power = connectionsFor(this);
    this.menu = spliceMenu(this);
    this.draw = wireView(this, activity);
    buildPalette((kind) => this.add(kind));
    this.signalButtons = nodes(this.canvas, "[data-signal]").map((button) => {
      const terminal = terminalFor(button.dataset.signal);
      if (!terminal) throw new Error("Unknown Pico terminal");
      return { button, terminal };
    });
    this.index();
    this.#resize.observe(this.canvas);
    for (const part of this.parts) this.#track(part);
    bindGestures(this);
    this.canvas.addEventListener("input", ({ target }) => {
      if (!this.diagram || !editableSetting(target, this.selection.shared)) return;
      const part = target.closest(".part");
      this.diagram.settings[part.id] = readSettings(part);
      this.save();
      this.readings();
      this.draw();
    });
  }

  get selection() {
    return this.#session.selection;
  }
  #track(part) {
    this.#resize.observe(part);
    this.viewport.bindMovement(part);
  }
  index() {
    this.parts = nodes(this.canvas, "#pico-board,.part");
    this.ports = nodes(this.canvas, "[data-port]");
    this.sources = new Map(nodes(this.canvas, "[data-source]").map((node) => [node.dataset.source, node]));
  }
  #mount(item) {
    if (!this.diagram.add(item)) return;
    const { oled } = this.selection.catalog.simulation;
    const node = makePart(item, (part) => this.remove(part), oled);
    $("extensions").append(node);
    this.#track(node);
    return node;
  }
  add(kind, splice) {
    if (!this.selection?.editable) return;
    const part = this.#mount({ id: "part-" + crypto.randomUUID(), kind, ...splice?.connection });
    if (!part) return;
    this.index();
    if (splice) {
      splice.connect(part);
      this.viewport.positionParts();
      this.viewport.placeSplice(part, splice.point);
      this.release();
    }
    this.save();
    this.render();
    if (!splice) part.querySelector(".grip").focus({ preventScroll: true });
    part.scrollIntoView({ block: splice ? "nearest" : "center", inline: "nearest" });
  }

  remove(part) {
    if (!this.selection?.editable || !this.parts.includes(part)) return;
    const { powerTarget, sourceKey, connectedPort } = this.power;
    const outputs = nodes(part, "[data-source]");
    const through = part.dataset.rail && !part.dataset.trunk && outputs[0];
    const destination = through && connectedPort(through);
    const original = destination && powerTarget(part.querySelector("[data-port]"));
    this.diagram.remove(part.id, new Set(portsOf(part)), new Set(outputs.map(sourceKey)));
    if (original) this.diagram.connect(destination.dataset.port, sourceKey(original));
    this.#resize.unobserve(part);
    part.remove();
    this.index();
    this.save();
    this.cancelWire();
  }
  release() {
    this.menu.close();
    this.drag = this.choice = null;
  }
  cancelWire() {
    this.release();
    this.render();
  }
  clear() {
    this.release();
    this.#key = this.diagram = null;
    this.viewport.reset();
    const container = $("extensions");
    for (const part of container.children) this.#resize.unobserve(part);
    container.replaceChildren();
  }
  load(example) {
    const board = this.selection;
    const { storage } = this.#session;
    const key = storage.drawingKey(board.key, board.virtualDrawing);
    if (key === this.#key && !example) return;
    this.clear();
    this.#key = key;
    const saved = example ?? storage.load(key);
    board.restoreSimulation(saved?.wiring);
    if (!this.pins.size) createPins(this, board.catalog);
    this.diagram = new Diagram(saved);
    this.viewport.setZoom(saved?.zoom);
    if (Array.isArray(saved?.items)) for (const item of saved.items) if (!$(item?.id)) this.#mount(item);
    this.index();
    this.power.restore(saved?.power);
    for (const part of this.parts) {
      const { id } = part;
      writeSettings(part, saved?.settings?.[id]);
      this.diagram.settings[id] = readSettings(part);
      const point = saved?.positions?.[id];
      if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) this.diagram.positions[id] = point;
    }
  }
  save() {
    if (this.diagram && this.selection && !this.selection.shared)
      this.#session.storage.save(this.#key, this.diagram.snapshot(this.selection, groupPorts));
  }
  stopPreview() {
    const { selection, diagram } = this;
    if (!selection.virtualDrawing) diagram.power = diagram.physicalPower(selection, groupPorts);
    diagram.resetButton();
    diagram.resetSwitch();
    selection.stopSimulation();
  }
  changed() {
    if (!Number.isInteger(this.selection.wiring.encoder.sw)) this.diagram.resetSwitch();
    this.selection.edited();
    this.#callbacks.render();
  }
  readings() {
    const { powerTarget, gpioFor, showSupplyWarning } = this.power;
    updateReadings(this.parts, powerTarget, gpioFor, this.selection.catalog.simulation.referenceVolts);
    showSupplyWarning();
    if (this.selection.virtual) this.#callbacks.simulate();
  }
  render() {
    if (!this.selection || $("diagram-cell").hidden) return;
    this.load();
    renderTerminals(this);
    this.redraw();
  }
  redraw() {
    this.viewport.positionParts();
    this.draw();
  }
  links() {
    const links = [];
    for (const { button, terminal } of this.signalButtons) {
      const pin = this.pins.get(terminal.assigned(this.selection.wiring));
      if (!pin || !button.offsetWidth) continue;
      const { signal } = terminal;
      const splice = this.parts.find((node) => node.dataset.trunk === signal);
      if (splice) {
        const [input, output] = splice.querySelectorAll("[data-through]");
        links.push([input, pin, signal, false], [button, output, signal, false]);
      } else links.push([button, pin, signal]);
    }
    for (const port of this.ports) {
      const source = this.power.powerTarget(port);
      if (source?.offsetWidth) links.push([port, source, port.dataset.port]);
    }
    return links;
  }
}
