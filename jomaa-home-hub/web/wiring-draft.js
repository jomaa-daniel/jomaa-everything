import {
  Signal,
  pinBus,
  sensorPinsMatch,
  supportsI2c,
  validPixelCount,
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

function sensorConnected({ sensor }) {
  return sensor.enabled && Number.isInteger(sensor.sda) && Number.isInteger(sensor.scl);
}

function draftProblem(wiring, board) {
  const { sensor, fan, encoder, strip, button } = wiring;
  const missing = board.missingFeature(wiring);
  if (missing) return missing + ".";
  const pins = board.pins(sensor);
  if (button && !board.validButtonTarget(wiring, button.target)) return "Choose an enabled button target.";
  if (button && !pins.available(button.gpio)) return "Connect the button to an available GPIO.";
  if (strip.enabled && !pins.available(strip.data)) return "Connect DIN to an available GPIO.";
  if (strip.enabled && !validPixelCount(strip.pixels, board.catalog.strip.maxPixels))
    return `Enter between 1 and ${board.catalog.strip.maxPixels} strip pixels.`;
  if (sensor.enabled && !sensorConnected(wiring)) return "Connect both SDA and SCL to finish the temperature sensor.";
  if (fan.enabled && !Number.isInteger(fan.pwm)) return "Connect PWM to finish the fan. Tach is optional.";
  if (encoder.enabled && (!Number.isInteger(encoder.clk) || !Number.isInteger(encoder.dt)))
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
  const conflict = pins.conflict(wiring);
  return conflict ? conflict + "." : "";
}

// The simulator receives only complete connections. Fan tach and the encoder switch are optional.
function previewWiring(wiring, board, validPixels) {
  const defaults = board.catalog.defaults;
  const ready = structuredClone(wiring);
  for (const group of wiringGroups) {
    const part = wiringParts[group];
    const connected =
      part.active(wiring) &&
      part.signals.every(
        (signal) => signal === Signal.Tach || signal === Signal.Sw || Number.isInteger(wiring[group][signal]),
      );
    if (!connected || (part === wiringParts.strip && !validPixels)) {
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
  #wiring;
  constructor(value) {
    this.#wiring = structuredClone(value);
  }
  get value() {
    return this.#wiring;
  }
  get sensorConnected() {
    return sensorConnected(this.#wiring);
  }
  get button() {
    return this.#wiring.button;
  }
  get sensor() {
    return this.#wiring.sensor;
  }
  get strip() {
    return this.#wiring.strip;
  }
  at(gpio) {
    return onPin(this.#wiring, gpio);
  }
  assigned(terminal) {
    return terminal.assigned(this.#wiring);
  }
  connect(terminal, board, gpio) {
    return terminal.connection(this.#wiring, board, gpio);
  }
  disconnect(terminal) {
    terminal.disconnect(this.#wiring);
  }
  add(group, board) {
    const part = wiringParts[group];
    if (!board.supports(part) || part.active(this.#wiring)) return;
    addPart(this.#wiring, group, board);
  }
  remove(group, baseline) {
    if (Object.hasOwn(baseline, group) && wiringParts[group] !== wiringParts.button)
      this.#wiring[group] = { ...baseline[group], enabled: false };
    else delete this.#wiring[group];
    if (wiringParts[group] === wiringParts.encoder) this.disconnect(terminalFor(Signal.Sw));
    if (this.#wiring.encoder.target === group) delete this.#wiring.encoder.target;
  }
  retarget(board, target) {
    if (!this.button || !board.validButtonTarget(this.#wiring, target)) return false;
    this.button.target = target;
    return true;
  }
  setSwitchTarget(board, target) {
    const { encoder } = this.#wiring;
    if (!encoder.enabled || !Number.isInteger(encoder.sw)) return false;
    if (!target) delete encoder.target;
    else if (board.validButtonTarget(this.#wiring, target)) encoder.target = target;
    else return false;
    return true;
  }
  setAddress(address) {
    this.sensor.address = address;
  }
  setPixels(pixels) {
    this.strip.pixels = pixels;
  }
  setColor(color) {
    this.strip.color = color;
  }
  matches(value) {
    return JSON.stringify(this.#wiring) === JSON.stringify(value);
  }
  problem(board) {
    return draftProblem(this.#wiring, board);
  }
  preview(board, validPixels) {
    return previewWiring(this.#wiring, board, validPixels);
  }
}
