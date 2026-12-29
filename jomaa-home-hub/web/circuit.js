import { Signal } from "../dist/pico-pins.js";
import { element, ground, sensorSupply } from "./ui/board/dom.js";

const svgNamespace = "http://www.w3.org/2000/svg";
const button = (title) => Object.assign(element("button", title), { type: "button" });
const accessible = (node, label) => node.setAttribute("aria-label", label);
const sprite = (id, bounds, layers = [], style = "", size = spriteSize) => ({
  icon(compact) {
    const svg = document.createElementNS(svgNamespace, "svg");
    svg.setAttribute("class", ["part-icon", style].filter(Boolean).join(" "));
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", compact && bounds ? bounds : size);
    for (const [name, css] of [["part-" + id], ...layers]) {
      const glyph = document.createElementNS(svgNamespace, "use");
      glyph.setAttribute("href", "#" + name);
      if (css) glyph.classList.add(css);
      svg.append(glyph);
    }
    return svg;
  },
});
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
  return (Object.hasOwn(artwork, kind) ? artwork[kind] : sprite(kind)).icon(compact);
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

function decimalSetting(key, unit, title) {
  const field = Object.assign(element("input"), {
    type: "number",
    min: "0",
    step: "any",
    placeholder: unit,
    inputMode: "decimal",
  });
  return setting(key, title, field);
}
function setting(key, title, field) {
  field.dataset.setting = key;
  const label = element("label", title);
  label.append(field);
  return label;
}
export function ratings(part, voltage, current) {
  const box = element("div");
  box.classList.add("ratings");
  box.append(decimalSetting("volts", "V", voltage + " (V)"), decimalSetting("amps", "A", current + " (A)"));
  part.insertBefore(box, part.querySelector(".terminal"));
}

class ComponentView {
  constructor(part, name) {
    this.part = part;
    this.name = name;
    this.heading = element("h3", name);
    this.body = element("div");
    this.body.className = "component";
    this.grip = button("");
    this.grip.className = "grip";
    this.grip.dataset.ownArrows = "";
    accessible(this.grip, name);
    this.grip.append(partIcon(part.dataset.kind, true));
    this.body.append(this.grip);
    part.prepend(this.heading, this.body);
  }
  terminal(label) {
    const node = button(label);
    node.classList.add("terminal");
    this.part.append(node);
    return node;
  }
  port(label, pad, kind) {
    const node = this.terminal(label);
    node.dataset.kind = kind;
    accessible(node, this.part.getAttribute("aria-label") + " " + label);
    return { node, address: this.part.id + "-" + pad };
  }
  input(...args) {
    const { node, address } = this.port(...args);
    node.dataset.port = address;
  }
  output(...args) {
    const { node, address } = this.port(...args);
    node.dataset.source = address;
  }
  dcOutput() {
    this.output("OUT +", "out", rail.external);
    this.output("OUT −", "return", rail.negative);
  }
  supply() {
    this.dcOutput();
    this.input("GND", "common-ground", ground);
    ratings(this.part, "Output", "Max");
  }
  splice(item) {
    const conductor = item.rail;
    this.part.dataset.rail = conductor;
    this.heading.append(element("small", supplyNames.get(conductor) ?? conductor.toUpperCase()));
    if (!item.signal) {
      this.input("In", "input", conductor);
      this.output("Through", "out", conductor);
      return;
    }
    this.part.dataset.trunk = item.signal;
    for (const title of ["Pico", "Device"]) this.terminal(title).dataset.through = item.signal;
  }
  adjustable() {
    const toggle = this.grip;
    toggle.classList.add("toggle");
    toggle.dataset.setting = "closed";
    toggle.ariaPressed = "false";
    toggle.onclick = () => {
      toggle.ariaPressed = String(toggle.ariaPressed !== "true");
      toggle.dispatchEvent(new Event("input", { bubbles: true }));
    };
    this.input("IN +", "input", rail.external);
    this.output("OUT +", "out", rail.external);
  }
  display({ addresses, width, height, model }) {
    const select = element("select");
    select.append(...addresses.map((value) => element("option", value)));
    this.part.append(setting("address", "Address", select));
    this.heading.title = model;
    this.grip.append(Object.assign(element("canvas"), { className: "oled-pixels", hidden: true, width, height }));
    this.input("VCC", "vcc", sensorSupply);
    this.input("GND", "ground", ground);
    this.input("SDA", "sda", rail.sda);
    this.input("SCL", "scl", rail.scl);
  }
  wiper() {
    const slider = Object.assign(element("input"), { type: "range" });
    slider.dataset.setting = "position";
    accessible(slider, "Wiper position");
    this.part.append(decimalSetting("resistance", "kΩ", "Resistance (kΩ)"), slider);
    this.input("3V3", "high", sensorSupply);
    this.input("Wiper", "wiper", rail.analog);
    this.input("GND", "ground", ground);
  }
  fan() {
    this.input("1 GND", "fan-ground", rail.negative);
    this.input("2 +V", "input", rail.external);
    this.input("3 Tach", "tach", rail.tach);
    this.input("4 PWM", "pwm", rail.pwm);
    ratings(this.part, "Rated", "Draw");
  }
  converter() {
    this.input("IN +", "input", rail.external);
    this.input("IN −", "input-ground", rail.negative);
    this.dcOutput();
    ratings(this.part, "Output", "Max out");
  }
  finish() {
    this.body.append(...this.part.querySelectorAll(".terminal"));
    const controls = [...this.part.children].filter((node) =>
      node.matches(".ratings,label,input,#sensor-settings,#sensor-instructions"),
    );
    if (!controls.length) return;
    const editor = Object.assign(element("div"), { className: "part-settings", popover: "auto" });
    const done = button("Done");
    editor.append(element("strong", this.name), ...controls, done);
    this.part.append(editor);
    done.popoverTargetElement = editor;
    done.popoverTargetAction = "hide";
    this.grip.popoverTargetElement = editor;
    accessible(this.grip, this.name + " settings");
  }
}

export const picoParts = {
  sensor: { name: "MCP9808" },
  fan: { name: "4-pin fan", paletteName: "PWM fan" },
  encoder: { name: "Rotary encoder" },
  strip: { name: "WS2815 RGB strip" },
  button: { name: "Momentary button" },
};

const splice = (name, branched) => ({
  insertion: {
    label: branched ? "Parallel branch" : name,
    accepts: (conductor) => !branched || ![Signal.Tach, rail.analog].includes(conductor),
  },
  name,
  inline: true,
  build(view, item) {
    view.splice(item);
    if (branched) view.output("Branch", "branch", item.rail);
  },
});
const powerInsertion = (label) => ({ label, accepts: (conductor) => conductor === rail.external });
const converter = (name, label, accepts, warning) => ({
  insertion: powerInsertion(label),
  oppositeTerminals: true,
  name,
  build: (view) => view.converter(),
  measure: (reading) => reading.conversion(accepts, warning),
});

export const components = {
  series: splice("Series splice", false),
  parallel: splice("Parallel splice", true),
  supply: { name: "Power supply", build: (view) => view.supply(), measure: (reading) => reading.supply() },
  pd: {
    name: "USB-C PD",
    build(view) {
      view.heading.title = "Negotiated output";
      view.supply();
    },
    measure: (reading) => reading.supply(),
  },
  buck: converter("Buck converter", "Insert buck", (source, output) => source > output, "Buck output must be lower."),
  boost: converter(
    "Boost converter",
    "Insert boost",
    (source, output) => source < output,
    "Boost output must be higher.",
  ),
  switch: {
    insertion: powerInsertion("Insert switch"),
    oppositeTerminals: true,
    name: "Slide switch",
    build: (view) => view.adjustable(),
    measure: (reading) => reading.switch(),
  },
  oled: {
    name: "I²C OLED",
    build: (view, item, model) => view.display(model),
    measure: (reading) => reading.display(),
    sample: (monitor, part) => monitor.display(part),
  },
  pot: {
    name: "Potentiometer",
    build: (view) => view.wiper(),
    measure: (reading) => reading.wiper(),
    sample: (monitor, part) => monitor.wiper(part),
  },
  fan: { name: picoParts.fan.name, build: (view) => view.fan(), measure: (reading) => reading.fan() },
};

export function validPart(item) {
  if (
    typeof item?.id !== "string" ||
    !/^part-[0-9a-f-]+$/.test(item.id) ||
    typeof item.kind !== "string" ||
    !Object.hasOwn(components, item.kind)
  )
    return false;
  const spec = components[item.kind];
  if (item.rail === undefined) return !spec.inline && item.signal === undefined;
  if (item.signal === undefined) {
    if (!Object.values(rail).includes(item.rail)) return false;
  } else if (item.signal !== item.rail || !Object.values(Signal).includes(item.signal)) return false;
  return !!spec.insertion?.accepts(item.rail);
}

export function componentFor(part) {
  const key = part?.dataset.kind;
  if (Object.hasOwn(components, key)) return components[key];
  if (Object.hasOwn(picoParts, key)) return picoParts[key];
}

export function addPartButton(kind, label, add) {
  const control = button(label);
  control.prepend(partIcon(kind));
  control.onclick = add;
  return control;
}
export function buildBody(part, name, item, model) {
  const view = new ComponentView(part, name);
  if (item) componentFor(part).build(view, item, model);
  view.finish();
}
export function makePart(item, remove, model) {
  const spec = components[item.kind];
  const root = Object.assign(element("section"), { id: item.id, className: "part extra" });
  root.dataset.kind = item.kind;
  accessible(root, spec.name);
  buildBody(root, spec.name, item, model);
  const erase = button("×");
  accessible(erase, "Remove " + spec.name);
  erase.className = "erase";
  erase.onclick = () => remove(root);
  root.append(Object.assign(element("p"), { className: "reading" }), erase);
  return root;
}
function eachSetting(part, visit) {
  for (const field of part.querySelectorAll("[data-setting]")) visit(field, field.dataset.setting);
}
export function readSettings(part) {
  const state = {};
  eachSetting(part, (field, key) => {
    state[key] = field.matches(".toggle") ? field.ariaPressed === "true" : field.value;
  });
  return state;
}
export function writeSettings(part, values) {
  eachSetting(part, (field, key) => {
    const stored = values?.[key];
    if (field.matches(".toggle")) field.ariaPressed = String(stored === true);
    else if (typeof stored === "string") field.value = stored;
    else if (field instanceof HTMLSelectElement) field.selectedIndex = 0;
    else field.value = "";
  });
}
