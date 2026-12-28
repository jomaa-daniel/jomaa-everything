import { readFileSync } from "node:fs";
import { isWifiTransport, PicoFeature } from "../pico-pins.js";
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
    features: { id: string; label: string; requires: string[]; requiresAny?: string[] }[];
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
  const declared = new Map(config.features.map((item) => [item.id, item]));
  const outputs = new Map<string, ButtonTarget>([
    [PicoFeature.Fan, "fan"],
    [PicoFeature.Strip, "strip"],
  ]);
  if (declared.size !== config.features.length || Object.values(PicoFeature).some((id) => !declared.has(id)))
    throw new Error("Invalid board feature catalog");
  const buttonTargets = (declared.get(PicoFeature.Button)?.requiresAny ?? []).map((id) => {
    const target = outputs.get(id);
    if (!target) throw new Error("Invalid momentary button output");
    return target;
  });
  if (!buttonTargets.includes(config.button.target)) throw new Error("Invalid default button target");
  const bus = runtime.buses.find((item) => item.id === config.sensor.bus);
  if (!isWifiTransport(config.defaultWifiTransport)) throw new Error("Invalid default Pico transport");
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
    buttonTargets,
    button: { gpio: config.button.gpio, target: config.button.target },
    pollMilliseconds: config.pollMilliseconds,
    defaults: {
      sensor: { enabled: false, bus: bus.id, sda: bus.sda, scl: bus.scl, address: config.sensor.address },
      fan: { enabled: false, pwm: config.fan.gpio, tach: config.fan.tachGpio },
      encoder: { enabled: false, ...config.encoder },
      strip: { enabled: false, data: config.strip.gpio, pixels: config.strip.pixels, color: config.strip.color },
    } satisfies PicoWiring,
  };
}
