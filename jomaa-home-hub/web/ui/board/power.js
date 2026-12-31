import { componentFor, components, rail, readSettings, inputFor } from "/manage/circuit.js";
import { pinBus } from "/debug/pico-pins.js";

const failed = new WeakSet();
const owner = (pin) => pin?.closest(".part");
const positive = (part) =>
  part.dataset.rail && !part.dataset.trunk ? part.querySelector("[data-port]") : inputFor(part, rail.external);
function rating(raw) {
  const value = Number(raw);
  return value > 0 && Number.isFinite(value) ? value : null;
}

// A single lead can pass through splices and switches before reaching a supply or converter.
function trace(pin, target) {
  const ports = new Set();
  let open = false;
  let part = owner(pin);
  while (part) {
    const spec = componentFor(part);
    if (!spec?.inline && spec !== components.switch) break;
    if (spec === components.switch && !readSettings(part).closed) open = true;
    const input = positive(part);
    if (!input || ports.has(input)) return { ports, open, source: null };
    ports.add(input);
    part = owner(target(input));
  }
  return { ports, open, source: part };
}

function lead(port, target) {
  if (!port) return;
  const result = trace(target(port), target);
  result.ports.add(port);
  return result;
}

export function createsLoop(part, source, target) {
  const seen = new Set([part]);
  for (let point = source; point;) {
    if (seen.has(point)) return true;
    seen.add(point);
    const feed = positive(point);
    point = feed && owner(target(feed));
  }
  return false;
}

export function supplyVoltage(pin, target) {
  const { source } = trace(pin, target);
  return source ? rating(readSettings(source).volts) : null;
}

export function reachesHeader(port, target) {
  const seen = new Set();
  while (port && !seen.has(port)) {
    seen.add(port);
    const source = target(port);
    if (source?.closest(".pin-bank")) return true;
    port = source?.closest("[data-rail]")?.querySelector("[data-port]");
  }
  return false;
}

export function powerPath(input, returns, target) {
  const supplies = new Set(),
    ports = new Set();
  while (input) {
    const feed = lead(input, target);
    const { source } = feed;
    if (!source || feed.open || failed.has(source) || supplies.has(source)) return null;
    supplies.add(source);
    const back = Array.from(returns, (port) => lead(port, target)).find((path) => path?.source === source);
    if (!back) return null;
    for (const path of [feed, back]) for (const port of path.ports) ports.add(port);
    input = positive(source);
    if (!input) return { supply: source, ports };
    returns = [inputFor(source, rail.negative)];
  }
  return null;
}

export function loadPath(part, target) {
  if (failed.has(part)) return null;
  return powerPath(positive(part), [inputFor(part, rail.negative)], target);
}
export function hasCommonGround({ supply }, board, target) {
  return supply === board?.supply || reachesHeader(inputFor(supply, rail.ground), target);
}
export function fanPower(path, board, target) {
  if (!path) return "Stopped · check power, return and ratings";
  return hasCommonGround(path, board, target) ? "" : "Missing common ground · PWM and tach unavailable";
}
export function fanVoltages(part, target) {
  return { ratedVolts: rating(readSettings(part).volts), supplyVolts: supplyVoltage(target(positive(part)), target) };
}

function measure(part, note, { loads, target, gpioFor, referenceVolts }) {
  const settings = readSettings(part);
  const volts = rating(settings.volts),
    amps = rating(settings.amps);
  const issues = [];
  const ratings = part.querySelectorAll('input[type="number"]');
  for (const input of ratings) {
    if (input.validity.badInput || (input.value && input.valueAsNumber <= 0)) {
      issues.push("Enter positive ratings.");
      break;
    }
  }
  const feed = (!part.dataset.rail || part.dataset.rail === rail.external) && lead(positive(part), target);
  const source = feed && feed.source;
  const input = source && readSettings(source);
  const voltage = input && rating(input.volts);
  const current = input && rating(input.amps);
  const back = source && lead(inputFor(part, rail.negative), target)?.source;
  if (back && source !== back) issues.push("Use the return on the same supply.");
  let info = "",
    limit = "";
  if (feed) {
    if (!source) info = "Connect input power";
    else if (feed.open) info = "Switch open";
    else info = voltage && current ? `${voltage} V · ${current} A max` : "Set the source ratings";
  }
  function supply() {
    if (!settings.volts) return;
    const output = settings.volts + " V" + (settings.amps ? " · " + settings.amps + " A" : "");
    info = info ? info + " → " + output : output;
  }
  componentFor(part)?.measure?.({
    supply,
    switch() {
      const toggle = part.querySelector(".toggle");
      toggle.ariaLabel = settings.closed ? "Switch on · click to open" : "Switch off · click to close";
      info = settings.closed ? "On · closed" : "Off · open";
    },
    wiper() {
      const percent = Number(settings.position);
      part.style.setProperty("--knob-angle", 2.7 * (percent - 50) + "deg");
      info = `${settings.position}% · ${((percent * referenceVolts) / 100).toFixed(2)} V at 3V3`;
    },
    display() {
      const data = gpioFor(inputFor(part, rail.sda));
      const clock = gpioFor(inputFor(part, rail.scl));
      info = data === null || clock === null ? "Connect SDA and SCL" : `I²C${pinBus(data)} · ${settings.address}`;
    },
    conversion(accepts, warning) {
      if (voltage && volts && !accepts(voltage, volts)) issues.push(warning);
      if (voltage && current && volts * amps > voltage * current) limit = "Input power limits available output.";
      supply();
    },
    fan() {
      if (source && !feed.open && back === source && amps) loads.set(source, (loads.get(source) ?? 0) + amps);
      if (voltage && volts && voltage > volts) issues.push("Fan voltage mismatch.");
      if (voltage && volts && voltage < volts) limit = "Below fan voltage rating.";
      if (current && amps > current) issues.push("Fan exceeds current rating.");
    },
  });
  return () => {
    const load = loads.get(part);
    const messages = [info, limit, ...issues];
    if (load) messages.push(Number(load.toFixed(4)) + " A fan load");
    if (load && amps && load > amps) messages.push("Over current rating");
    const warning = issues.length > 0 || !!(load && amps && load > amps);
    if (warning) failed.add(part);
    else failed.delete(part);
    note.classList.toggle("warning", warning);
    const text = messages.filter(Boolean).join(" · ");
    if (note.textContent !== text) note.textContent = text;
  };
}

export function updateReadings(parts, target, gpioFor, referenceVolts) {
  const circuit = { loads: new Map(), target, gpioFor, referenceVolts };
  const publish = [];
  for (const part of parts) {
    const note = !part.hidden && part.querySelector(".reading");
    if (note && part.matches(".part")) publish.push(measure(part, note, circuit));
  }
  for (const render of publish) render();
}
