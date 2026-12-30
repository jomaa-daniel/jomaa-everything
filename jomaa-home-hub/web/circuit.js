import { Signal } from "../dist/pico-pins.js";
import { element, ground, sensorSupply, vsys } from "./ui/board/dom.js";

const svgNamespace = "http://www.w3.org/2000/svg";
const button = (text, css) => Object.assign(element("button", text, css), { type: "button" });
const sprite = (id, bounds, layers = [], style = "", size = spriteSize) => ({ id, bounds, layers, style, size });
const spriteSize = "0 0 144 80";
const artwork = {
  sensor: sprite("sensor", "22 3 100 74"),
  oled: sprite("oled", "23 1 98 78"),
  pot: sprite("pot", "40 0 64 80", [["knob-mark", "knob-mark"]]),
  encoder: sprite("encoder", "32 5 80 75"),
  strip: sprite("strip", "2 18 140 44"),
  boost: sprite("boost", "4 11 136 58"),
  pd: sprite("pd", "7 8 124 64"),
  supply: sprite("supply", "4 2 136 76"),
  buck: sprite("buck", "3 3 138 74"),
  series: sprite("series", "4 22 136 36"),
  parallel: sprite("parallel", "4 12 136 56"),
  switch: sprite("switch", "0 8 144 63", [["switch-thumb", "switch-thumb"]], "slide-switch"),
  fan: sprite("fan", null, [["fan-blades", "blades"], ["fan-hub"]], "rotor", "0 0 120 120"),
};

export function partIcon(kind, compact = false) {
  const { id, bounds, layers, style, size } = Object.hasOwn(artwork, kind) ? artwork[kind] : sprite(kind);
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.classList.add("part-icon");
  if (style) svg.classList.add(style);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", compact && bounds ? bounds : size);
  function add(symbol, css) {
    const node = document.createElementNS(svgNamespace, "use");
    node.setAttribute("href", "#" + symbol);
    if (css) node.classList.add(css);
    svg.append(node);
  }
  add("part-" + id);
  for (const layer of layers) add(...layer);
  return svg;
}

export const rail = Object.freeze({
  external: "external",
  negative: "return",
  ground,
  sensorSupply,
  analog: "analog",
  tach: Signal.Tach,
  pwm: Signal.Pwm,
  sda: Signal.Sda,
  scl: Signal.Scl,
});
const supplyNames = new Map([
  [rail.external, "DC +"],
  [rail.negative, "DC −"],
  [ground, "Ground"],
  [sensorSupply, "3V3"],
]);

const fields = new WeakMap();
const settings = {
  volts: { name: "volts", shared: true },
  amps: { name: "amps" },
  position: { name: "position" },
  address: { name: "address" },
  resistance: { name: "resistance" },
  closed: { name: "closed", shared: true },
};

function register(field, setting) {
  fields.set(field, setting);
  field.dataset.setting = setting.name;
}

export function editableSetting(field, shared) {
  const setting = fields.get(field);
  return !!setting && (!shared || !!setting.shared);
}

function labelled(title, field, setting) {
  register(field, setting);
  const label = element("label", title);
  label.append(field);
  return label;
}

function decimal(title, unit, setting) {
  const field = Object.assign(element("input"), {
    type: "number",
    min: 0,
    step: "any",
    placeholder: unit,
    inputMode: "decimal",
  });
  return labelled(`${title} (${unit})`, field, setting);
}
export function ratings(part, voltage, current) {
  const group = element("div", undefined, "ratings");
  group.append(decimal(voltage, "V", settings.volts), decimal(current, "A", settings.amps));
  part.insertBefore(group, part.querySelector(".terminal"));
}

export const picoParts = {
  sensor: { name: "MCP9808" },
  fan: { name: "4-pin fan", paletteName: "PWM fan" },
  encoder: { name: "Rotary encoder" },
  strip: { name: "WS2815 RGB strip" },
  button: { name: "Momentary button" },
};

const input = (label, pad, kind) => ({ label, pad, kind });
const output = (label, pad, kind) => ({ label, pad, kind, source: true });
const positive = input("IN +", "input", rail.external);
const supply = output("OUT +", "out", rail.external);
const back = output("OUT −", "return", rail.negative);
const common = input("GND", "ground", ground);
const powerInsertion = (label) => ({ label, accepts: (kind) => kind === rail.external });
const powered = (name, title) => ({
  name,
  title,
  terminals: [supply, back, input("GND", "common-ground", ground)],
  setup: ({ part }) => ratings(part, "Output", "Max"),
  measure: (reading) => reading.supply(),
});
const converter = (name, label, accepts, warning) => ({
  name,
  oppositeTerminals: true,
  insertion: powerInsertion(label),
  terminals: [positive, input("IN −", "input-ground", rail.negative), supply, back],
  setup: ({ part }) => ratings(part, "Output", "Max out"),
  measure: (reading) => reading.conversion(accepts, warning),
});
function splice(name, branch) {
  return {
    name,
    inline: true,
    insertion: {
      label: branch ? "Parallel branch" : name,
      accepts: (kind) => !branch || (kind !== Signal.Tach && kind !== rail.analog),
    },
    setup({ part, heading }, { rail, signal }) {
      part.dataset.rail = rail;
      heading.append(element("small", supplyNames.get(rail) ?? rail.toUpperCase()));
      if (signal) {
        part.dataset.trunk = signal;
        for (const label of ["Pico", "Device"]) {
          const contact = button(label, "terminal");
          contact.dataset.through = signal;
          part.append(contact);
        }
      } else {
        addTerminal(part, input("In", "input", rail));
        addTerminal(part, output("Through", "out", rail));
      }
      if (branch) addTerminal(part, output("Branch", "branch", rail));
    },
  };
}

export const components = {
  series: splice("Series splice", false),
  parallel: splice("Parallel splice", true),
  supply: powered("Power supply"),
  pd: powered("USB-C PD", "Negotiated output"),
  buck: converter("Buck converter", "Insert buck", (source, result) => source > result, "Buck output must be lower."),
  boost: converter(
    "Boost converter",
    "Insert boost",
    (source, result) => source < result,
    "Boost output must be higher.",
  ),
  switch: {
    name: "Slide switch",
    insertion: powerInsertion("Insert switch"),
    oppositeTerminals: true,
    terminals: [positive, supply],
    setup({ grip }) {
      register(grip, settings.closed);
      grip.classList.add("toggle");
      grip.ariaPressed = "false";
      grip.onclick = () => {
        grip.ariaPressed = String(grip.ariaPressed !== "true");
        grip.dispatchEvent(new Event("input", { bubbles: true }));
      };
    },
    measure: (reading) => reading.switch(),
  },
  oled: {
    name: "I²C OLED",
    terminals: [
      input("VCC", "vcc", sensorSupply),
      common,
      input("SDA", Signal.Sda, rail.sda),
      input("SCL", Signal.Scl, rail.scl),
    ],
    setup({ heading, grip, part }, item, { addresses, width, height, model }) {
      heading.title = model;
      const select = element("select");
      for (const address of addresses) select.add(new Option(address, address));
      part.append(labelled("Address", select, settings.address));
      grip.append(Object.assign(element("canvas", undefined, "oled-pixels"), { hidden: true, width, height }));
    },
    measure: (reading) => reading.display(),
    sample: (monitor, part) => monitor.display(part),
  },
  pot: {
    name: "Potentiometer",
    terminals: [input("3V3", "high", sensorSupply), input("Wiper", "wiper", rail.analog), common],
    setup({ part }) {
      const slider = Object.assign(element("input"), { type: "range", ariaLabel: "Wiper position" });
      register(slider, settings.position);
      part.append(decimal("Resistance", "kΩ", settings.resistance), slider);
    },
    measure: (reading) => reading.wiper(),
    sample: (monitor, part) => monitor.wiper(part),
  },
  fan: {
    name: picoParts.fan.name,
    paletteName: "Extra fan",
    terminals: [
      input("1 GND", "fan-ground", rail.negative),
      input("2 +V", "input", rail.external),
      input("3 Tach", Signal.Tach, rail.tach),
      input("4 PWM", Signal.Pwm, rail.pwm),
    ],
    setup: ({ part }) => ratings(part, "Rated", "Draw"),
    measure: (reading) => reading.fan(),
  },
};

const conductors = new Set(Object.values(rail));
const signals = new Set(Object.values(Signal));
export function validPart(item) {
  if (typeof item?.id !== "string" || !/^part-[0-9a-f-]+$/.test(item.id)) return false;
  const { kind, rail, signal } = item;
  if (typeof kind !== "string" || !Object.hasOwn(components, kind)) return false;
  const spec = components[kind];
  if (rail === undefined) return signal === undefined && !spec.inline;
  const known = signal === undefined ? conductors.has(rail) : signal === rail && signals.has(signal);
  return known && !!spec.insertion?.accepts(rail);
}

const parts = new WeakMap();
export const componentFor = (part) => parts.get(part);

function addTerminal(part, { label, pad, kind, source }) {
  const contact = button(label, "terminal");
  const address = part.id + "-" + pad;
  contact.ariaLabel = part.ariaLabel + " " + label;
  contact.dataset.kind = kind;
  if (source) contact.dataset.source = address;
  else contact.dataset.port = address;
  part.append(contact);
}

export function addPartButton(kind, label, add) {
  const node = button(label);
  node.prepend(partIcon(kind));
  node.onclick = add;
  return node;
}

export function buildBody(part, name, item, model) {
  const kind = part.dataset.kind;
  const spec = Object.hasOwn(components, kind) ? components[kind] : picoParts[kind];
  parts.set(part, spec);
  const heading = element("h3", name);
  const grip = button("", "grip");
  grip.dataset.ownArrows = "";
  grip.ariaLabel = name;
  grip.append(partIcon(kind, true));
  const body = element("div", undefined, "component");
  part.prepend(heading, body);
  if (item) {
    if (spec.title) heading.title = spec.title;
    for (const terminal of spec.terminals ?? []) addTerminal(part, terminal);
    spec.setup({ part, heading, grip }, item, model);
  }
  body.append(grip, ...part.querySelectorAll(".terminal"));
  const controls = [...part.children].filter((child) =>
    child.matches(".ratings,label,input,#sensor-settings,#sensor-instructions"),
  );
  if (!controls.length) return;
  const panel = element("div", undefined, "part-settings");
  panel.popover = "auto";
  const done = button("Done");
  done.popoverTargetAction = "hide";
  grip.popoverTargetElement = done.popoverTargetElement = panel;
  grip.ariaLabel = name + " settings";
  panel.append(element("strong", name), ...controls, done);
  part.append(panel);
}

export function makePart(item, remove, model) {
  const { name } = components[item.kind];
  const part = Object.assign(element("section", undefined, "part extra"), { id: item.id, ariaLabel: name });
  part.dataset.kind = item.kind;
  buildBody(part, name, item, model);
  const erase = button("×", "erase");
  erase.ariaLabel = "Remove " + name;
  erase.onclick = () => remove(part);
  part.append(element("p", undefined, "reading"), erase);
  return part;
}
function* controls(part) {
  for (const field of part.querySelectorAll("[data-setting]")) {
    const setting = fields.get(field);
    if (setting) yield [setting, field];
  }
}
export function readSettings(part) {
  const values = {};
  for (const [setting, field] of controls(part))
    values[setting.name] = setting === settings.closed ? field.ariaPressed === "true" : field.value;
  return values;
}
export function writeSettings(part, values) {
  for (const [setting, field] of controls(part)) {
    const stored = values?.[setting.name];
    if (setting === settings.closed) field.ariaPressed = String(stored === true);
    else if (typeof stored !== "string" && field instanceof HTMLSelectElement) field.selectedIndex = 0;
    else field.value = typeof stored === "string" ? stored : "";
  }
}

const builtIn = new Map([
  ["fan-power", rail.external],
  [vsys, rail.external],
  ["fan-ground", rail.negative],
  ["vdd", sensorSupply],
]);
export function powerType({ dataset }) {
  if (dataset.source) return rail.negative;
  return dataset.kind ?? builtIn.get(dataset.port) ?? ground;
}
export function inputFor(part, kind) {
  return [...part.querySelectorAll("[data-port]")].find((port) => powerType(port) === kind);
}
