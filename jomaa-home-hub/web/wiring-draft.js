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

class Terminal {
  constructor(group, signal) {
    this.group = group;
    this.part = wiringParts[group];
    this.signal = signal;
  }

  assigned(wiring) {
    const part = wiring[this.group];
    return this.part.active(wiring) ? (part[this.signal] ?? null) : null;
  }

  disconnect(wiring) {
    wiring[this.group][this.signal] = null;
  }

  connection(wiring, board, gpio) {
    if (!board.supports(this.part) || !this.accepts(wiring, board.pins(wiring.sensor), gpio)) return null;
    const taken = onPin(wiring, gpio);
    if (taken && taken !== this) return null;
    return () => {
      if (!this.part.active(wiring) || this.assigned(wiring) !== null || onPin(wiring, gpio)) return false;
      if (!this.accepts(wiring, board.pins(wiring.sensor), gpio)) return false;
      this.connect(wiring, gpio);
      return true;
    };
  }

  accepts(wiring, pins, gpio) {
    return pins.available(gpio);
  }

  connect(wiring, gpio) {
    wiring[this.group][this.signal] = gpio;
  }
}

class SensorTerminal extends Terminal {
  accepts({ sensor }, pins, gpio) {
    const partner = this.signal === Signal.Sda ? sensor.scl : sensor.sda;
    return pins.availableForSensor(gpio) && matchesBus(this.signal, gpio, sensor.enabled ? partner : null);
  }

  connect(wiring, gpio) {
    super.connect(wiring, gpio);
    wiring.sensor.bus = pinBus(gpio);
  }
}

class EncoderSwitch extends Terminal {
  disconnect({ encoder }) {
    delete encoder.sw;
    delete encoder.target;
  }
}

export const terminals = wiringGroups.flatMap((group) => {
  const part = wiringParts[group];
  return part.signals.map((signal) => {
    if (part === wiringParts.sensor) return new SensorTerminal(group, signal);
    if (signal === Signal.Sw) return new EncoderSwitch(group, signal);
    return new Terminal(group, signal);
  });
});
const bySignal = new Map(terminals.map((terminal) => [terminal.signal, terminal]));
export const terminalFor = (signal) => bySignal.get(signal);

function onPin(wiring, gpio) {
  return terminals.find((terminal) => terminal.assigned(wiring) === gpio);
}

function addPart(wiring, group, board) {
  if (wiringParts[group] === wiringParts.button) {
    const { target } = board.catalog.button;
    wiring.button = {
      gpio: null,
      target: board.validButtonTarget(wiring, target) ? target : (board.buttonTargets(wiring)[0] ?? target),
    };
  } else wiring[group].enabled = true;
  for (const terminal of terminals) if (terminal.group === group) terminal.disconnect(wiring);
}

function draftProblem(wiring, board) {
  const { sensor, fan, encoder, strip, button } = wiring;
  const missing = board.missingFeature(wiring);
  if (missing) return missing + ".";
  const pins = board.pins(sensor);
  if (!validSensorAddress(sensor.address)) return "Choose a valid MCP9808 address.";
  if (!validStripColor(strip.color)) return "Choose a valid RGB color.";
  if (button && !board.validButtonTarget(wiring, button.target)) return "Choose an enabled button target.";
  if (button && !pins.available(button.gpio)) return "Connect the button to an available GPIO.";
  if (strip.enabled && !pins.available(strip.data)) return "Connect DIN to an available GPIO.";
  if (strip.enabled && !validPixelCount(strip.pixels, board.catalog.strip.maxPixels))
    return `Enter between 1 and ${board.catalog.strip.maxPixels} strip pixels.`;
  if (sensor.enabled && !wiringParts.sensor.connected(wiring))
    return "Connect both SDA and SCL to finish the temperature sensor.";
  if (fan.enabled && !wiringParts.fan.connected(wiring)) return "Connect PWM to finish the fan. Tach is optional.";
  if (encoder.enabled && !wiringParts.encoder.connected(wiring))
    return "Connect both CLK and DT to finish the rotary encoder.";
  if (encoder.enabled && encoder.target && !board.validButtonTarget(wiring, encoder.target))
    return "Choose an enabled output for SW.";
  if (sensor.enabled && (!sensorPinsMatch(sensor) || !pins.available(sensor.sda) || !pins.available(sensor.scl)))
    return "Choose SDA and SCL pins on the selected I²C bus.";
  if (fan.enabled && (!pins.available(fan.pwm) || (fan.tach !== null && !pins.available(fan.tach))))
    return "Choose available PWM and tach pins.";
  if (
    encoder.enabled &&
    (!pins.available(encoder.clk) ||
      !pins.available(encoder.dt) ||
      (encoder.sw !== undefined && !pins.available(encoder.sw)))
  )
    return "Choose available CLK and DT pins.";
  if (!WiringDraft.restorable(wiring, board.catalog)) return "Invalid wiring settings.";
  const conflict = pins.conflict(wiring);
  return conflict ? conflict + "." : "";
}

// The simulator receives only complete connections. Fan tach and the encoder switch are optional.
function previewWiring(wiring, board) {
  const validPixels = validPixelCount(wiring.strip.pixels, board.catalog.strip.maxPixels);
  const defaults = board.catalog.defaults;
  const ready = structuredClone(wiring);
  for (const group of wiringGroups) {
    const part = wiringParts[group];
    if (
      !part.connected(wiring) ||
      (part === wiringParts.strip && !validPixels) ||
      (part === wiringParts.sensor && !sensorPinsMatch(wiring.sensor))
    ) {
      if (Object.hasOwn(defaults, group)) ready[group] = defaults[group];
      else delete ready[group];
    }
  }
  if (ready.encoder.target && !board.validButtonTarget(ready, ready.encoder.target)) delete ready.encoder.target;
  const targetReady = Boolean(wiring.button && board.validButtonTarget(ready, wiring.button.target));
  if (!targetReady) delete ready.button;
  return { ready, targetReady };
}

/** Editable connections for one board. Snapshots and previews never share live hardware state. */
export class WiringDraft {
  /** Draft pins may be disconnected. Unknown addresses, signals and outputs cannot be edited safely. */
  static restorable(wiring, catalog) {
    if (!wiring) return false;
    try {
      wiringFields(wiring, catalog);
    } catch {
      return false;
    }
    if (!validSensorAddress(wiring.sensor.address) || !validStripColor(wiring.strip.color)) return false;
    if (!wiring.strip.enabled && !validPixelCount(wiring.strip.pixels, catalog.strip.maxPixels)) return false;
    if (!catalog.loggingBuses.some(({ id }) => id === wiring.sensor.bus)) return false;
    for (const group of Object.keys(catalog.defaults)) {
      if (typeof wiring[group]?.enabled !== "boolean") return false;
    }
    for (const [group, part] of Object.entries(wiringParts)) {
      const component = wiring[group];
      if (component === undefined) continue;
      for (const signal of part.signals) {
        const pin = component[signal];
        if (signal === Signal.Sw && pin === undefined) continue;
        if (pin === null && (signal === Signal.Tach || (part.active(wiring) && signal !== Signal.Sw))) continue;
        if (!Number.isInteger(pin) || !catalog.header.includes(pin)) return false;
        if (part === wiringParts.sensor && !supportsI2c(signal, pin, wiring.sensor.bus)) return false;
      }
    }
    if (wiring.button && !catalog.buttonTargets.includes(wiring.button.target)) return false;
    const { sw, target } = wiring.encoder;
    return target === undefined || (Number.isInteger(sw) && enabledButtonTargets(catalog, wiring).includes(target));
  }
  constructor(value) {
    this.value = structuredClone(value);
  }
  get sensorConnected() {
    return wiringParts.sensor.connected(this.value);
  }
  at(gpio) {
    return onPin(this.value, gpio);
  }
  add(group, board) {
    const part = wiringParts[group];
    if (!board.supports(part) || part.active(this.value)) return;
    addPart(this.value, group, board);
  }
  remove(group, baseline) {
    if (Object.hasOwn(baseline, group) && wiringParts[group] !== wiringParts.button)
      this.value[group] = { ...baseline[group], enabled: false };
    else delete this.value[group];
    if (wiringParts[group] === wiringParts.encoder) terminalFor(Signal.Sw).disconnect(this.value);
    if (this.value.encoder.target === group) delete this.value.encoder.target;
  }
  retarget(board, target) {
    const { button } = this.value;
    if (!button || !board.validButtonTarget(this.value, target)) return false;
    button.target = target;
    return true;
  }
  setSwitchTarget(board, target) {
    const { encoder } = this.value;
    if (!encoder.enabled || !Number.isInteger(encoder.sw)) return false;
    if (!target) delete encoder.target;
    else if (board.validButtonTarget(this.value, target)) encoder.target = target;
    else return false;
    return true;
  }
  setAddress(address) {
    if (validSensorAddress(address)) this.value.sensor.address = address;
  }
  setPixels(pixels) {
    this.value.strip.pixels = pixels;
  }
  setColor(color) {
    if (validStripColor(color)) this.value.strip.color = color;
  }
  matches(value) {
    return sameWiring(this.value, value);
  }
  problem(board) {
    return draftProblem(this.value, board);
  }
  preview(board) {
    return previewWiring(this.value, board);
  }
}
