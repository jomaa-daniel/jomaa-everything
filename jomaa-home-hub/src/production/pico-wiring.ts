import { readFileSync } from "node:fs";
import { Fields } from "./json.js";
import { releaseRoot } from "./settings.js";

const rgbColor = /^#[0-9a-f]{6}$/;
const buttonTargets = ["fan", "strip"] as const;
type ButtonTarget = (typeof buttonTargets)[number];

export const picoHeader = [
  0,
  1,
  "GND",
  2,
  3,
  4,
  5,
  "GND",
  6,
  7,
  8,
  9,
  "GND",
  10,
  11,
  12,
  13,
  "GND",
  14,
  15,
  16,
  17,
  "GND",
  18,
  19,
  20,
  21,
  "GND",
  22,
  "RUN",
  26,
  27,
  "AGND",
  28,
  "ADC_VREF",
  "3V3",
  "3V3_EN",
  "GND",
  "VSYS",
  "VBUS",
] as const;

export function wiringFeatures(features: readonly string[], wiring: PicoWiring): void {
  if (wiring.sensor.enabled && !features.includes("mcp9808")) throw new Error("MCP9808 is not imaged on this Pico");
  if (wiring.fan.enabled && !features.includes("fan")) throw new Error("PWM control is not imaged on this Pico");
  if (wiring.encoder.enabled && !features.includes("encoder"))
    throw new Error("Rotary encoder is not imaged on this Pico");
  if (wiring.strip.enabled && !features.includes("ws2815")) throw new Error("WS2815 is not imaged on this Pico");
  if (wiring.button && !features.includes("button")) throw new Error("Momentary button is not imaged on this Pico");
}

export interface PicoWiring {
  sensor: { enabled: boolean; bus: number; sda: number; scl: number; address: number };
  fan: { enabled: boolean; pwm: number; tach: number | null };
  encoder: { enabled: boolean; clk: number; dt: number; sw?: number; target?: ButtonTarget };
  strip: { enabled: boolean; data: number; pixels: number; color: string };
  button?: { gpio: number; target: ButtonTarget };
}

export function picoDeviceWiring(value: unknown, transport: string | null, features: readonly string[]): PicoWiring {
  const reported = new Fields(value, "Pico device wiring")
    .only("sensor", "fan", "encoder", "strip", "button")
    .required("sensor", "fan");
  const { defaults } = wiringCatalog();
  const wiring = picoWiring(
    {
      sensor: reported.value("sensor"),
      fan: reported.value("fan"),
      encoder: reported.has("encoder") || features.includes("encoder") ? reported.value("encoder") : defaults.encoder,
      strip: reported.has("strip") || features.includes("ws2815") ? reported.value("strip") : defaults.strip,
      ...(reported.has("button") ? { button: reported.value("button") } : {}),
    },
    transport,
    features,
  );
  wiringFeatures(features, wiring);
  return wiring;
}

function stripSettings(fields: Fields, maxPixels: number) {
  const pixels = fields.int("pixels");
  const color = fields.string("color");
  if (pixels === null || pixels < 1 || pixels > maxPixels || !color || !rgbColor.test(color))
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
    .only("position", "clk", "dt", "sw", "clicks")
    .required("position", "clk", "dt");
  const position = reading.int("position");
  const clk = reading.int("clk");
  const dt = reading.int("dt");
  if (position === null || !Number.isSafeInteger(position) || (clk !== 0 && clk !== 1) || (dt !== 0 && dt !== 1))
    throw new Error("Invalid rotary encoder reading");
  if (!reading.has("sw") && !reading.has("clicks")) return { position, clk, dt };
  const sw = reading.int("sw");
  const clicks = reading.int("clicks");
  if ((sw !== 0 && sw !== 1) || clicks === null || !Number.isSafeInteger(clicks) || clicks < 0)
    throw new Error("Invalid encoder switch reading");
  return { position, clk, dt, sw, clicks };
}

export function wiringCatalog() {
  const config = JSON.parse(readFileSync(new URL("jomaa-images/config.json", releaseRoot), "utf8")) as {
    signalActivityMilliseconds: number;
    vsys: { minVolts: number; maxVolts: number };
    telemetry: { referenceVolts: number };
    simulation: {
      oled: { model: string; width: number; height: number; addresses: string[] };
      minCelsius: number;
      maxCelsius: number;
      idleCelsius: number;
      fullCelsius: number;
      maxRpm: number;
      exampleFanVolts: number;
      maxFans: number;
      maxEncoderSteps: number;
      inputDelayMilliseconds: number;
    };
    sensor: { bus: number; address: number };
    fan: { gpio: number; tachGpio: number | null; inverted: boolean };
    encoder: { clk: number; dt: number };
    button: NonNullable<PicoWiring["button"]>;
    strip: { gpio: number; pixels: number; color: string; maxPixels: number; supplyVolts: number };
    pollMilliseconds: number;
    defaultWifiTransport: string;
    features: { id: string; label: string; requires: string[] }[];
  };
  const runtime = JSON.parse(
    readFileSync(new URL("jomaa-home-hub/devices/pico-health/stream.json", releaseRoot), "utf8"),
  ) as {
    frequencyHz: number;
    buses: { id: number; sda: number; scl: number }[];
    espUart: { tx: number; rx: number };
  };
  const { minCelsius, maxCelsius, idleCelsius, fullCelsius, maxRpm, maxFans, inputDelayMilliseconds } =
    config.simulation;
  const bus = runtime.buses.find((item) => item.id === config.sensor.bus);
  if (!bus) throw new Error("MCP9808 default bus is not configured");
  return {
    signalActivityMilliseconds: config.signalActivityMilliseconds,
    simulation: {
      oled: config.simulation.oled,
      pwmInverted: config.fan.inverted,
      referenceVolts: config.telemetry.referenceVolts,
      i2cHz: runtime.frequencyHz,
      minCelsius,
      maxCelsius,
      idleCelsius,
      fullCelsius,
      maxRpm,
      exampleFanVolts: config.simulation.exampleFanVolts,
      maxFans,
      maxEncoderSteps: config.simulation.maxEncoderSteps,
      inputDelayMilliseconds,
    },
    features: config.features,
    defaultWifiTransport: config.defaultWifiTransport,
    vsys: config.vsys,
    header: picoHeader,
    reserved: [runtime.espUart.tx, runtime.espUart.rx],
    loggingBuses: runtime.buses.map(({ id, sda, scl }) => ({ id, sda, scl })),
    strip: { maxPixels: config.strip.maxPixels, supplyVolts: config.strip.supplyVolts },
    button: { gpio: config.button.gpio, target: config.button.target },
    buttonTargets,
    pollMilliseconds: config.pollMilliseconds,
    defaults: {
      sensor: { enabled: false, bus: bus.id, sda: bus.sda, scl: bus.scl, address: config.sensor.address },
      fan: { enabled: false, pwm: config.fan.gpio, tach: config.fan.tachGpio },
      encoder: { enabled: false, ...config.encoder },
      strip: { enabled: false, data: config.strip.gpio, pixels: config.strip.pixels, color: config.strip.color },
    } satisfies PicoWiring,
  };
}

export function picoWiring(value: unknown, transport: string | null, features: readonly string[] = []): PicoWiring {
  const catalog = wiringCatalog();
  const groups = ["sensor", "fan", "encoder", "strip"];
  const root = new Fields(value, "Pico wiring").only(...groups, "button").required(...groups);
  const sensor = new Fields(root.value("sensor"), "MCP9808")
    .only("enabled", "bus", "sda", "scl", "address")
    .required("enabled", "bus", "sda", "scl", "address");
  const fan = new Fields(root.value("fan"), "PWM controller")
    .only("enabled", "pwm", "tach")
    .required("enabled", "pwm", "tach");
  const encoder = new Fields(root.value("encoder"), "rotary encoder")
    .only("enabled", "clk", "dt", "sw", "target")
    .required("enabled", "clk", "dt");
  const strip = new Fields(root.value("strip"), "WS2815 strip")
    .only("enabled", "data", "pixels", "color")
    .required("enabled", "data", "pixels", "color");
  const enabled = (f: Fields) => {
    const value = f.value("enabled");
    if (typeof value !== "boolean") throw new Error("Enabled must be true or false");
    return value;
  };
  const pin = (f: Fields, key: string) => {
    const value = f.int(key);
    if (value === null || !picoHeader.some((gpio) => typeof gpio === "number" && gpio === value))
      throw new Error(`${key} must be a Pico header GPIO`);
    return value;
  };
  const bus = sensor.int("bus");
  const address = sensor.int("address");
  if ((bus !== 0 && bus !== 1) || address === null || address < 0x18 || address > 0x1f)
    throw new Error("Select I²C0 or I²C1 and an MCP9808 address from 0x18 to 0x1f");
  const result: PicoWiring = {
    sensor: { enabled: enabled(sensor), bus, sda: pin(sensor, "sda"), scl: pin(sensor, "scl"), address },
    fan: { enabled: enabled(fan), pwm: pin(fan, "pwm"), tach: fan.value("tach") === null ? null : pin(fan, "tach") },
    encoder: { enabled: enabled(encoder), clk: pin(encoder, "clk"), dt: pin(encoder, "dt") },
    strip: { enabled: enabled(strip), data: pin(strip, "data"), ...stripSettings(strip, catalog.strip.maxPixels) },
  };
  function buttonTarget(control: Fields) {
    const target = buttonTargets.find((group) => control.string("target") === group);
    if (!target || !result[target].enabled) throw new Error("Choose an enabled button target");
    return target;
  }
  if (encoder.has("sw")) result.encoder.sw = pin(encoder, "sw");
  if (encoder.has("target")) {
    if (!encoder.has("sw")) throw new Error("Connect SW before choosing an encoder switch target");
    result.encoder.target = buttonTarget(encoder);
  }
  if (root.has("button")) {
    const button = new Fields(root.value("button"), "momentary button")
      .only("gpio", "target")
      .required("gpio", "target");
    result.button = { gpio: pin(button, "gpio"), target: buttonTarget(button) };
  }
  if (
    result.sensor.sda % 2 !== 0 ||
    result.sensor.scl % 2 !== 1 ||
    Math.floor(result.sensor.sda / 2) % 2 !== bus ||
    Math.floor(result.sensor.scl / 2) % 2 !== bus
  )
    throw new Error("SDA and SCL must support the selected hardware I²C bus");
  const used = [
    ...(result.sensor.enabled ? [result.sensor.sda, result.sensor.scl] : []),
    ...(result.fan.enabled ? [result.fan.pwm, ...(result.fan.tach === null ? [] : [result.fan.tach])] : []),
    ...(result.encoder.enabled ? [result.encoder.clk, result.encoder.dt] : []),
    ...(result.encoder.enabled && result.encoder.sw !== undefined ? [result.encoder.sw] : []),
    ...(result.strip.enabled ? [result.strip.data] : []),
    ...(result.button ? [result.button.gpio] : []),
  ];
  if (new Set(used).size !== used.length) throw new Error("Each connection needs a separate GPIO");
  if ((transport ?? catalog.defaultWifiTransport) === "esp8285" && used.some((gpio) => catalog.reserved.includes(gpio)))
    throw new Error("Leave the ESP8285 radio pins clear");
  if (
    features.includes("i2c") &&
    catalog.loggingBuses.some(
      ({ id, sda, scl }) =>
        (!result.sensor.enabled || id !== result.sensor.bus) && (used.includes(sda) || used.includes(scl)),
    )
  )
    throw new Error("Leave the raw I²C logging pins clear");
  return result;
}
