// Diagram-only parts have labelled input and output sockets and browser-local ratings.
function node(tag, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

export function partIcon(kind) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("part-icon");
  svg.setAttribute("viewBox", kind === "fan" ? "0 0 120 120" : "0 0 144 80");
  function layer(id) {
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#" + id);
    svg.append(use);
    return use;
  }
  layer("part-" + kind);
  if (kind === "fan") {
    svg.classList.add("rotor");
    layer("fan-blades").classList.add("blades");
    layer("fan-hub");
  }
  if (kind === "pot") layer("knob-mark").classList.add("knob-mark");
  if (kind === "switch") {
    svg.classList.add("slide-switch");
    layer("switch-thumb").classList.add("switch-thumb");
  }
  return svg;
}

function field(parent, label, key, unit, choices) {
  const wrapper = node("label", label);
  const input = node(choices ? "select" : "input");
  input.dataset.setting = key;
  if (choices) {
    for (const value of choices) input.append(node("option", value));
  } else {
    input.type = "number";
    input.min = "0";
    input.step = "any";
    input.placeholder = unit;
    input.inputMode = "decimal";
  }
  wrapper.append(input);
  parent.append(wrapper);
}

export function ratings(part, voltage, current) {
  const fields = node("div");
  fields.className = "ratings";
  field(fields, voltage + " (V)", "volts", "V");
  field(fields, current + " (A)", "amps", "A");
  part.querySelector(".terminal").before(fields);
}

function socket(part, label, key, kind, output = false) {
  const button = node("button", label);
  button.type = "button";
  button.className = "terminal";
  button.dataset[output ? "source" : "port"] = part.id + "-" + key;
  button.dataset.kind = kind;
  button.setAttribute("aria-label", part.getAttribute("aria-label") + " " + label);
  part.append(button);
}
function output(part) {
  socket(part, "OUT +", "out", "external", true);
  socket(part, "OUT −", "return", "return", true);
}
function supply(part) {
  output(part);
  socket(part, "GND", "common-ground", "GND");
  ratings(part, "Output", "Max");
}
function converter(part) {
  socket(part, "IN +", "input", "external");
  socket(part, "IN −", "input-ground", "return");
  output(part);
  ratings(part, "Output", "Max out");
}
function fan(part) {
  socket(part, "1 GND", "fan-ground", "return");
  socket(part, "2 +V", "input", "external");
  socket(part, "3 Tach", "tach", "tach");
  socket(part, "4 PWM", "pwm", "pwm");
  ratings(part, "Rated", "Draw");
}
function oled(part, item, model) {
  field(part, "Address", "address", null, model.addresses);
  part.querySelector("h3").title = model.model;
  const display = node("canvas");
  display.width = model.width;
  display.height = model.height;
  display.className = "oled-pixels";
  display.hidden = true;
  part.querySelector(".grip").append(display);
  socket(part, "VCC", "vcc", "3V3");
  socket(part, "GND", "ground", "GND");
  socket(part, "SDA", "sda", "sda");
  socket(part, "SCL", "scl", "scl");
}
function potentiometer(part) {
  field(part, "Resistance (kΩ)", "resistance", "kΩ");
  const slider = node("input");
  slider.type = "range";
  slider.dataset.setting = "position";
  slider.setAttribute("aria-label", "Wiper position");
  part.append(slider);
  socket(part, "3V3", "high", "3V3");
  socket(part, "Wiper", "wiper", "analog");
  socket(part, "GND", "ground", "GND");
}
function toggle(part) {
  const button = part.querySelector(".grip");
  button.classList.add("toggle");
  button.dataset.setting = "closed";
  button.setAttribute("aria-pressed", "false");
  button.onclick = () => {
    button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
    button.dispatchEvent(new Event("input", { bubbles: true }));
  };
  socket(part, "IN +", "input", "external");
  socket(part, "OUT +", "out", "external", true);
}
function splice(part, item) {
  part.dataset.rail = item.rail;
  const label = { external: "DC +", return: "DC −", GND: "Ground", "3V3": "3V3" }[item.rail] ?? item.rail.toUpperCase();
  part.querySelector("h3").append(node("small", label));
  if (item.signal) {
    part.dataset.trunk = item.signal;
    for (const text of ["Pico", "Device"]) {
      const button = node("button", text);
      button.type = "button";
      button.className = "terminal";
      button.dataset.through = item.signal;
      part.append(button);
    }
  } else {
    socket(part, "In", "input", item.rail);
    socket(part, "Through", "out", item.rail, true);
  }
  if (item.kind === "parallel") socket(part, "Branch", "branch", item.rail, true);
}
export const picoParts = {
  sensor: { name: "MCP9808" },
  fan: { name: "4-pin fan", paletteName: "PWM fan" },
  encoder: { name: "Rotary encoder" },
  strip: { name: "WS2815 RGB strip" },
  button: { name: "Momentary button" },
};

export function addPartButton(kind, label, add) {
  const button = node("button", label);
  button.type = "button";
  button.prepend(partIcon(kind));
  button.onclick = add;
  return button;
}

export const components = {
  series: { name: "Series splice", build: splice, inline: true },
  parallel: { name: "Parallel splice", build: splice, inline: true },

  supply: { name: "Power supply", build: supply },
  pd: {
    name: "USB-C PD",
    build(part) {
      part.querySelector("h3").title = "Negotiated output";
      supply(part);
    },
  },
  buck: { name: "Buck converter", build: converter },
  boost: { name: "Boost converter", build: converter },
  switch: { name: "Slide switch", build: toggle },
  oled: { name: "I²C OLED", build: oled },
  pot: { name: "Potentiometer", build: potentiometer },
  fan: { name: picoParts.fan.name, build: fan },
};

// The drawing owns the drag handle and the terminals around its edges.
export function buildBody(part, name, item, model) {
  const kind = part.dataset.kind;
  const title = node("h3", name);
  const body = node("div");
  body.className = "component";
  const grip = node("button");
  grip.type = "button";
  grip.className = "grip";
  grip.dataset.ownArrows = "";
  grip.setAttribute("aria-label", name);
  const art = partIcon(kind);
  const crop = {
    sensor: "22 3 100 74",
    oled: "23 1 98 78",
    pot: "40 0 64 80",
    encoder: "32 5 80 75",
    strip: "2 18 140 44",
    boost: "4 11 136 58",
    pd: "7 8 124 64",
    supply: "4 2 136 76",
    buck: "3 3 138 74",
    series: "4 22 136 36",
    parallel: "4 12 136 56",
    switch: "0 8 144 63",
  };
  if (crop[kind]) art.setAttribute("viewBox", crop[kind]);
  grip.append(art);
  body.append(grip);
  part.prepend(title, body);
  if (item) components[kind].build(part, item, model);
  body.append(...part.querySelectorAll(".terminal"));
  const fields = part.querySelectorAll(
    ":scope > .ratings,:scope > label,:scope > input,#sensor-settings,#sensor-instructions",
  );
  if (fields.length) {
    const settings = node("div");
    settings.className = "part-settings";
    settings.popover = "auto";
    settings.append(node("strong", name), ...fields);
    const done = node("button", "Done");
    done.type = "button";
    done.popoverTargetElement = settings;
    done.popoverTargetAction = "hide";
    settings.append(done);
    part.append(settings);
    grip.popoverTargetElement = settings;
    grip.setAttribute("aria-label", name + " settings");
  }
}

export function makePart(item, remove, model) {
  const spec = components[item.kind];
  const part = node("section");
  part.id = item.id;
  part.className = "part extra";
  part.dataset.kind = item.kind;
  part.setAttribute("aria-label", spec.name);
  buildBody(part, spec.name, item, model);
  const note = node("p");
  note.className = "reading";
  const erase = node("button", "×");
  erase.className = "erase";
  erase.type = "button";
  erase.setAttribute("aria-label", "Remove " + spec.name);
  erase.onclick = () => remove(part);
  part.append(note, erase);
  return part;
}
export function readSettings(part) {
  return Object.fromEntries(
    [...part.querySelectorAll("[data-setting]")].map((el) => [
      el.dataset.setting,
      el.matches(".toggle") ? el.getAttribute("aria-pressed") === "true" : el.value,
    ]),
  );
}
export function writeSettings(part, values) {
  for (const el of part.querySelectorAll("[data-setting]")) {
    const value = values?.[el.dataset.setting];
    if (el.matches(".toggle")) el.setAttribute("aria-pressed", String(value === true));
    else if (typeof value === "string") el.value = value;
    else if (el.tagName === "SELECT") el.selectedIndex = 0;
    else el.value = "";
  }
}
