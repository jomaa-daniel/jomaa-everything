import { Fields } from "./json.js";
import type { PicoWiring, wiringCatalog } from "./pico-wiring.js";

export const Radio = { Native: "native", Esp8285: "esp8285" } as const;
export type WifiTransport = (typeof Radio)[keyof typeof Radio];

const transports: ReadonlySet<unknown> = new Set(Object.values(Radio));
export function isWifiTransport(value: unknown): value is WifiTransport {
  return transports.has(value);
}

/** The HTTP precondition identifies the installed image and its desired wiring revision. */
export function configurationTag({ installId, revision }: { installId: string; revision: number }) {
  return `"${installId}.${revision}"`;
}

export enum PicoFeature {
  Wifi = "wifi",
  Health = "health",
  Logging = "i2c",
  Sensor = "mcp9808",
  Fan = "fan",
  Encoder = "encoder",
  Strip = "ws2815",
  Button = "button",
}

export enum Signal {
  Sda = "sda",
  Scl = "scl",
  Pwm = "pwm",
  Tach = "tach",
  Clk = "clk",
  Dt = "dt",
  Sw = "sw",
  Data = "data",
  Gpio = "gpio",
}

function part<T extends object>(
  select: (wiring: PicoWiring) => T | undefined,
  feature: PicoFeature,
  name: string,
  required: (`${Signal}` & keyof T)[],
  optional: (`${Signal}` & keyof T)[] = [],
) {
  const signals = [...required, ...optional];
  function connection(wiring: PicoWiring) {
    const item = select(wiring);
    if (item && "enabled" in item && !item.enabled) return;
    return item;
  }
  return {
    name,
    feature,
    signals,
    active: (wiring: PicoWiring) => connection(wiring) !== undefined,
    connected(wiring: PicoWiring) {
      const item = connection(wiring);
      return item !== undefined && required.every((key) => Number.isInteger(item[key]));
    },
    pins(wiring: PicoWiring) {
      const item = connection(wiring);
      const assigned: number[] = [];
      if (item)
        for (const key of signals) {
          const value = item[key];
          if (typeof value === "number") assigned.push(value);
        }
      return assigned;
    },
  };
}

export const wiringParts = {
  sensor: part((w: PicoWiring) => w.sensor, PicoFeature.Sensor, "MCP9808", [Signal.Sda, Signal.Scl]),
  fan: part((w: PicoWiring) => w.fan, PicoFeature.Fan, "PWM control", [Signal.Pwm], [Signal.Tach]),
  encoder: part(
    (w: PicoWiring) => w.encoder,
    PicoFeature.Encoder,
    "Rotary encoder",
    [Signal.Clk, Signal.Dt],
    [Signal.Sw],
  ),
  strip: part((w: PicoWiring) => w.strip, PicoFeature.Strip, "WS2815", [Signal.Data]),
  button: part((w: PicoWiring) => w.button, PicoFeature.Button, "Momentary button", [Signal.Gpio]),
} satisfies Record<keyof PicoWiring, unknown>;
export const wiringGroups = Object.keys(wiringParts) as (keyof PicoWiring)[];

export const sensorAddresses = Array.from({ length: 8 }, (_, index) => 0x18 + index);

export function validSensorAddress(address: unknown): address is number {
  return sensorAddresses.some((candidate) => candidate === address);
}
export function validStripColor(color: unknown): color is string {
  return typeof color === "string" && /^#[0-9a-f]{6}$/.test(color);
}
export function validPixelCount(pixels: number, maxPixels: number): boolean {
  return Number.isInteger(pixels) && pixels >= 1 && pixels <= maxPixels;
}

export function pinBus(gpio: number): number {
  return Math.floor(gpio / 2) % 2;
}

/** The first wire may use either bus. Its partner must use the same one. */
export function supportsI2c(signal: Signal.Sda | Signal.Scl, gpio: number, bus: number | null): boolean {
  const parity = signal === Signal.Sda ? 0 : 1;
  if (gpio % 2 !== parity) return false;
  return bus === null || pinBus(gpio) === bus;
}

export function sensorPinsMatch({ bus, sda, scl }: PicoWiring["sensor"]): boolean {
  return supportsI2c(Signal.Sda, sda, bus) && supportsI2c(Signal.Scl, scl, bus);
}

type Catalog = ReturnType<typeof wiringCatalog>;

/** Stored drafts and submitted wiring have the same fields, including disabled components. */
export function wiringFields(value: unknown, catalog: Catalog) {
  const root = new Fields(value, "Pico wiring").only(...wiringGroups).required(...Object.keys(catalog.defaults));
  const section = (key: keyof PicoWiring, label = wiringParts[key].name) => new Fields(root.value(key), label);
  const { sensor, fan, encoder, strip, button } = wiringParts;
  return {
    sensor: section("sensor").exact("enabled", ...sensor.signals, "bus", "address"),
    fan: section("fan").exact("enabled", ...fan.signals),
    encoder: section("encoder", "rotary encoder")
      .only("enabled", ...encoder.signals, "target")
      .required("enabled", Signal.Clk, Signal.Dt),
    strip: section("strip").exact("enabled", ...strip.signals, "pixels", "color"),
    button: root.has("button") ? section("button", "momentary button").exact(...button.signals, "target") : null,
  };
}

export function enabledButtonTargets(catalog: Catalog, wiring: PicoWiring) {
  return catalog.buttonTargets.filter((key) => wiringParts[key].active(wiring));
}

export function validFeatures(values: unknown, catalog: Catalog["features"]): values is readonly string[] {
  if (!Array.isArray(values)) return false;
  const available = new Set(catalog.map((item) => item.id));
  for (const value of values) if (typeof value !== "string" || !available.delete(value)) return false;
  return true;
}
const parts = Object.values(wiringParts);

/** Capabilities and reserved GPIOs of one installed or simulated image. */
export class PicoBoard {
  readonly #installed: ReadonlySet<PicoFeature>;
  readonly transport: WifiTransport;

  constructor(
    readonly catalog: Catalog,
    transport: WifiTransport | null,
    features: readonly string[],
  ) {
    const radio = transport === null ? catalog.defaultWifiTransport : transport;
    if (!isWifiTransport(radio)) throw new Error("Invalid Pico transport");
    if (!validFeatures(features, catalog.features)) throw new Error("Invalid installed Pico features");
    this.transport = radio;
    const installed = new Set<PicoFeature>();
    for (const feature of Object.values(PicoFeature)) if (features.includes(feature)) installed.add(feature);
    this.#installed = installed;
  }

  supports(part: (typeof wiringParts)[keyof PicoWiring]): boolean {
    return this.#installed.has(part.feature);
  }

  get hasWiring(): boolean {
    return parts.some((part) => this.supports(part));
  }

  buttonTargets(wiring: PicoWiring) {
    return enabledButtonTargets(this.catalog, wiring);
  }

  validButtonTarget(wiring: PicoWiring, target: unknown): target is Catalog["buttonTargets"][number] {
    return this.buttonTargets(wiring).some((key) => key === target);
  }

  missingFeature(wiring: PicoWiring): string {
    const missing = parts.find((part) => part.active(wiring) && !this.supports(part));
    return missing ? missing.name + " is not imaged on this Pico" : "";
  }
  matchesImage(wiring: PicoWiring): boolean {
    return parts.every((part) => this.supports(part) === part.active(wiring));
  }
  /** Raw logging follows the sensor on its bus and uses the configured pins on the other buses. */
  pins(sensor: PicoWiring["sensor"]) {
    const { reserved, loggingBuses } = this.catalog;
    const radio = this.transport === Radio.Esp8285 ? reserved : [];
    const logging: number[] = [];
    if (this.#installed.has(PicoFeature.Logging)) {
      for (const { id, sda, scl } of loggingBuses) if (!sensor.enabled || sensor.bus !== id) logging.push(sda, scl);
    }
    const header = this.catalog.header;
    const availableForSensor = (gpio: number) =>
      typeof gpio === "number" && header.includes(gpio) && !radio.includes(gpio);
    return {
      radio,
      logging,
      availableForSensor,
      available: (gpio: number) => availableForSensor(gpio) && !logging.includes(gpio),
      conflict(wiring: PicoWiring) {
        const connections = parts.flatMap((part) => part.pins(wiring));
        const used = new Set(connections);
        if (used.size !== connections.length) return "Each connection needs a separate GPIO";
        if (radio.some((pin) => used.has(pin))) return "Leave the ESP8285 radio pins clear";
        if (logging.some((pin) => used.has(pin))) return "Leave the raw I²C logging pins clear";
        return "";
      },
    };
  }
}
