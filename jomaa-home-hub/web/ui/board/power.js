import { componentFor, components, rail, readSettings } from "/manage/circuit.js";
import { pinBus } from "/debug/pico-pins.js";

const failed = new WeakSet();
const inputOf = (part) =>
  part.querySelector(
    part.hasAttribute("data-rail") && !part.hasAttribute("data-trunk")
      ? "[data-port]"
      : '[data-kind="external"][data-port],[data-port="fan-power"]',
  );
const returnsOf = (part) => part.querySelectorAll('[data-kind="return"][data-port],[data-port="fan-ground"]');
const owner = (terminal) => terminal?.closest(".part");
function rating(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

// A route through a splice or switch keeps the source at its incoming voltage.
function follow(part, target) {
  const visited = new Set();
  let open = false;
  while (part) {
    const component = componentFor(part);
    const toggle = component === components.switch;
    if (!component?.inline && !toggle) break;
    if (visited.has(part)) return { open, source: null };
    visited.add(part);
    if (toggle && !readSettings(part).closed) open = true;
    const input = inputOf(part);
    part = input && owner(target(input));
  }
  return { source: part, open };
}
export function createsLoop(part, source, target) {
  const visited = new Set([part]);
  while (source) {
    if (visited.has(source)) return true;
    visited.add(source);
    const next = inputOf(source);
    source = next && owner(target(next));
  }
  return false;
}
export function supplyVoltage(pin, target) {
  const { source } = follow(owner(pin), target);
  return source && rating(readSettings(source).volts);
}

class Reading {
  info = "";
  limit = "";
  issues = [];
  constructor(part, network) {
    this.part = part;
    this.network = network;
    this.settings = readSettings(part);
    this.volts = rating(this.settings.volts);
    this.amps = rating(this.settings.amps);
    const numeric = part.querySelectorAll('input[type="number"]');
    if ([...numeric].some((input) => input.validity.badInput || (input.value !== "" && input.valueAsNumber <= 0)))
      this.issues.push("Enter positive ratings.");
    const line = inputOf(part);
    if (line && (!part.dataset.rail || part.dataset.rail === rail.external)) this.feed(line);
    componentFor(part)?.measure?.(this);
  }
  feed(line) {
    const { target } = this.network;
    const { source, open } = follow(owner(target(line)), target);
    if (!source) {
      this.info = "Connect input power";
      return;
    }
    const negative = returnsOf(this.part)[0];
    const back = negative && follow(owner(target(negative)), target).source;
    if (back && back !== source) this.issues.push("Use the return on the same supply.");
    const settings = readSettings(source);
    this.source = source;
    this.connected = !open && back === source;
    this.inputVolts = rating(settings.volts);
    this.inputAmps = rating(settings.amps);
    if (open) this.info = "Switch open";
    else if (this.inputVolts && this.inputAmps) this.info = this.inputVolts + " V · " + this.inputAmps + " A max";
    else this.info = "Set the source ratings";
  }
  switch() {
    const on = this.settings.closed;
    this.part
      .querySelector(".toggle")
      .setAttribute("aria-label", on ? "Switch on · click to open" : "Switch off · click to close");
    this.info = on ? "On · closed" : "Off · open";
  }
  display() {
    const gpio = (kind) => this.network.gpioFor(this.part.querySelector('[data-kind="' + kind + '"]'));
    const data = gpio(rail.sda);
    this.info =
      data !== null && gpio(rail.scl) !== null
        ? ["I²C" + pinBus(data), this.settings.address].join(" · ")
        : "Connect SDA and SCL";
  }
  wiper() {
    const level = Number(this.settings.position);
    const volts = (level * this.network.referenceVolts) / 100;
    this.part.style.setProperty("--knob-angle", 2.7 * (level - 50) + "deg");
    this.info = this.settings.position + "% · " + volts.toFixed(2) + " V at 3V3";
  }
  supply() {
    const { volts, amps } = this.settings;
    if (volts) this.info = [this.info, volts + " V" + (amps ? " · " + amps + " A" : "")].filter(Boolean).join(" → ");
  }
  conversion(accepts, warning) {
    const { volts, amps, inputVolts, inputAmps } = this;
    if (inputVolts && volts && !accepts(inputVolts, volts)) this.issues.push(warning);
    if (inputVolts && inputAmps && volts * amps > inputVolts * inputAmps)
      this.limit = "Input power limits available output.";
    this.supply();
  }
  fan() {
    if (this.connected && this.amps) {
      const { loads } = this.network;
      loads.set(this.source, (loads.get(this.source) ?? 0) + this.amps);
    }
    if (this.inputVolts && this.volts) {
      if (this.inputVolts > this.volts) this.issues.push("Fan voltage mismatch.");
      if (this.inputVolts < this.volts) this.limit = "Below fan voltage rating.";
    }
    if (this.inputAmps && this.amps > this.inputAmps) this.issues.push("Fan exceeds current rating.");
  }
  publish(note) {
    const lines = [this.info, this.limit, ...this.issues];
    const load = this.network.loads.get(this.part);
    const overloaded = Boolean(load && this.amps && load > this.amps);
    if (load) lines.push(Number(load.toFixed(4)) + " A fan load");
    if (overloaded) lines.push("Over current rating");
    const text = lines.filter(Boolean).join(" · ");
    if (note.textContent !== text) note.textContent = text;
    const warning = overloaded || this.issues.length > 0;
    if (warning) failed.add(this.part);
    else failed.delete(this.part);
    note.classList.toggle("warning", warning);
  }
}

export function updateReadings(parts, target, gpioFor, referenceVolts) {
  const network = { target, gpioFor, referenceVolts, loads: new Map() };
  const readings = new Map();
  for (const part of parts) {
    if (!part.matches(".part:not([hidden])")) continue;
    const note = part.querySelector(".reading");
    if (note) readings.set(note, new Reading(part, network));
  }
  for (const [note, reading] of readings) reading.publish(note);
}

export function reachesHeader(input, target) {
  const visited = new Set();
  for (let terminal = input; terminal && !visited.has(terminal);) {
    visited.add(terminal);
    const pin = target(terminal);
    if (pin?.closest(".pin-bank")) return true;
    terminal = pin?.closest("[data-rail]")?.querySelector("[data-port]");
  }
  return false;
}

// Pair both leads of each converter before tracing the preceding stage.
export function powerPath(input, returns, target) {
  const ports = new Set();
  const upstream = new Set();
  const record = (port) => {
    ports.add(port);
    return target(port);
  };
  const trace = (port, read) => follow(owner(read(port)), read);
  while (input) {
    const { source, open } = trace(input, record);
    if (!source || open || failed.has(source) || upstream.has(source)) return null;
    upstream.add(source);
    const matching = Array.from(returns).find((port) => trace(port, target).source === source);
    if (!matching) return null;
    trace(matching, record);
    const upstreamLead = inputOf(source);
    if (!upstreamLead) return { supply: source, ports };
    input = upstreamLead;
    returns = returnsOf(source);
  }
  return null;
}
export function loadPath(part, target) {
  return failed.has(part) ? null : powerPath(inputOf(part), returnsOf(part), target);
}
export function hasCommonGround({ supply }, board, target) {
  if (supply === board?.supply) return true;
  return reachesHeader(supply.querySelector('[data-port$="-common-ground"]'), target);
}
export function fanPower(path, board, target) {
  if (path) return hasCommonGround(path, board, target) ? "" : "Missing common ground · PWM and tach unavailable";
  return "Stopped · check power, return and ratings";
}
export function fanVoltages(part, target) {
  const terminal = target(inputOf(part));
  const supplyVolts = terminal ? supplyVoltage(terminal, target) : null;
  return { supplyVolts, ratedVolts: rating(readSettings(part).volts) };
}
