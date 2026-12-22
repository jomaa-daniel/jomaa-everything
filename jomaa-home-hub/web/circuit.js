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
    layer("rocker").classList.add("rocker");
    layer("switch-marks");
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
  socket(part, "Common GND", "common-ground", "GND");
  ratings(part, "Output", "Max");
}
function converter(part) {
  socket(part, "IN +", "input", "external");
  socket(part, "IN −", "input-ground", "return");
  output(part);
  ratings(part, "Output", "Max out");
}
function fan(part) {
  socket(part, "1 · GND", "fan-ground", "return");
  socket(part, "2 · Supply", "input", "external");
  socket(part, "3 · Tach", "tach", "tach");
  socket(part, "4 · PWM", "pwm", "pwm");
  ratings(part, "Rated", "Draw");
}
function oled(part) {
  field(part, "Address", "address", null, ["0x3C", "0x3D"]);
  socket(part, "VCC · 3V3", "vcc", "3V3");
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
  socket(part, "High · 3V3", "high", "3V3");
  socket(part, "Wiper · ADC", "wiper", "analog");
  socket(part, "Low · GND", "ground", "GND");
}
function toggle(part) {
  const button = node("button", "Off");
  button.className = "toggle";
  button.type = "button";
  button.dataset.setting = "closed";
  button.setAttribute("aria-pressed", "false");
  button.onclick = () => {
    button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
    button.dispatchEvent(new Event("input", { bubbles: true }));
  };
  part.append(button);
  socket(part, "IN +", "input", "external");
  socket(part, "OUT +", "out", "external", true);
}
function splice(part, item) {
  part.dataset.rail = item.rail;
  const label = { external: "DC +", return: "DC −", GND: "Ground", "3V3": "3V3" }[item.rail] ?? item.rail.toUpperCase();
  part.append(node("small", label));
  if (item.signal) {
    part.dataset.trunk = item.signal;
    for (const text of ["From Pico", "To device"]) {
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
export const components = {
  series: { name: "Series splice", build: splice, inline: true },
  parallel: { name: "Parallel splice", build: splice, inline: true },

  supply: { name: "Power supply", build: supply },
  pd: {
    name: "USB-C PD",
    build(part) {
      part.append(node("small", "Negotiated output"));
      supply(part);
    },
  },
  buck: { name: "Buck converter", build: converter },
  boost: { name: "Boost converter", build: converter },
  switch: { name: "On/off switch", build: toggle },
  oled: { name: "I²C OLED", build: oled },
  pot: { name: "Potentiometer", build: potentiometer },
  fan: { name: "4-pin fan", build: fan },
};

export function makePart(item, remove) {
  const spec = components[item.kind];
  const part = node("section");
  part.id = item.id;
  part.className = "part extra";
  part.dataset.kind = item.kind;
  part.setAttribute("aria-label", spec.name);
  const title = node("h3");
  const grip = node("button", "⠿ " + spec.name);
  grip.type = "button";
  grip.className = "grip";
  grip.dataset.ownArrows = "";
  grip.setAttribute("aria-label", "Move " + spec.name);
  title.append(grip);
  part.append(title, partIcon(item.kind));
  spec.build(part, item);
  const note = node("p");
  note.className = "reading";
  const erase = node("button", "Remove");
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

function positive(part, kind) {
  const input = part.querySelector('[data-setting="' + kind + '"]');
  return input?.valueAsNumber > 0 ? input.valueAsNumber : null;
}
function powerInput(part) {
  if (part.dataset.rail && !part.dataset.trunk) return part.querySelector("[data-port]");
  return part.querySelector('[data-kind="external"][data-port], [data-port="fan-power"]');
}
function upstream(part, target) {
  const input = powerInput(part);
  return input && target(input)?.closest(".part");
}
export function createsLoop(part, source, target) {
  const seen = new Set([part]);
  for (let next = source; next; next = upstream(next, target)) {
    if (seen.has(next)) return true;
    seen.add(next);
  }
  return false;
}
function trace(start, target) {
  const seen = new Set();
  let source = start,
    off = false;
  while (source?.matches('[data-rail], [data-kind="switch"]')) {
    if (seen.has(source)) return { source: null, off };
    seen.add(source);
    if (source.dataset.kind === "switch" && !readSettings(source).closed) off = true;
    source = upstream(source, target);
  }
  return { source, off };
}
export function supplyVoltage(pin, target) {
  const { source } = trace(pin.closest(".part"), target);
  return source && positive(source, "volts");
}
export function updateReadings(parts, target, gpioFor) {
  const loads = new Map();
  for (const part of parts) {
    if (part.hidden || !part.matches(".part")) continue;
    const kind = part.dataset.kind;
    const note = part.querySelector(".reading");
    if (!note) continue;
    const input = powerInput(part);
    const settings = readSettings(part);
    const invalid = [...part.querySelectorAll('input[type="number"]')].some(
      (field) => field.validity.badInput || (field.value !== "" && field.valueAsNumber <= 0),
    );
    const issues = [];
    let info = "";
    if (invalid) issues.push("Enter positive ratings.");
    if (kind === "switch") {
      const closed = settings.closed;
      part.querySelector(".toggle").textContent = closed ? "On · closed" : "Off · open";
    }
    if (kind === "pot") {
      part.style.setProperty("--knob-angle", (Number(settings.position) - 50) * 2.7 + "deg");
      info = `${settings.position}% · ${((Number(settings.position) * 3.3) / 100).toFixed(2)} V at 3V3`;
    }
    if (kind === "oled") {
      const data = gpioFor(part.querySelector('[data-kind="sda"]'));
      const clock = gpioFor(part.querySelector('[data-kind="scl"]'));
      info =
        data !== null && clock !== null
          ? "I²C" + (Math.floor(data / 2) % 2) + " · " + settings.address
          : "Connect SDA and SCL";
    }
    if (input && (!part.dataset.rail || part.dataset.rail === "external")) {
      const { source: supply, off } = trace(upstream(part, target), target);
      if (!supply) info = "Connect input power";
      else {
        const volts = positive(supply, "volts"),
          amps = positive(supply, "amps");
        const out = positive(part, "volts"),
          draw = positive(part, "amps");
        const negative = part.querySelector('[data-kind="return"][data-port], [data-port="fan-ground"]');
        const back = negative && trace(target(negative)?.closest(".part"), target).source;
        if (back && back !== supply) issues.push("Use the return on the same supply.");
        if (!volts || !amps) info = "Set the source ratings";
        else info = `${volts} V · ${amps} A max`;
        if (off) info = "Switch open";
        if (!off && back === supply && draw && kind === "fan") loads.set(supply, (loads.get(supply) ?? 0) + draw);
        if (kind === "fan") {
          if (volts && out && volts !== out) issues.push("Fan voltage mismatch.");
          if (amps && draw && draw > amps) issues.push("Fan exceeds current rating.");
        }
        if (kind === "buck" || kind === "boost") {
          if (volts && out && (kind === "buck" ? out >= volts : out <= volts))
            issues.push(kind === "buck" ? "Buck output must be lower." : "Boost output must be higher.");
          if (volts && amps && out && draw && out * draw > volts * amps)
            issues.push("Output rating exceeds input power.");
        }
      }
    }
    const text = [info, ...issues].filter(Boolean).join(" · ");
    if (note.textContent !== text) note.textContent = text;
    note.classList.toggle("warning", issues.length > 0);
  }
  for (const [source, amps] of loads) {
    const note = source.querySelector(".reading");
    const limit = positive(source, "amps");
    const overloaded = limit !== null && amps > limit;
    note.textContent += [
      note.textContent ? " · " : "",
      Number(amps.toFixed(4)),
      " A fan load",
      overloaded ? " · Over current rating" : "",
    ].join("");
    if (overloaded) note.classList.add("warning");
  }
}

// Trace a supply or ground connection through every splice up to the Pico header.
export function reachesHeader(input, target) {
  const seen = new Set();
  while (input && !seen.has(input)) {
    seen.add(input);
    const source = target(input);
    if (!source) return false;
    if (source.closest(".pin-bank")) return true;
    input = source.closest("[data-rail]")?.querySelector("[data-port]");
  }
  return false;
}

// Collect both leads at each voltage stage, including inline switches and splices.
export function powerPath(input, returns, target) {
  const ports = new Set();
  const read = (port) => {
    ports.add(port);
    return target(port);
  };
  const seen = new Set();
  while (input) {
    const { source, off } = trace(read(input)?.closest(".part"), read);
    if (!source || off || seen.has(source) || source.querySelector(".reading.warning")) return null;
    seen.add(source);
    const negative = returns.find((port) => trace(target(port)?.closest(".part"), target).source === source);
    if (!negative) return null;
    trace(read(negative)?.closest(".part"), read);
    input = powerInput(source);
    if (!input) return { supply: source, ports };
    returns = [...source.querySelectorAll('[data-kind="return"][data-port]')];
  }
  return null;
}

export function loadPath(part, target) {
  if (part.querySelector(".reading.warning")) return null;
  return powerPath(
    powerInput(part),
    [...part.querySelectorAll('[data-port="fan-ground"],[data-kind="return"][data-port]')],
    target,
  );
}

export function fanPower(path, board, target) {
  if (!path) return "Stopped · check power, return and ratings";
  const common = path.supply.querySelector('[data-port$="-common-ground"]');
  if (board?.supply === path.supply || reachesHeader(common, target)) return "";
  return "Missing common ground · PWM and tach unavailable";
}
