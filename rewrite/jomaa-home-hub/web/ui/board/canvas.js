import { $ } from "./dom.js";
import {
  buildBody,
  makePart,
  ratings,
  readSettings,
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

function groupPorts(group) {
  return [...$(group + "-fields").querySelectorAll("[data-port]")].map((port) => port.dataset.port);
}

export class BoardCanvas {
  #session;
  #selectionKey;
  #layout;
  #update;
  canvas = $("canvas");
  pins = new Map();
  sources = new Map();
  motorSpeeds = new WeakMap();
  diagram = null;
  choice = null;
  drag = null;
  constructor(session, activity, callbacks) {
    this.#session = session;
    this.#update = callbacks;
    this.power = connectionsFor(this, () => this.selection);
    this.viewport = createViewport(this);
    this.draw = wireView(this, activity);
    this.menu = spliceMenu(this);
    ratings($("fan-fields"), "Rated", "Draw");
    this.#palette();
    this.index();
    this.signalButtons = [...this.canvas.querySelectorAll("[data-signal]")].map((button) => {
      const terminal = terminalFor(button.dataset.signal);
      if (!terminal) throw new Error("Unknown Pico terminal");
      return { button, terminal };
    });
    this.#layout = new ResizeObserver(() => {
      if (!this.diagram) return;
      this.viewport.positionParts();
      this.draw();
    });
    this.#layout.observe(this.canvas);
    for (const part of this.parts) {
      this.viewport.bindMovement(part);
      this.#layout.observe(part);
    }
    bindGestures(this);
  }
  get selection() {
    return this.#session.selection;
  }
  #palette() {
    for (const [kind, { name, paletteName = name }] of Object.entries(picoParts)) {
      $("add-" + kind).replaceChildren(partIcon(kind), paletteName);
      buildBody($(kind + "-fields"), name);
    }
    for (const button of $("wire-menu").querySelectorAll("[data-mode]")) button.prepend(partIcon(button.dataset.mode));
    for (const [kind, spec] of Object.entries(components)) {
      if (spec.inline) continue;
      const add = addPartButton(kind, spec === components.fan ? "Extra fan" : spec.name, () => {
        if (!this.selection?.editable) return;
        const item = { kind, id: "part-" + crypto.randomUUID() };
        if (!this.diagram.add(item)) return;
        const part = this.insert(item);
        this.index();
        this.save();
        this.render();
        part.querySelector(".grip").focus({ preventScroll: true });
        part.scrollIntoView({ block: "center", inline: "nearest" });
      });
      add.dataset.add = kind;
      $("palette").append(add);
    }
    this.canvas.addEventListener("input", ({ target }) => {
      if (!target.dataset.setting || !this.diagram) return;
      if (this.selection.shared && !target.matches('[data-setting="closed"],[data-setting="volts"]')) return;
      const part = target.closest(".part");
      this.diagram.settings[part.id] = readSettings(part);
      this.save();
      this.readings();
      this.draw();
    });
  }
  readings() {
    const { powerTarget, gpioFor, showSupplyWarning } = this.power;
    updateReadings(this.parts, powerTarget, gpioFor, this.selection.catalog.simulation.referenceVolts);
    showSupplyWarning();
    if (this.selection.virtual) this.#update.simulate();
  }
  changed() {
    if (!Number.isInteger(this.selection.wiring.encoder.sw)) this.diagram.resetSwitch();
    this.selection.edited();
    this.#update.render();
  }
  release() {
    this.menu.close();
    this.choice = this.drag = null;
  }
  clear() {
    this.release();
    this.#selectionKey = null;
    this.diagram = null;
    this.viewport.reset();
  }
  cancelWire() {
    this.release();
    this.render();
  }
  index() {
    this.ports = [...this.canvas.querySelectorAll("[data-port]")];
    this.parts = [...this.canvas.querySelectorAll("#pico-board,.part")];
    this.sources.clear();
    for (const source of this.canvas.querySelectorAll("[data-source]")) this.sources.set(source.dataset.source, source);
  }
  insert(item) {
    const part = makePart(item, (part) => this.remove(part), this.selection.catalog.simulation.oled);
    $("extensions").append(part);
    this.viewport.bindMovement(part);
    this.#layout.observe(part);
    return part;
  }
  remove(part) {
    if (!this.selection.editable) return;
    const { connectedPort, powerTarget, sourceKey } = this.power;
    const incoming = part.querySelector("[data-port]");
    const through = part.querySelector('[data-source$="-out"]');
    const destination = through && connectedPort(through);
    const original = incoming && powerTarget(incoming);
    this.diagram.remove(
      part.id,
      new Set([...part.querySelectorAll("[data-port]")].map((port) => port.dataset.port)),
      new Set([...part.querySelectorAll("[data-source]")].map(sourceKey)),
    );
    if (part.dataset.rail && destination && original)
      this.diagram.connect(destination.dataset.port, sourceKey(original));
    this.#layout.unobserve(part);
    part.remove();
    this.index();
    this.save();
    this.cancelWire();
  }
  load(example) {
    const selection = this.selection;
    if (!this.pins.size) createPins(this, selection.catalog);
    const key = this.#session.storage.drawingKey(selection.key, selection.virtualDrawing);
    if (this.#selectionKey === key && !example) return;
    this.release();
    this.viewport.reset();
    this.#selectionKey = key;
    const saved = example ?? this.#session.storage.load(key);
    selection.restoreSimulation(saved?.wiring);
    for (const old of $("extensions").children) this.#layout.unobserve(old);
    $("extensions").replaceChildren();
    this.diagram = new Diagram(saved);
    this.viewport.setZoom(saved?.zoom);
    if (Array.isArray(saved?.items)) {
      for (const item of saved.items) if (!$(item?.id) && this.diagram.add(item)) this.insert(item);
    }
    this.index();
    for (const port of this.ports) {
      const target = this.power.lookupSource(saved?.power?.[port.dataset.port]);
      if (!target || !this.power.matchesPort(port, target)) continue;
      const source = this.power.sourceKey(target);
      if (!Object.values(this.diagram.power).includes(source)) this.diagram.connect(port.dataset.port, source);
    }
    for (const part of this.parts) {
      writeSettings(part, saved?.settings?.[part.id]);
      this.diagram.settings[part.id] = readSettings(part);
      const pos = saved?.positions?.[part.id];
      if (Number.isFinite(pos?.x) && Number.isFinite(pos?.y)) this.diagram.positions[part.id] = pos;
    }
  }
  save() {
    if (!this.diagram || !this.selection || this.selection.shared) return;
    this.#session.storage.save(this.#selectionKey, this.diagram.snapshot(this.selection, groupPorts));
  }
  stopPreview() {
    if (!this.selection.virtualDrawing) this.diagram.power = this.diagram.physicalPower(this.selection, groupPorts);
    this.diagram.resetButton();
    this.diagram.resetSwitch();
    this.selection.stopSimulation();
  }
  render() {
    if (!this.selection || $("diagram-cell").hidden) return;
    this.load();
    renderTerminals(this);
    this.viewport.positionParts();
    this.draw();
  }
  links() {
    const {
      signalButtons,
      pins,
      parts,
      ports,
      power: { powerTarget },
      selection: { wiring },
    } = this;
    const links = [];
    for (const { button: terminal, terminal: connection } of signalButtons) {
      const id = connection.signal;
      const pin = pins.get(connection.assigned(wiring));
      if (pin && terminal.offsetWidth) {
        const junction = parts.find((part) => part.dataset.trunk === id);
        if (junction) {
          const [input, output] = junction.querySelectorAll("[data-through]");
          links.push([terminal, output, id, false]);
          links.push([input, pin, id, false]);
        } else links.push([terminal, pin, id]);
      }
    }
    for (const port of ports) {
      const source = powerTarget(port);
      if (source && source.offsetWidth) links.push([port, source, port.dataset.port]);
    }
    return links;
  }
}
