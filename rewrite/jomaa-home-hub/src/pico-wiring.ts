import { wiringCatalog, picoHeader, type PicoWiring } from "./images/board-description.js";
export { wiringCatalog, picoHeader, type PicoWiring };
import { Fields } from "./json.js";
import {
  PicoBoard,
  Signal,
  type WifiTransport,
  sensorAddresses,
  sensorPinsMatch,
  validPixelCount,
  wiringGroups,
  wiringParts,
} from "./pico-pins.js";

const rgbColor = /^#[0-9a-f]{6}$/;

export function picoDeviceWiring(
  value: unknown,
  transport: WifiTransport | null,
  features: readonly string[],
): PicoWiring {
  const reported = new Fields(value, "Pico device wiring").only(...wiringGroups).required("sensor", "fan");
  const catalog = wiringCatalog();
  const board = new PicoBoard(catalog, transport, features);
  const { defaults } = catalog;
  return installedWiring(
    {
      sensor: reported.value("sensor"),
      fan: reported.value("fan"),
      encoder:
        reported.has("encoder") || board.supports(wiringParts.encoder) ? reported.value("encoder") : defaults.encoder,
      strip: reported.has("strip") || board.supports(wiringParts.strip) ? reported.value("strip") : defaults.strip,
      ...(reported.has("button") ? { button: reported.value("button") } : {}),
    },
    board,
  );
}

function stripSettings(fields: Fields, maxPixels: number) {
  const pixels = fields.int("pixels");
  const color = fields.string("color");
  if (pixels === null || !validPixelCount(pixels, maxPixels) || !color || !rgbColor.test(color))
    throw new Error("Choose a valid WS2815 pixel count and RGB color");
  return { pixels, color };
}

export function stripReading(value: unknown) {
  const reading = new Fields(value, "WS2815 strip").only("gpio", "pixels", "color").required("gpio", "pixels", "color");
  const gpio = reading.int("gpio");
  if (gpio === null || !picoHeader.some((pin) => pin === gpio)) throw new Error("Invalid WS2815 data GPIO");
  return { gpio, ...stripSettings(reading, wiringCatalog().strip.maxPixels) };
}

export function encoderReading(value: unknown) {
  const reading = new Fields(value, "rotary encoder")
    .only("position", Signal.Clk, Signal.Dt, Signal.Sw, "clicks")
    .required("position", Signal.Clk, Signal.Dt);
  const position = reading.int("position");
  const clk = reading.int(Signal.Clk);
  const dt = reading.int(Signal.Dt);
  if (position === null || !Number.isSafeInteger(position) || (clk !== 0 && clk !== 1) || (dt !== 0 && dt !== 1))
    throw new Error("Invalid rotary encoder reading");
  if (!reading.has(Signal.Sw) && !reading.has("clicks")) return { position, clk, dt };
  const sw = reading.int(Signal.Sw);
  const clicks = reading.int("clicks");
  if ((sw !== 0 && sw !== 1) || clicks === null || clicks < 0) throw new Error("Invalid encoder switch reading");
  return { position, clk, dt, sw, clicks };
}

/** Installed functions can be disconnected without changing the image. */
export function configuredWiring(
  value: unknown,
  transport: WifiTransport | null,
  features: readonly string[],
): PicoWiring {
  return installedWiring(value, new PicoBoard(wiringCatalog(), transport, features));
}

function installedWiring(value: unknown, board: PicoBoard): PicoWiring {
  const wiring = readWiring(value, board);
  const problem = board.missingFeature(wiring);
  if (problem) throw new Error(problem);
  return wiring;
}

/** Explicit wiring for a new image must connect every selected function. */
export function imageWiring(value: unknown, transport: WifiTransport | null, features: readonly string[]): PicoWiring {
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
  const root = new Fields(value, "Pico wiring").only(...wiringGroups).required(...Object.keys(catalog.defaults));
  function part(group: keyof PicoWiring, name: string, ...keys: string[]) {
    return new Fields(root.value(group), name).only(...keys).required(...keys);
  }
  const sensor = part("sensor", "MCP9808", "enabled", "bus", ...wiringParts.sensor.signals, "address");
  const fan = part("fan", "PWM controller", "enabled", ...wiringParts.fan.signals);
  const encoder = new Fields(root.value("encoder"), "rotary encoder")
    .only("enabled", ...wiringParts.encoder.signals, "target")
    .required("enabled", Signal.Clk, Signal.Dt);
  const strip = part("strip", "WS2815 strip", "enabled", ...wiringParts.strip.signals, "pixels", "color");
  const enabled = (f: Fields) => {
    const value = f.value("enabled");
    if (typeof value !== "boolean") throw new Error("Enabled must be true or false");
    return value;
  };
  const pin = (f: Fields, key: Signal) => {
    const value = f.int(key);
    if (value === null || !picoHeader.some((gpio) => typeof gpio === "number" && gpio === value))
      throw new Error(`${key} must be a Pico header GPIO`);
    return value;
  };
  const bus = sensor.int("bus");
  const address = sensor.int("address");
  if ((bus !== 0 && bus !== 1) || address === null || !sensorAddresses.includes(address))
    throw new Error("Select I²C0 or I²C1 and an MCP9808 address from 0x18 to 0x1f");
  const result: PicoWiring = {
    sensor: { enabled: enabled(sensor), bus, sda: pin(sensor, Signal.Sda), scl: pin(sensor, Signal.Scl), address },
    fan: {
      enabled: enabled(fan),
      pwm: pin(fan, Signal.Pwm),
      tach: fan.value(Signal.Tach) === null ? null : pin(fan, Signal.Tach),
    },
    encoder: { enabled: enabled(encoder), clk: pin(encoder, Signal.Clk), dt: pin(encoder, Signal.Dt) },
    strip: { enabled: enabled(strip), data: pin(strip, Signal.Data), ...stripSettings(strip, catalog.strip.maxPixels) },
  };
  function buttonTarget(control: Fields) {
    const target = control.string("target");
    if (!board.validButtonTarget(result, target)) throw new Error("Choose an enabled button target");
    return target;
  }
  if (encoder.has(Signal.Sw)) {
    result.encoder = {
      ...result.encoder,
      sw: pin(encoder, Signal.Sw),
      ...(encoder.has("target") ? { target: buttonTarget(encoder) } : {}),
    };
  } else if (encoder.has("target")) throw new Error("Connect SW before choosing an encoder switch target");
  if (root.has("button")) {
    const button = new Fields(root.value("button"), "momentary button")
      .only("gpio", "target")
      .required("gpio", "target");
    result.button = { gpio: pin(button, Signal.Gpio), target: buttonTarget(button) };
  }
  if (!sensorPinsMatch(result.sensor)) throw new Error("SDA and SCL must support the selected hardware I²C bus");
  const problem = board.pins(result.sensor).conflict(result);
  if (problem) throw new Error(problem);
  return result;
}
