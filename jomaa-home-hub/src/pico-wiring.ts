import { wiringCatalog, picoHeader, type PicoWiring } from "./images/board-description.js";
export { wiringCatalog, picoHeader, type PicoWiring };
import { Fields } from "./json.js";
import {
  PicoBoard,
  Signal,
  type WifiTransport,
  validSensorAddress,
  validStripColor,
  sensorPinsMatch,
  validPixelCount,
  wiringFields,
  wiringGroups,
  wiringParts,
} from "./pico-pins.js";

type ImageInputs = [value: unknown, transport: WifiTransport | null, features: readonly string[]];
export function picoDeviceWiring(...[value, transport, features]: ImageInputs) {
  const reported = new Fields(value, "Pico device wiring").only(...wiringGroups).required("sensor", "fan");
  const board = new PicoBoard(wiringCatalog(), transport, features);
  const fields: Partial<Record<keyof PicoWiring, unknown>> = {};
  for (const group of wiringGroups) {
    if (reported.has(group)) fields[group] = reported.value(group);
    else if (group !== "button")
      fields[group] = board.supports(wiringParts[group]) ? null : board.catalog.defaults[group];
  }
  return installedWiring(fields, board);
}

function stripSettings(fields: Fields, maxPixels: number) {
  const pixels = fields.int("pixels");
  const color = fields.string("color");
  if (pixels === null || !validPixelCount(pixels, maxPixels) || !validStripColor(color))
    throw new Error("Choose a valid WS2815 pixel count and RGB color");
  return { pixels, color };
}

function headerPin(value: number | null, problem: string): number {
  if (value !== null && picoHeader.includes(value)) return value;
  throw new Error(problem);
}

export function stripReading(value: unknown) {
  const strip = new Fields(value, "WS2815 strip").exact("gpio", "pixels", "color");
  const gpio = headerPin(strip.int(Signal.Gpio), "Invalid WS2815 data GPIO");
  return { gpio, ...stripSettings(strip, wiringCatalog().strip.maxPixels) };
}

export function encoderReading(value: unknown) {
  const reading = new Fields(value, "rotary encoder")
    .only("position", Signal.Clk, Signal.Dt, Signal.Sw, "clicks")
    .required("position", Signal.Clk, Signal.Dt);
  const level = (key: Signal.Clk | Signal.Dt | Signal.Sw, error: string) => {
    const bit = reading.int(key);
    if (bit !== 0 && bit !== 1) throw new Error(error);
    return bit;
  };
  const invalid = "Invalid rotary encoder reading";
  const position = reading.int("position");
  if (position === null) throw new Error(invalid);
  const state = { position, clk: level(Signal.Clk, invalid), dt: level(Signal.Dt, invalid) };
  if (!reading.has(Signal.Sw) && !reading.has("clicks")) return state;
  const switchError = "Invalid encoder switch reading";
  const sw = level(Signal.Sw, switchError);
  const clicks = reading.int("clicks");
  if (clicks === null || clicks < 0) throw new Error(switchError);
  return { ...state, sw, clicks };
}

/** Installed functions can be disconnected without changing the image. */
export function configuredWiring(...[value, transport, features]: ImageInputs) {
  return installedWiring(value, new PicoBoard(wiringCatalog(), transport, features));
}
function installedWiring(value: unknown, board: PicoBoard): PicoWiring {
  const wiring = readWiring(value, board);
  const problem = board.missingFeature(wiring);
  if (problem) throw new Error(problem);
  return wiring;
}

/** Explicit wiring for a new image must connect every selected function. */
export function imageWiring(...[value, transport, features]: ImageInputs) {
  const board = new PicoBoard(wiringCatalog(), transport, features);
  const wiring = readWiring(value, board);
  if (!board.matchesImage(wiring)) throw new Error("Wiring must match the selected functions");
  return wiring;
}

/** Virtual boards have no installed image or raw logging channels. */
export function simulatedWiring(value: unknown, transport: WifiTransport | null): PicoWiring {
  return readWiring(value, new PicoBoard(wiringCatalog(), transport, []));
}

function readWiring(value: unknown, board: PicoBoard): PicoWiring {
  const { catalog } = board;
  const { sensor, fan, encoder, strip, button } = wiringFields(value, catalog);
  function enabled(fields: Fields) {
    const value = fields.value("enabled");
    if (typeof value !== "boolean") throw new Error("Enabled must be true or false");
    return value;
  }
  function pin(fields: Fields, key: Signal) {
    return headerPin(fields.int(key), key + " must be a Pico header GPIO");
  }
  const bus = sensor.int("bus");
  const address = sensor.int("address");
  if ((bus !== 0 && bus !== 1) || !validSensorAddress(address))
    throw new Error("Select I²C0 or I²C1 and an MCP9808 address from 0x18 to 0x1f");
  const sensorWiring = {
    enabled: enabled(sensor),
    bus,
    sda: pin(sensor, Signal.Sda),
    scl: pin(sensor, Signal.Scl),
    address,
  };
  const fanWiring = {
    enabled: enabled(fan),
    pwm: pin(fan, Signal.Pwm),
    tach: fan.value(Signal.Tach) === null ? null : pin(fan, Signal.Tach),
  };
  const rotary = { enabled: enabled(encoder), clk: pin(encoder, Signal.Clk), dt: pin(encoder, Signal.Dt) };
  const leds = {
    enabled: enabled(strip),
    data: pin(strip, Signal.Data),
    ...stripSettings(strip, catalog.strip.maxPixels),
  };
  const result: PicoWiring = { sensor: sensorWiring, fan: fanWiring, encoder: rotary, strip: leds };
  function buttonTarget(control: Fields) {
    const target = control.string("target");
    if (!board.validButtonTarget(result, target)) throw new Error("Choose an enabled button target");
    return target;
  }
  if (encoder.has(Signal.Sw)) {
    const sw = pin(encoder, Signal.Sw);
    result.encoder = encoder.has("target") ? { ...rotary, sw, target: buttonTarget(encoder) } : { ...rotary, sw };
  } else if (encoder.has("target")) throw new Error("Connect SW before choosing an encoder switch target");
  if (button) result.button = { gpio: pin(button, Signal.Gpio), target: buttonTarget(button) };
  if (!sensorPinsMatch(result.sensor)) throw new Error("SDA and SCL must support the selected hardware I²C bus");
  const problem = board.pins(result.sensor).conflict(result);
  if (problem) throw new Error(problem);
  return result;
}
