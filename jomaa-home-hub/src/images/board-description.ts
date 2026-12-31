import { readFileSync } from "node:fs";
import { PicoFeature } from "../pico-pins.js";
import { image, fan } from "./options.js";
import { flag, section, positive, text } from "../startup/schema.js";
import { imageCatalog } from "./catalog.js";
import { Fields, parseJson } from "../json.js";
import { releaseRoot } from "../settings.js";
type ButtonTarget = "fan" | "strip";
function header() {
  const pins = image.list("header");
  if (pins.length !== 40) throw new Error("Expected the 40-pin Pico header");
  const used = new Set<number>();
  const validated: (string | number)[] = [];
  for (const pin of pins) {
    if (typeof pin === "string" && pin.length > 0) validated.push(pin);
    else if (typeof pin === "number" && Number.isInteger(pin) && pin >= 0 && pin <= 28 && !used.has(pin)) {
      used.add(pin);
      validated.push(pin);
    } else throw new Error("Invalid or duplicate Pico header GPIO");
  }
  return Object.freeze(validated);
}
export const picoHeader = header();

export interface PicoWiring {
  sensor: { enabled: boolean; bus: number; sda: number; scl: number; address: number };
  fan: { enabled: boolean; pwm: number; tach: number | null };
  encoder: { enabled: boolean; clk: number; dt: number } & (
    { sw?: never; target?: never } | { sw: number; target?: ButtonTarget }
  );
  strip: { enabled: boolean; data: number; pixels: number; color: string };
  button?: { gpio: number; target: ButtonTarget };
}

function whole(value: unknown, path: string) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  throw new Error("Invalid integer " + path);
}
function numeric(value: unknown, path: string) {
  if (typeof value === "number") return value;
  throw new Error("Invalid number " + path);
}

const busPins = section({ id: whole, sda: whole, scl: whole }, true);
function streamPins() {
  const file = new URL("jomaa-home-hub/devices/pico-health/stream.json", releaseRoot);
  const stream = new Fields(parseJson(readFileSync(file, "utf8")), "Pico stream");
  const uart = section({ tx: whole, rx: whole }, true)(stream.value("espUart"), "espUart");
  const buses = stream.list("buses").map((value) => busPins(value, "I²C"));
  const i2cHz = positive(stream.value("frequencyHz"), "frequencyHz");
  return { buses, reserved: [uart.tx, uart.rx], i2cHz };
}
const { buses, reserved, i2cHz } = streamPins();
const simulation = section(
  {
    oled: section(
      {
        model: text,
        width: positive,
        height: positive,
        addresses: (raw: unknown) => {
          if (raw === null) return [];
          if (!Array.isArray(raw)) throw new Error("Invalid OLED addresses");
          return raw.map((item) => text(item, "OLED address"));
        },
      },
      true,
    ),
    minCelsius: numeric,
    maxCelsius: numeric,
    idleCelsius: numeric,
    fullCelsius: numeric,
    maxRpm: positive,
    maxFans: positive,
    maxEncoderSteps: positive,
    exampleFanVolts: numeric,
    inputDelayMilliseconds: positive,
  },
  true,
);
function output(id: unknown): ButtonTarget {
  if (id === PicoFeature.Fan) return "fan";
  if (id === PicoFeature.Strip) return "strip";
  throw new Error("Invalid momentary button output");
}

function buttonConfig(features: ReturnType<typeof imageCatalog>["features"]) {
  const definitions = new Map(features.map((feature) => [feature.id, feature]));
  if (Object.values(PicoFeature).some((feature) => !definitions.has(feature)))
    throw new Error("Invalid board feature catalog");
  const buttonTargets = definitions.get(PicoFeature.Button)?.requiresAny?.map(output) ?? [];
  const button = section({ gpio: whole, target: text }, true)(image.value("button"), "button");
  const target = buttonTargets.find((candidate) => candidate === button.target);
  if (!target) throw new Error("Invalid default button target");

  return { buttonTargets, button: { gpio: button.gpio, target } };
}
function sensorDefault() {
  const { bus, address } = section({ bus: whole, address: whole }, true)(image.value("sensor"), "sensor");
  const pins = buses.find((row) => row.id === bus);
  if (!pins) throw new Error("MCP9808 default bus is not configured");

  return { enabled: false, bus, sda: pins.sda, scl: pins.scl, address };
}
function duration(key: "signalActivityMilliseconds" | "pollMilliseconds") {
  return positive(image.value(key), key);
}
function readCatalog() {
  const catalog = imageCatalog(image);
  const controls = buttonConfig(catalog.features);
  const sensor = sensorDefault();
  const encoder = section({ clk: whole, dt: whole }, true)(image.value("encoder"), "encoder");
  const { gpio, pixels, color, ...strip } = section(
    { gpio: whole, pixels: positive, color: text, maxPixels: positive, supplyVolts: numeric },
    true,
  )(image.value("strip"), "strip");
  const { referenceVolts } = section({ referenceVolts: numeric }, true)(image.value("telemetry"), "telemetry");

  const defaults = {
    sensor,
    fan: { enabled: false, pwm: whole(fan.value("gpio"), "fan.gpio"), tach: fan.int("tachGpio") },
    encoder: { enabled: false, ...encoder },
    strip: { enabled: false, data: gpio, pixels, color },
  } satisfies PicoWiring;
  return {
    ...catalog,
    defaults,
    header: picoHeader,
    reserved,
    loggingBuses: buses,
    ...controls,
    strip,
    vsys: section({ minVolts: numeric, maxVolts: numeric }, true)(image.value("vsys"), "vsys"),
    simulation: {
      ...simulation(image.value("simulation"), "simulation"),
      i2cHz,
      pwmInverted: flag(fan.value("inverted"), "fan.inverted"),
      referenceVolts,
    },
    signalActivityMilliseconds: duration("signalActivityMilliseconds"),
    pollMilliseconds: duration("pollMilliseconds"),
  };
}

// Editors change their own wiring draft without mutating the installation defaults.
const configured = readCatalog();
export function wiringCatalog() {
  return structuredClone(configured);
}
