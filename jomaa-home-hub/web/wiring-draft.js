import { sameWiring } from "/debug/wiring-save.js";
import {
  Signal,
  enabledButtonTargets,
  pinBus,
  sensorPinsMatch,
  supportsI2c,
  validPixelCount,
  validSensorAddress,
  validStripColor,
  wiringFields,
  wiringGroups,
  wiringParts,
} from "/debug/pico-pins.js";

export function matchesBus(signal, gpio, partner) {
  return supportsI2c(signal, gpio, partner === null ? null : pinBus(partner));
}

function terminal(group, signal) {
  const part = wiringParts[group];
  const sensor = part === wiringParts.sensor;
  const toggle = signal === Signal.Sw;
  const assigned = (wiring) => (part.active(wiring) ? (wiring[group][signal] ?? null) : null);
  function accepts(wiring, board, gpio) {
    if (!board.supports(part)) return false;
    const taken = onPin(wiring, gpio);
    if (taken && taken.signal !== signal) return false;
    const pins = board.pins(wiring.sensor);
    if (!sensor) return pins.available(gpio);
    const { enabled, sda, scl } = wiring.sensor;
    const other = signal === Signal.Sda ? scl : sda;
    return pins.availableForSensor(gpio) && matchesBus(signal, gpio, enabled ? other : null);
  }
  function connection(wiring, board, gpio) {
    if (!accepts(wiring, board, gpio)) return null;
    return () => {
      if (!part.active(wiring) || assigned(wiring) !== null || !accepts(wiring, board, gpio)) return false;
      wiring[group][signal] = gpio;
      if (sensor) wiring.sensor.bus = pinBus(gpio);
      return true;
    };
  }
  function disconnect(wiring) {
    if (!toggle) wiring[group][signal] = null;
    else {
      delete wiring.encoder.sw;
      delete wiring.encoder.target;
    }
  }
  function restorable(wiring, catalog) {
    if (wiring[group] === undefined) return true;
    const gpio = wiring[group][signal];
    if (toggle && gpio === undefined) return true;
    if (gpio === null) return !toggle && (signal === Signal.Tach || part.active(wiring));
    return (
      Number.isInteger(gpio) &&
      catalog.header.includes(gpio) &&
      (!sensor || supportsI2c(signal, gpio, wiring.sensor.bus))
    );
  }
  return { group, signal, part, assigned, accepts, connection, disconnect, restorable };
}

export const terminals = wiringGroups.flatMap((group) =>
  wiringParts[group].signals.map((signal) => terminal(group, signal)),
);
export const terminalFor = (signal) => terminals.find((item) => item.signal === signal);
function onPin(wiring, gpio) {
  return Number.isInteger(gpio) ? terminals.find((item) => item.assigned(wiring) === gpio) : undefined;
}

const connections = [
  [
    wiringParts.sensor,
    "Connect both SDA and SCL to finish the temperature sensor.",
    "Choose SDA and SCL pins on the selected I²C bus.",
  ],
  [wiringParts.fan, "Connect PWM to finish the fan. Tach is optional.", "Choose available PWM and tach pins."],
  [wiringParts.encoder, "Connect both CLK and DT to finish the rotary encoder.", "Choose available CLK and DT pins."],
];
const pixelsValid = (strip, catalog) => validPixelCount(strip.pixels, catalog.strip.maxPixels);

function controlProblem(wiring, board, pins) {
  const { button, strip } = wiring;
  if (button) {
    if (!board.validButtonTarget(wiring, button.target)) return "Choose an enabled button target.";
    if (!pins.available(button.gpio)) return "Connect the button to an available GPIO.";
  }
  if (!strip.enabled) return;
  if (!pins.available(strip.data)) return "Connect DIN to an available GPIO.";
  if (!pixelsValid(strip, board.catalog)) return `Enter between 1 and ${board.catalog.strip.maxPixels} strip pixels.`;
}

function connectionProblem(wiring, board, pins) {
  const active = connections.filter(([part]) => part.active(wiring));
  for (const [part, incomplete] of active) if (!part.connected(wiring)) return incomplete;
  const { encoder, sensor } = wiring;
  if (encoder.enabled && encoder.target && !board.validButtonTarget(wiring, encoder.target))
    return "Choose an enabled output for SW.";
  for (const [part, , invalid] of active) {
    if (part === wiringParts.sensor && !sensorPinsMatch(sensor)) return invalid;
    if (part.pins(wiring).some((pin) => !pins.available(pin))) return invalid;
  }
}

export class WiringDraft {
  constructor(initial) {
    this.value = structuredClone(initial);
  }
  matches(wiring) {
    return sameWiring(this.value, wiring);
  }
  get sensorConnected() {
    return wiringParts.sensor.connected(this.value);
  }
  at(gpio) {
    return onPin(this.value, gpio);
  }

  static restorable(wiring, catalog) {
    try {
      wiringFields(wiring, catalog);
    } catch {
      return false;
    }
    const { sensor, strip, button, encoder } = wiring;
    if (!validSensorAddress(sensor.address) || !catalog.loggingBuses.some((bus) => bus.id === sensor.bus)) return false;
    if (!validStripColor(strip.color) || (!strip.enabled && !pixelsValid(strip, catalog))) return false;
    if (button && !catalog.buttonTargets.includes(button.target)) return false;
    if (
      encoder.target !== undefined &&
      (!Number.isInteger(encoder.sw) || !enabledButtonTargets(catalog, wiring).includes(encoder.target))
    )
      return false;
    return (
      Object.keys(catalog.defaults).every((key) => typeof wiring[key].enabled === "boolean") &&
      terminals.every((terminal) => terminal.restorable(wiring, catalog))
    );
  }
  problem(board) {
    const wiring = this.value;
    const missing = board.missingFeature(wiring);
    if (missing) return missing + ".";
    if (!validSensorAddress(wiring.sensor.address)) return "Choose a valid MCP9808 address.";
    if (!validStripColor(wiring.strip.color)) return "Choose a valid RGB color.";
    const pins = board.pins(wiring.sensor);
    const problem = controlProblem(wiring, board, pins) ?? connectionProblem(wiring, board, pins);
    if (problem) return problem;
    if (!WiringDraft.restorable(wiring, board.catalog)) return "Invalid wiring settings.";
    const conflict = pins.conflict(wiring);
    return conflict ? conflict + "." : "";
  }

  preview(board) {
    const wiring = this.value;
    const ready = structuredClone(board.catalog.defaults);
    for (const group of wiringGroups) {
      const part = wiringParts[group];
      if (!part.connected(wiring)) continue;
      if (part === wiringParts.sensor && !sensorPinsMatch(wiring.sensor)) continue;
      if (part === wiringParts.strip && !pixelsValid(wiring.strip, board.catalog)) continue;
      ready[group] = { ...wiring[group] };
    }
    const valid = (target) => board.validButtonTarget(ready, target);
    if (ready.encoder.target && !valid(ready.encoder.target)) delete ready.encoder.target;
    const targetReady = !!wiring.button && valid(wiring.button.target);
    if (!targetReady) delete ready.button;
    return { ready, targetReady };
  }
  add(group, board) {
    const part = wiringParts[group];
    const wiring = this.value;
    if (!board.supports(part) || part.active(wiring)) return;
    if (part === wiringParts.button) {
      const preferred = board.catalog.button.target;
      const targets = board.buttonTargets(wiring);
      wiring.button = { gpio: null, target: targets.includes(preferred) ? preferred : (targets[0] ?? preferred) };
    } else {
      wiring[group].enabled = true;
      part.signals.forEach((signal) => terminalFor(signal).disconnect(wiring));
    }
  }
  remove(group, baseline) {
    const wiring = this.value;
    const part = wiringParts[group];
    if (part === wiringParts.button || !Object.hasOwn(baseline, group)) delete wiring[group];
    else wiring[group] = { ...baseline[group], enabled: false };
    if (part === wiringParts.encoder) terminalFor(Signal.Sw).disconnect(wiring);
    if (wiring.encoder.target === group) delete wiring.encoder.target;
  }
  retarget(board, target) {
    if (!this.value.button || !board.validButtonTarget(this.value, target)) return false;
    this.value.button.target = target;
    return true;
  }
  setSwitchTarget(board, target) {
    const { encoder } = this.value;
    if (!encoder.enabled || !Number.isInteger(encoder.sw) || (target && !board.validButtonTarget(this.value, target)))
      return false;
    if (target) encoder.target = target;
    else delete encoder.target;
    return true;
  }
  setAddress(value) {
    if (validSensorAddress(value)) this.value.sensor.address = value;
  }
  setColor(value) {
    if (validStripColor(value)) this.value.strip.color = value;
  }
  setPixels(value) {
    this.value.strip.pixels = value;
  }
}
