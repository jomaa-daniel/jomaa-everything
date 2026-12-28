import { readSettings } from "/manage/circuit.js";
import { pinBus } from "/debug/pico-pins.js";
const failures = new WeakMap();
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
export function updateReadings(parts, target, gpioFor, referenceVolts) {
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
    let info = "",
      inputLimit = "";
    if (invalid) issues.push("Enter positive ratings.");
    if (kind === "switch") {
      const closed = settings.closed;
      part
        .querySelector(".toggle")
        .setAttribute("aria-label", closed ? "Switch on · click to open" : "Switch off · click to close");
    }
    if (kind === "pot") {
      part.style.setProperty("--knob-angle", (Number(settings.position) - 50) * 2.7 + "deg");
      info = `${settings.position}% · ${((Number(settings.position) * referenceVolts) / 100).toFixed(2)} V at 3V3`;
    }
    if (kind === "oled") {
      const data = gpioFor(part.querySelector('[data-kind="sda"]'));
      const clock = gpioFor(part.querySelector('[data-kind="scl"]'));
      info = data !== null && clock !== null ? "I²C" + pinBus(data) + " · " + settings.address : "Connect SDA and SCL";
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
          if (volts && out && volts > out) issues.push("Fan voltage mismatch.");
          if (volts && out && volts < out) inputLimit = "Below fan voltage rating.";
          if (amps && draw && draw > amps) issues.push("Fan exceeds current rating.");
        }
        if (kind === "buck" || kind === "boost") {
          if (volts && out && (kind === "buck" ? out >= volts : out <= volts))
            issues.push(kind === "buck" ? "Buck output must be lower." : "Boost output must be higher.");
          if (volts && amps && out && draw && out * draw > volts * amps)
            inputLimit = "Input power limits available output.";
        }
      }
    }
    if (kind === "switch") info = settings.closed ? "On · closed" : "Off · open";
    if (["supply", "pd", "buck", "boost"].includes(kind) && settings.volts) {
      const rating = settings.volts + " V" + (settings.amps ? " · " + settings.amps + " A" : "");
      info = kind === "buck" || kind === "boost" ? (info ? info + " → " : "") + rating : rating;
    }
    const text = [info, inputLimit, ...issues].filter(Boolean).join(" · ");
    if (note.textContent !== text) note.textContent = text;
    failures.set(part, issues.length > 0);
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
    if (overloaded) {
      failures.set(source, true);
      note.classList.add("warning");
    }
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
    if (!source || off || seen.has(source) || failures.get(source)) return null;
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
  if (failures.get(part)) return null;
  return powerPath(
    powerInput(part),
    [...part.querySelectorAll('[data-port="fan-ground"],[data-kind="return"][data-port]')],
    target,
  );
}

export function fanPower(path, board, target) {
  if (!path) return "Stopped · check power, return and ratings";
  if (hasCommonGround(path, board, target)) return "";
  return "Missing common ground · PWM and tach unavailable";
}

export function fanVoltages(part, target) {
  const output = target(powerInput(part));
  return { supplyVolts: output ? supplyVoltage(output, target) : null, ratedVolts: positive(part, "volts") };
}

export function hasCommonGround(path, board, target) {
  const common = path.supply.querySelector('[data-port$="-common-ground"]');
  return board?.supply === path.supply || reachesHeader(common, target);
}
