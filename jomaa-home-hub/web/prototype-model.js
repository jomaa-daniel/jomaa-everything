import { ground, sensorSupply, vsysPin } from "./ui/board/dom.js";

export const top = "top",
  bottom = "bottom";
export const hole = (x, y) => ({ x, y });
export const pin = (part, terminal) => ({ part, terminal });
export const contact = (edge, number) => ({ edge, number });
export const onBoard = (part) => Object.hasOwn(part, "x") || Object.hasOwn(part, "y") || Object.hasOwn(part, "turns");

export function pointKey(point) {
  if (Object.hasOwn(point, "part")) return JSON.stringify(pin(point.part, point.terminal));
  if (Object.hasOwn(point, "edge")) return JSON.stringify(contact(point.edge, point.number));
  return JSON.stringify(hole(point.x, point.y));
}

const signal = (label, color, voltage = false) => ({ label, color, voltage });
const fixed = {
  input: signal("Buck input +", "#ffaf72", true),
  ground: signal("Common ground", "#d0d9d9", true),
  five: signal("5 V to VSYS", "#f6a1b6", true),
  sensorPower: signal("3V3", "#fdcf88", true),
  fanPower: signal("Fan +12 V", "#ec885e", true),
  sda: signal("I²C SDA", "#5cdee9"),
  scl: signal("I²C SCL", "#80b7fe"),
  pwm: signal("Shared PWM", "#cfadff"),
  clock: signal("Encoder CLK", "#faa96b"),
  data: signal("Encoder DT", "#8eb2d9"),
  strip: signal("LED data", "#d6a1fe"),
  analog: signal("Analog", "#e3bbff"),
  encoderSwitch: signal("Encoder switch", "#e6f291"),
};
export const net = Object.freeze(Object.fromEntries(Object.keys(fixed).map((key) => [key, key])));
export const hasWireVoltage = (id) => Object.hasOwn(fixed, id) && fixed[id].voltage;

// A fan uses four adjacent connector pads and one pull-up on its tach lead.
function fans({ tachGpios }) {
  const colors = ["#7ee5a9", "#c5e77a", "#51d5b9"];
  return tachGpios.map((gpio, index) => {
    const number = index + 1;
    const pad = (offset) => contact(bottom, index * 4 + offset);
    return {
      number,
      gpio,
      color: colors[index],
      tach: "tach" + number,
      common: pad(1),
      power: pad(2),
      feedback: pad(3),
      drive: pad(4),
    };
  });
}
export function signals({ starter }) {
  const nets = {};
  for (const [key, { label, color }] of Object.entries(fixed)) nets[key] = { label, color };
  for (const fan of fans(starter)) nets[fan.tach] = signal("Tach " + fan.number, fan.color);
  return nets;
}
export function contactLabels({ starter }) {
  const labels = new Map();
  const label = (point, signal, label) => labels.set(pointKey(point), { signal, label });
  const [power, negative] = starter.inputContacts;
  const [fanSupply, fanGround] = starter.fanSupplyContacts;
  label(contact(top, power), net.input, "VIN +");
  label(contact(top, negative), net.ground, "VIN GND");
  label(contact(top, fanSupply), net.fanPower, "FAN +12 V");
  label(contact(top, fanGround), net.ground, "FAN GND");
  for (const fan of fans(starter)) {
    const name = "Fan " + fan.number + " ";
    label(fan.common, net.ground, name + "GND");
    label(fan.power, net.fanPower, name + "+12 V");
    label(fan.feedback, fan.tach, name + "TACH");
    label(fan.drive, net.pwm, name + "PWM");
  }
  return labels;
}

export function starterDrawing({ starter, footprints }, header) {
  const parts = [],
    wires = [];
  const types = new Map(Object.entries(footprints).map(([key, spec]) => [spec, key]));
  function mount(spec, [x, y, turns = 0], suffix = "") {
    const type = types.get(spec);
    const id = type + suffix;
    parts.push({ type, id, x, y, turns });
    return Object.fromEntries((spec.pins ?? []).map((pad) => [pad.id, pin(id, pad.id)]));
  }
  mount(footprints.pico, starter.pico);
  const buck = mount(footprints.buck, starter.buck);
  const sensor = mount(footprints.sensor, starter.sensor);
  const headerAt = (index) => pin(types.get(footprints.pico), index + 1);
  const gpio = (value) => headerAt(header.indexOf(value));
  const common = gpio(ground),
    other = headerAt(header.lastIndexOf(ground)),
    supply = gpio(sensorSupply);
  const contacts = (numbers) => numbers.map((number) => contact(top, number));
  const [input, negative] = contacts(starter.inputContacts);
  const [fanSupply, fanGround] = contacts(starter.fanSupplyContacts);
  const junction = hole(...starter.pwmJunction);
  function chain(signal, ...pads) {
    for (let i = 1; i < pads.length; i++)
      wires.push({ id: String(wires.length + 1), signal, from: pads[i - 1], to: pads[i] });
  }
  chain(net.input, input, buck.input);
  chain(net.ground, negative, buck.inputGround, buck.outputGround, common);
  chain(net.five, buck.output, gpio(vsysPin));
  chain(net.ground, common, other, fanGround);
  chain(net.ground, other, sensor.ground);
  chain(net.sensorPower, supply, sensor.power);
  const [data, clock] = starter.sensorGpios;
  chain(net.sda, gpio(data), sensor.sda);
  chain(net.scl, gpio(clock), sensor.scl);
  chain(net.pwm, gpio(starter.pwmGpio), junction);
  for (const [i, fan] of fans(starter).entries()) {
    const resistor = mount(footprints.pullUp, starter.pullUps[i], fan.number);
    chain(net.ground, fanGround, fan.common);
    chain(net.fanPower, fanSupply, fan.power);
    chain(net.pwm, junction, fan.drive);
    chain(fan.tach, gpio(fan.gpio), resistor.signal, fan.feedback);
    chain(net.sensorPower, supply, resistor.power);
  }
  return { parts, wires };
}

export function footprints({ footprints, externalDevices }, header, catalog) {
  const library = {};
  for (const group of [footprints, externalDevices]) {
    for (const [type, spec] of Object.entries(group)) {
      const mountable = group === footprints;
      library[type] = { ...spec, mountable, rotationStep: 1, label: spec.label ?? catalog[type].name };
    }
  }
  const pico = library.pico;
  pico.rotationStep = 2;
  pico.pins = header.map((contact, i) => {
    const left = i < pico.height;
    return {
      id: i + 1,
      label: Number.isInteger(contact) ? "GP" + contact : contact,
      x: left ? 0 : pico.width - 1,
      y: left ? i : header.length - i - 1,
    };
  });
  return library;
}

const dimensions = (width, height, turns) => (turns % 2 ? { width: height, height: width } : { width, height });
export function footprintSize(part, library) {
  const { width, height } = library[part.type];
  return dimensions(width, height, part.turns);
}

// Offsets are measured in grid intervals from the footprint's centre.
function project(part, library, dx, dy) {
  const { width, height } = footprintSize(part, library);
  for (let i = 0; i < part.turns; i++) [dx, dy] = [-dy, dx];
  return hole(part.x + (width - 1) / 2 + dx, part.y + (height - 1) / 2 + dy);
}
export function terminalPosition(part, terminal, library) {
  const { width, height } = library[part.type];
  return project(part, library, terminal.x - (width - 1) / 2, terminal.y - (height - 1) / 2);
}
export function footprintBody(part, library, pitch) {
  const spec = library[part.type];
  const [dx, dy] = spec.bodyCenterOffsetMillimeters ?? [0, 0];
  const center = project(part, library, dx / pitch, dy / pitch);
  const [w, h] = spec.bodyMillimeters?.map((length) => length / pitch) ?? [spec.width - 0.06, spec.height - 0.06];
  const { width, height } = dimensions(w, h, part.turns);
  return { x: center.x - width / 2, y: center.y - height / 2, width, height };
}

function inside(value, count) {
  return Number.isInteger(value) && value >= 0 && value < count;
}
function known(key, entries) {
  return typeof key === "string" && Object.hasOwn(entries, key);
}
const overlapMessage = "Parts overlap or extend beyond the holes.";
export function fits(part, parts, { grid }, library) {
  const { width, height } = footprintSize(part, library);
  if (
    !library[part.type].mountable ||
    !inside(part.x, grid.columns - width + 1) ||
    !inside(part.y, grid.rows - height + 1)
  )
    return false;
  const body = footprintBody(part, library, grid.pitchMillimeters);
  for (const other of parts) {
    if (other.id === part.id || !onBoard(other)) continue;
    const box = footprintBody(other, library, grid.pitchMillimeters);
    const horizontal = box.x < body.x + body.width && body.x < box.x + box.width;
    const vertical = box.y < body.y + body.height && body.y < box.y + box.height;
    if (horizontal && vertical) return false;
  }
  return true;
}

function unique(item, table) {
  return typeof item?.id === "string" && item.id.length > 0 && !table.has(item.id);
}

function indexParts(items, config, library) {
  const { grid } = config;
  const parts = new Map(),
    pads = [];
  const address = ({ x, y }) => y * grid.columns + x;
  const at = (point) => pads[address(point)];
  const inGrid = ({ x, y }) => inside(x, grid.columns) && inside(y, grid.rows);
  const invalid = "A part has an invalid footprint or position.";
  function mount(part) {
    const spec = library[part.type];
    if (!spec.mountable || !inside(part.turns, 4) || !inGrid(part)) throw new Error(invalid);
    if (!fits(part, parts.values(), config, library)) throw new Error(overlapMessage);
    const { width, height } = footprintSize(part, library);
    const first = address(part);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pads[first + y * grid.columns + x] ??= { part };
    for (const terminal of spec.pins) {
      const index = address(terminalPosition(part, terminal, library));
      if (!pads[index]?.terminal) pads[index] = { part, terminal };
    }
  }
  for (const part of items) {
    if (!unique(part, parts) || !known(part.type, library)) throw new Error(invalid);
    if (onBoard(part)) mount(part);
    parts.set(part.id, part);
  }
  function valid(point) {
    if (!point || typeof point !== "object" || Object.keys(point).length !== 2) return false;
    if (Object.hasOwn(point, "edge"))
      return (
        [top, bottom].includes(point.edge) &&
        Number.isInteger(point.number) &&
        point.number >= 1 &&
        point.number <= grid.contactsPerEdge
      );
    if (Object.hasOwn(point, "part")) {
      const owner = parts.get(point.part);
      return owner && library[owner.type].pins.some((pin) => pin.id === point.terminal);
    }
    return inGrid(point) && !at(point)?.terminal;
  }
  return { parts, at, valid };
}

function validProperties({ label, color, voltage, signal }) {
  if (label !== undefined && typeof label !== "string") return false;
  if (color !== undefined && (typeof color !== "string" || !/^#[A-Fa-f0-9]{6}$/.test(color))) return false;
  return voltage === undefined || (Number.isFinite(voltage) && hasWireVoltage(signal));
}

function indexWires(wires, nets, valid) {
  const ids = new Set(),
    links = new Map();
  function connect(a, b, signal) {
    const link = links.get(a) ?? { signal, peers: new Set() };
    if (link.signal !== signal) throw new Error("Different signals share a solder pad.");
    if (link.peers.has(b)) throw new Error("Those pads are already connected.");
    link.peers.add(b);
    links.set(a, link);
  }
  const invalid = "A jumper has an invalid pad or signal.";
  for (const wire of wires) {
    if (!unique(wire, ids) || !known(wire.signal, nets) || !valid(wire.from) || !valid(wire.to))
      throw new Error(invalid);
    const from = pointKey(wire.from),
      to = pointKey(wire.to);
    if (from === to) throw new Error(invalid);
    if (!validProperties(wire)) throw new Error("A jumper has invalid wire properties.");
    ids.add(wire.id);
    connect(from, to, wire.signal);
    connect(to, from, wire.signal);
  }
  return links;
}

function indexDrawing(drawing, config, library, nets) {
  if (!Array.isArray(drawing?.parts) || !Array.isArray(drawing.wires))
    throw new Error("Choose a prototype board file.");
  const { parts, at, valid } = indexParts(drawing.parts, config, library);
  const links = indexWires(drawing.wires, nets, valid);
  return { drawing, parts, links, at };
}

export function validateDrawing(drawing, config, library, nets) {
  return indexDrawing(drawing, config, library, nets).drawing;
}

export class PrototypeBoard {
  #index;
  constructor(config, header, catalog) {
    this.library = footprints(config, header, catalog);
    this.nets = signals(config);
    this.labels = contactLabels(config);
    this.config = config;
    this.header = header;
    this.reset();
  }
  replace(drawing) {
    this.#index = indexDrawing(drawing, this.config, this.library, this.nets);
  }
  reset() {
    this.replace(starterDrawing(this.config, this.header));
  }
  clear() {
    this.replace({ parts: [], wires: [] });
  }
  get first() {
    return this.drawing.parts[0]?.id ?? null;
  }
  get drawing() {
    return this.#index.drawing;
  }
  atHole(point) {
    return this.#index.at(point);
  }
  signalAt(point) {
    return this.#index.links.get(pointKey(point))?.signal;
  }
  part(id) {
    return this.#index.parts.get(id);
  }

  #setPart(part, next) {
    const { parts, wires } = this.drawing;
    const index = parts.indexOf(part);
    if (index < 0) throw new Error("This part has changed. Select it again.");
    this.replace({ parts: parts.with(index, next), wires });
  }
  unmount(part) {
    this.#setPart(part, { type: part.type, id: part.id });
  }
  rotate(part) {
    const step = this.library[part.type].rotationStep;
    this.#setPart(part, { ...part, turns: (part.turns + step) % 4 });
  }
  remove(id) {
    const parts = this.drawing.parts.filter((part) => part.id !== id);
    const wires = this.drawing.wires.filter((wire) => wire.from.part !== id && wire.to.part !== id);
    this.replace({ parts, wires });
  }
  placement(part, locate) {
    for (const turns of onBoard(part) ? [part.turns] : [0, 1, 2, 3]) {
      const { x, y } = locate(turns);
      const candidate = { ...part, x, y, turns };
      if (fits(candidate, this.drawing.parts, this.config, this.library)) return candidate;
    }
  }
  position(part, locate) {
    const next = this.placement(part, locate);
    if (!next) throw new Error(overlapMessage);
    this.#setPart(part, next);
  }
  add(type, external) {
    if (!known(type, this.library)) throw new Error("Unknown footprint.");
    const item = { type, id: crypto.randomUUID() };
    const { parts, wires } = this.drawing;
    const shape = this.library[type];
    let next = item;
    if (!external && shape.mountable) {
      const { columns, rows } = this.config.grid;
      next = undefined;
      for (let y = 0; y < rows && !next; y++)
        for (let x = 0; x < columns && !next; x++) {
          const spot = this.placement(item, () => hole(x, y));
          if (spot && !shape.pins.some((pin) => this.signalAt(terminalPosition(spot, pin, this.library)))) next = spot;
        }
      if (!next) throw new Error("There is no open area for this footprint.");
    }
    this.replace({ parts: parts.concat(next), wires });
    return item.id;
  }
  connect(from, to, selected) {
    const signal = this.signalAt(from) ?? this.signalAt(to) ?? selected;
    const wire = { id: crypto.randomUUID(), from, to, signal };
    this.replace({ ...this.drawing, wires: this.drawing.wires.concat(wire) });
    return signal;
  }
  removeWire(id) {
    this.replace({ ...this.drawing, wires: this.drawing.wires.filter((item) => item.id !== id) });
  }
  editWire(id, { label, color, voltage }) {
    const { wires } = this.drawing;
    const index = wires.findIndex((item) => item.id === id);
    if (index < 0) return;
    const { signal, from, to } = wires[index];
    const next = { id, signal, from, to };
    if (label.trim()) next.label = label.trim();
    if (color !== this.nets[signal].color) next.color = color;
    if (voltage !== undefined) next.voltage = voltage;
    this.replace({ ...this.drawing, wires: wires.with(index, next) });
  }
}
