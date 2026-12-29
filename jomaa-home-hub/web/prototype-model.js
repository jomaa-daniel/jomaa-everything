// The file format records pad coordinates, connector numbers or component terminals.
export const top = "top";
export const bottom = "bottom";
export const hole = (x, y) => ({ x, y });
export const contact = (edge, number) => ({ edge, number });
export const pin = (part, terminal) => ({ part, terminal });
export const onBoard = (part) => Object.hasOwn(part, "turns") || Object.hasOwn(part, "x") || Object.hasOwn(part, "y");

export function pointKey(point) {
  const { part, terminal, edge, number, x, y } = point;
  const address = Object.hasOwn(point, "part")
    ? { part, terminal }
    : Object.hasOwn(point, "edge")
      ? { edge, number }
      : { x, y };
  return JSON.stringify(address);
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

class FanConnector {
  constructor(index, gpio) {
    this.gpio = gpio;
    const number = index + 1;
    this.tach = "tach" + number;
    this.resistor = "pullUp" + number;
    const color = ["#7ee5a9", "#c5e77a", "#51d5b9"][index];
    this.reading = signal("Tach " + number, color);
    const pad = (offset, label, signal) => ({
      point: contact(bottom, 4 * index + offset),
      label: "Fan " + number + " " + label,
      signal,
    });
    this.ground = pad(1, "GND", net.ground);
    this.power = pad(2, "+12 V", net.fanPower);
    this.feedback = pad(3, "TACH", this.tach);
    this.drive = pad(4, "PWM", net.pwm);
  }
  describe(labels) {
    for (const { point, signal, label } of [this.ground, this.power, this.feedback, this.drive])
      labels.set(pointKey(point), { label, signal });
  }
  attach(harness) {
    const { fanSupply, fanGround, power, junction } = harness;
    for (const [from, { point, signal }] of [
      [fanGround, this.ground],
      [fanSupply, this.power],
      [junction, this.drive],
    ])
      harness.chain(signal, from, point);
    harness.chain(this.tach, harness.headerPin(this.gpio), pin(this.resistor, "signal"), this.feedback.point);
    harness.chain(net.sensorPower, power, pin(this.resistor, "power"));
  }
}

const connectors = (layout) => layout.tachGpios.map((gpio, i) => new FanConnector(i, gpio));
export function signals({ starter }) {
  const result = Object.fromEntries(Object.entries(fixed).map(([id, { label, color }]) => [id, { label, color }]));
  for (const connector of connectors(starter)) result[connector.tach] = connector.reading;
  return result;
}
export function contactLabels({ starter }) {
  const labels = new Map();
  function supply([source, negative], signal, label, back) {
    labels.set(pointKey(contact(top, source)), { signal, label });
    labels.set(pointKey(contact(top, negative)), { signal: net.ground, label: back });
  }
  supply(starter.inputContacts, net.input, "VIN +", "VIN GND");
  supply(starter.fanSupplyContacts, net.fanPower, "FAN +12 V", "FAN GND");
  for (const fan of connectors(starter)) fan.describe(labels);
  return labels;
}

class StarterHarness {
  wires = [];
  chain(signal, first, ...path) {
    let from = first;
    for (const to of path) {
      this.wires.push({ id: String(this.wires.length + 1), signal, from, to });
      from = to;
    }
  }
  headerPin(label) {
    return pin("pico", this.header.indexOf(label) + 1);
  }
  constructor(layout, header) {
    this.header = header;
    const upper = (n) => contact(top, n);
    const [input, negative] = layout.inputContacts.map(upper);
    [this.fanSupply, this.fanGround] = layout.fanSupplyContacts.map(upper);
    this.junction = hole(...layout.pwmJunction);
    this.power = this.headerPin("3V3");
    const ground = this.headerPin("GND");
    const common = pin("pico", header.lastIndexOf("GND") + 1);
    const converter = (name) => pin("buck", name);
    const sensor = (name) => pin("sensor", name);
    this.chain(net.input, input, converter("input"));
    this.chain(net.ground, negative, converter("inputGround"), converter("outputGround"), ground);
    this.chain(net.five, converter("output"), this.headerPin("VSYS"));
    this.chain(net.ground, ground, common, this.fanGround);
    this.chain(net.ground, common, sensor("ground"));
    this.chain(net.sensorPower, this.power, sensor("power"));
    layout.sensorGpios.forEach((pinNumber, i) => {
      const line = [net.sda, net.scl][i];
      this.chain(line, this.headerPin(pinNumber), sensor(line));
    });
    this.chain(net.pwm, this.headerPin(layout.pwmGpio), this.junction);
  }
}

export function starterDrawing({ starter }, header) {
  const harness = new StarterHarness(starter, header);
  const installed = (type, [x, y, turns = 0], id = type) => ({ id, type, x, y, turns });
  const parts = ["pico", "buck", "sensor"].map((type) => installed(type, starter[type]));
  for (const [i, fan] of connectors(starter).entries()) {
    parts.push(installed("pullUp", starter.pullUps[i], fan.resistor));
    fan.attach(harness);
  }
  return { parts, wires: harness.wires };
}

export function footprints({ footprints, externalDevices }, header, catalog) {
  const library = {};
  function include(source, mountable) {
    for (const [type, spec] of Object.entries(source)) {
      const label = spec.label ?? catalog[type].name;
      library[type] = { ...spec, label, mountable, rotationStep: 1 };
    }
  }
  include(footprints, true);
  include(externalDevices, false);
  const board = library.pico;
  board.rotationStep = 2;
  board.pins = header.map((gpio, i) => {
    const left = i < board.height;
    const position = hole(left ? 0 : board.width - 1, left ? i : header.length - 1 - i);
    return { id: i + 1, label: Number.isInteger(gpio) ? "GP" + gpio : gpio, ...position };
  });
  return library;
}

// The board origin is the centre of its first hole. Rotate all offsets around the footprint centre.
function rotate(x, y, turns) {
  for (let n = 0; n < turns; n++) [x, y] = [-y, x];
  return { x, y };
}
function size(width, height, turns) {
  return turns % 2 === 1 ? { width: height, height: width } : { width, height };
}
export function footprintSize({ type, turns }, library) {
  const spec = library[type];
  return size(spec.width, spec.height, turns);
}
function centre(part, library) {
  const span = footprintSize(part, library);
  return hole(part.x + (span.width - 1) / 2, part.y + (span.height - 1) / 2);
}
export function footprintBody(part, library, pitch) {
  const { bodyMillimeters, bodyCenterOffsetMillimeters: [dx, dy] = [0, 0], width, height } = library[part.type];
  const dims = bodyMillimeters
    ? size(bodyMillimeters[0] / pitch, bodyMillimeters[1] / pitch, part.turns)
    : size(width - 0.06, height - 0.06, part.turns);
  const center = centre(part, library);
  const offset = rotate(dx / pitch, dy / pitch, part.turns);
  return { x: center.x - dims.width / 2 + offset.x, y: center.y - dims.height / 2 + offset.y, ...dims };
}
export function terminalPosition(part, terminal, library) {
  const shape = library[part.type];
  const { x, y } = centre(part, library);
  const offset = rotate(terminal.x - (shape.width - 1) / 2, terminal.y - (shape.height - 1) / 2, part.turns);
  return hole(x + offset.x, y + offset.y);
}

function inside(n, limit) {
  return Number.isInteger(n) && n >= 0 && n < limit;
}
function overlap(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

class Mounts {
  bodies = new Map();
  pads = new Map();
  constructor(grid, library) {
    this.grid = grid;
    this.library = library;
  }
  body(part) {
    return footprintBody(part, this.library, this.grid.pitchMillimeters);
  }
  fits(part) {
    const { columns, rows } = this.grid;
    const { width, height } = footprintSize(part, this.library);
    if (
      !this.library[part.type].mountable ||
      part.x < 0 ||
      part.y < 0 ||
      part.x > columns - width ||
      part.y > rows - height
    )
      return false;
    const candidate = this.body(part);
    for (const [id, bounds] of this.bodies) if (part.id !== id && overlap(candidate, bounds)) return false;
    return true;
  }
  mount(part) {
    this.bodies.set(part.id, this.body(part));
    const { width, height } = footprintSize(part, this.library);
    for (let y = part.y; y < part.y + height; y++)
      for (let x = part.x; x < part.x + width; x++) {
        const id = y * this.grid.columns + x;
        if (!this.pads.has(id)) this.pads.set(id, { part });
      }
    for (const terminal of this.library[part.type].pins) {
      const at = terminalPosition(part, terminal, this.library);
      const index = at.y * this.grid.columns + at.x;
      if (!this.pads.get(index)?.terminal) this.pads.set(index, { part, terminal });
    }
  }
  at({ x, y }) {
    return this.pads.get(y * this.grid.columns + x);
  }
}
export function fits(part, parts, { grid }, library) {
  const existing = new Mounts(grid, library);
  for (const other of parts) if (onBoard(other)) existing.bodies.set(other.id, existing.body(other));
  return existing.fits(part);
}

function assertJumperProperties({ signal, label, color, voltage }) {
  const invalidLabel = label !== undefined && typeof label !== "string";
  const invalidColor = color !== undefined && !(typeof color === "string" && /^#[A-Fa-f0-9]{6}$/.test(color));
  const invalidVoltage = voltage !== undefined && !(Number.isFinite(voltage) && hasWireVoltage(signal));
  if (invalidLabel || invalidColor || invalidVoltage) throw new Error("A jumper has invalid wire properties.");
}

class DrawingIndex {
  parts = new Map();
  links = new Map();
  #wires = new Set();
  constructor(drawing, { grid }, library, nets) {
    if (!Array.isArray(drawing?.parts) || !Array.isArray(drawing.wires))
      throw new Error("Choose a prototype board file.");
    this.drawing = drawing;
    this.mounts = new Mounts(grid, library);
    for (const part of drawing.parts) this.#register(part);
    for (const part of this.parts.values()) {
      if (!onBoard(part)) continue;
      if (!this.mounts.fits(part)) throw new Error("Parts overlap or extend beyond the holes.");
      this.mounts.mount(part);
    }
    for (const wire of drawing.wires) this.#install(wire, nets);
  }
  #register(part) {
    const { grid, library } = this.mounts;
    const spec = part && typeof part.type === "string" && Object.hasOwn(library, part.type) && library[part.type];
    const usable = spec && typeof part.id === "string" && part.id.length > 0 && !this.parts.has(part.id);
    const positioned =
      usable &&
      (!onBoard(part) ||
        (spec.mountable && inside(part.x, grid.columns) && inside(part.y, grid.rows) && inside(part.turns, 4)));
    if (!positioned) throw new Error("A part has an invalid footprint or position.");
    this.parts.set(part.id, part);
  }
  #valid(point) {
    if (!point || typeof point !== "object" || Object.keys(point).length !== 2) return false;
    const { library, grid } = this.mounts;
    if (Object.hasOwn(point, "part")) {
      const owner = this.parts.get(point.part);
      return !!owner && library[owner.type].pins.some((pin) => pin.id === point.terminal);
    }
    if (Object.hasOwn(point, "edge"))
      return (
        (point.edge === top || point.edge === bottom) &&
        Number.isInteger(point.number) &&
        point.number > 0 &&
        point.number <= grid.contactsPerEdge
      );
    return inside(point.x, grid.columns) && inside(point.y, grid.rows) && !this.mounts.at(point)?.terminal;
  }
  #link(a, b, signal) {
    if (!this.links.has(a)) this.links.set(a, { signal, targets: new Set() });
    const link = this.links.get(a);
    if (link.signal !== signal) throw new Error("Different signals share a solder pad.");
    if (link.targets.has(b)) throw new Error("Those pads are already connected.");
    link.targets.add(b);
  }
  #install(wire, nets) {
    const valid =
      typeof wire?.id === "string" &&
      wire.id.length > 0 &&
      !this.#wires.has(wire.id) &&
      typeof wire.signal === "string" &&
      Object.hasOwn(nets, wire.signal) &&
      this.#valid(wire.from) &&
      this.#valid(wire.to);
    if (!valid || pointKey(wire.from) === pointKey(wire.to)) throw new Error("A jumper has an invalid pad or signal.");
    assertJumperProperties(wire);
    this.#wires.add(wire.id);
    const source = pointKey(wire.from),
      destination = pointKey(wire.to);
    this.#link(source, destination, wire.signal);
    this.#link(destination, source, wire.signal);
  }
}
export function validateDrawing(drawing, config, library, nets) {
  return new DrawingIndex(drawing, config, library, nets).drawing;
}

/** Validates the complete board before publishing any edit. */
export class PrototypeBoard {
  #index;
  constructor(config, header, catalog) {
    this.config = config;
    this.header = header;
    this.library = footprints(config, header, catalog);
    this.nets = signals(config);
    this.labels = contactLabels(config);
    this.reset();
  }
  get drawing() {
    return this.#index.drawing;
  }
  get first() {
    return this.#index.drawing.parts[0]?.id ?? null;
  }
  part(id) {
    return this.#index.parts.get(id);
  }
  signalAt(point) {
    return this.#index.links.get(pointKey(point))?.signal;
  }
  atHole(point) {
    return this.#index.mounts.at(point);
  }
  replace(drawing) {
    this.#index = new DrawingIndex(drawing, this.config, this.library, this.nets);
  }
  clear() {
    this.replace({ parts: [], wires: [] });
  }
  reset() {
    this.replace(starterDrawing(this.config, this.header));
  }
  #replacePart(part, replacement) {
    if (this.part(part.id) !== part) throw new Error("This part has changed. Select it again.");
    const { parts, wires } = this.#index.drawing;
    this.replace({ parts: parts.map((item) => (item.id === replacement.id ? replacement : item)), wires });
  }
  remove(id) {
    const { parts, wires } = this.#index.drawing;
    this.replace({
      parts: parts.filter((item) => item.id !== id),
      wires: wires.filter(({ from, to }) => from.part !== id && to.part !== id),
    });
  }
  unmount(part) {
    this.#replacePart(part, { id: part.id, type: part.type });
  }
  rotate(part) {
    const turns = (part.turns + this.library[part.type].rotationStep) % 4;
    this.#replacePart(part, { ...part, turns });
  }
  placement(part, locate) {
    const directions = onBoard(part) ? [part.turns] : [0, 1, 2, 3];
    for (const turns of directions) {
      const { x, y } = locate(turns);
      const candidate = { ...part, turns, x, y };
      if (this.#index.mounts.fits(candidate)) return candidate;
    }
  }
  position(part, locate) {
    const placement = this.placement(part, locate);
    if (!placement) throw new Error("Parts overlap or extend beyond the holes.");
    this.#replacePart(part, placement);
  }
  add(type, external) {
    if (typeof type !== "string" || !Object.hasOwn(this.library, type)) throw new Error("Unknown footprint.");
    const part = { id: crypto.randomUUID(), type };
    const place = (candidate) => this.replace({ ...this.drawing, parts: [...this.drawing.parts, candidate] });
    if (external || !this.library[type].mountable) {
      place(part);
      return part.id;
    }
    const { columns, rows } = this.config.grid;
    for (let i = 0; i < rows * columns; i++) {
      const candidate = this.placement(part, () => hole(i % columns, Math.floor(i / columns)));
      if (!candidate) continue;
      try {
        place(candidate);
      } catch {
        continue;
      }
      return part.id;
    }
    throw new Error("There is no open area for this footprint.");
  }
  connect(from, to, selectedSignal) {
    const start = pointKey(from);
    const end = pointKey(to);
    const { wires, parts } = this.#index.drawing;
    const signal = this.#index.links.get(start)?.signal ?? this.#index.links.get(end)?.signal ?? selectedSignal;
    this.replace({ parts, wires: [...wires, { id: crypto.randomUUID(), signal, from, to }] });
    return signal;
  }
  removeWire(id) {
    this.replace({ ...this.#index.drawing, wires: this.#index.drawing.wires.filter((wire) => wire.id !== id) });
  }
  editWire(id, { label, color, voltage }) {
    const { parts, wires } = this.#index.drawing;
    const updated = wires.map((wire) => {
      if (wire.id !== id) return wire;
      const { signal, from, to } = wire;
      const next = { id, signal, from, to };
      if (label.trim()) next.label = label.trim();
      if (color !== this.nets[signal].color) next.color = color;
      if (voltage !== undefined) next.voltage = voltage;
      return next;
    });
    this.replace({ parts, wires: updated });
  }
}
