import { readFileSync } from "node:fs";
import { PicoFeature } from "../pico-pins.js";
import { imageConfig, ImageSection } from "./options.js";
import { imageCatalog } from "./catalog.js";
import { parseJson } from "../json.js";
import { releaseRoot } from "../settings.js";
type ButtonTarget = "fan" | "strip";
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

export interface PicoWiring {
  sensor: { enabled: boolean; bus: number; sda: number; scl: number; address: number };
  fan: { enabled: boolean; pwm: number; tach: number | null };
  encoder: { enabled: boolean; clk: number; dt: number } & (
    { sw?: never; target?: never } | { sw: number; target?: ButtonTarget }
  );
  strip: { enabled: boolean; data: number; pixels: number; color: string };
  button?: { gpio: number; target: ButtonTarget };
}

function streamPins() {
  const path = new URL("jomaa-home-hub/devices/pico-health/stream.json", releaseRoot);
  const stream = new ImageSection(parseJson(readFileSync(path, "utf8")), "Pico stream");
  const radio = stream.child("espUart");
  const buses = stream.list("buses").map((row) => {
    const channel = new ImageSection(row, "I²C");
    return { id: channel.whole("id"), sda: channel.whole("sda"), scl: channel.whole("scl") };
  });
  return { buses, reserved: [radio.whole("tx"), radio.whole("rx")], i2cHz: stream.positive("frequencyHz") };
}

function simulation(source: ImageSection, i2cHz: number) {
  const limits = source.child("simulation");
  const screen = limits.child("oled");
  const addresses = screen.list("addresses").map((address) => {
    if (typeof address !== "string") throw new Error("Invalid OLED address");
    return address;
  });
  return {
    oled: {
      model: screen.text("model"),
      width: screen.positive("width"),
      height: screen.positive("height"),
      addresses,
    },
    i2cHz,
    pwmInverted: source.child("fan").flag("inverted"),
    referenceVolts: source.child("telemetry").numeric("referenceVolts"),
    minCelsius: limits.numeric("minCelsius"),
    maxCelsius: limits.numeric("maxCelsius"),
    idleCelsius: limits.numeric("idleCelsius"),
    fullCelsius: limits.numeric("fullCelsius"),
    maxRpm: limits.positive("maxRpm"),
    maxFans: limits.positive("maxFans"),
    maxEncoderSteps: limits.positive("maxEncoderSteps"),
    exampleFanVolts: limits.numeric("exampleFanVolts"),
    inputDelayMilliseconds: limits.positive("inputDelayMilliseconds"),
  };
}

function output(id: unknown): ButtonTarget {
  if (id === PicoFeature.Fan) return "fan";
  if (id === PicoFeature.Strip) return "strip";
  throw new Error("Invalid momentary button output");
}

export function wiringCatalog() {
  const source = imageConfig();
  const catalog = imageCatalog(source);
  const definitions = new Map(catalog.features.map((item) => [item.id, item]));
  for (const feature of Object.values(PicoFeature))
    if (!definitions.has(feature)) throw new Error("Invalid board feature catalog");
  const buttonTargets = definitions.get(PicoFeature.Button)?.requiresAny?.map(output) ?? [];
  const button = source.child("button");
  const selected = button.text("target");
  const target = buttonTargets.find((candidate) => candidate === selected);
  if (!target) throw new Error("Invalid default button target");
  const { buses, reserved, i2cHz } = streamPins();
  const hardware = source.child("sensor");
  const busId = hardware.whole("bus");
  const bus = buses.find((item) => item.id === busId);
  if (!bus) throw new Error("MCP9808 default bus is not configured");
  const fan = source.child("fan");
  const encoder = source.child("encoder");
  const strip = source.child("strip");
  const vsys = source.child("vsys");
  const defaults = {
    sensor: { enabled: false, bus: busId, sda: bus.sda, scl: bus.scl, address: hardware.whole("address") },
    fan: { enabled: false, pwm: fan.whole("gpio"), tach: fan.int("tachGpio") },
    encoder: { enabled: false, clk: encoder.whole("clk"), dt: encoder.whole("dt") },
    strip: { enabled: false, data: strip.whole("gpio"), pixels: strip.positive("pixels"), color: strip.text("color") },
  } satisfies PicoWiring;
  return {
    ...catalog,
    defaults,
    header: picoHeader,
    reserved,
    loggingBuses: buses,
    buttonTargets,
    button: { gpio: button.whole("gpio"), target },
    strip: { maxPixels: strip.positive("maxPixels"), supplyVolts: strip.numeric("supplyVolts") },
    vsys: { minVolts: vsys.numeric("minVolts"), maxVolts: vsys.numeric("maxVolts") },
    simulation: simulation(source, i2cHz),
    signalActivityMilliseconds: source.positive("signalActivityMilliseconds"),
    pollMilliseconds: source.positive("pollMilliseconds"),
  };
}
