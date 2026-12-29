import { Fields } from "./json.js";
import type { PicoWiring, wiringCatalog } from "./pico-wiring.js";

export const Radio = { Native: "native", Esp8285: "esp8285" } as const;
export type WifiTransport = (typeof Radio)[keyof typeof Radio];

export function isWifiTransport(value: unknown): value is WifiTransport {
  return Object.values(Radio).some((radio) => radio === value);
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
  function present(wiring: PicoWiring) {
    const value = select(wiring);
    return value && (!("enabled" in value) || value.enabled) ? value : undefined;
  }
  return {
    feature,
    name,
    signals,
    active: (wiring: PicoWiring) => !!present(wiring),
    connected(wiring: PicoWiring) {
      const value = present(wiring);
      return !!value && required.every((key) => Number.isInteger(value[key]));
    },
    pins(wiring: PicoWiring) {
      const connection = present(wiring);
      if (!connection) return [];
      return signals.flatMap((signal) => {
        const pin = connection[signal];
        return typeof pin === "number" ? [pin] : [];
      });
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
  return typeof address === "number" && sensorAddresses.includes(address);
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
  return gpio % 2 === (signal === Signal.Sda ? 0 : 1) && (bus === null || pinBus(gpio) === bus);
}

export function sensorPinsMatch({ bus, sda, scl }: PicoWiring["sensor"]): boolean {
  return supportsI2c(Signal.Sda, sda, bus) && supportsI2c(Signal.Scl, scl, bus);
}

type Catalog = ReturnType<typeof wiringCatalog>;

/** Stored drafts and submitted wiring have the same fields, including disabled components. */
export function wiringFields(value: unknown, catalog: Catalog) {
  const root = new Fields(value, "Pico wiring").only(...wiringGroups).required(...Object.keys(catalog.defaults));
  function part(group: keyof PicoWiring, ...keys: string[]) {
    const definition = wiringParts[group];
    return new Fields(root.value(group), definition.name).exact("enabled", ...definition.signals, ...keys);
  }
  const sensor = part("sensor", "bus", "address");
  const fan = part("fan");
  const encoder = new Fields(root.value("encoder"), "rotary encoder")
    .only("enabled", ...wiringParts.encoder.signals, "target")
    .required("enabled", Signal.Clk, Signal.Dt);
  const strip = part("strip", "pixels", "color");
  const button = root.has("button")
    ? new Fields(root.value("button"), "momentary button").exact("gpio", "target")
    : null;
  return { sensor, fan, encoder, strip, button };
}

export function enabledButtonTargets(catalog: Catalog, wiring: PicoWiring) {
  return catalog.buttonTargets.filter((key) => wiringParts[key].active(wiring));
}

export function validFeatures(values: unknown, catalog: Catalog["features"]): values is readonly string[] {
  return (
    Array.isArray(values) &&
    new Set(values).size === values.length &&
    values.every((value) => typeof value === "string" && catalog.some(({ id }) => id === value))
  );
}

/** Capabilities and reserved GPIOs of one installed or simulated image. */
export class PicoBoard {
  readonly #installed: ReadonlySet<string>;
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
    this.#installed = new Set(features);
  }

  supports(part: (typeof wiringParts)[keyof PicoWiring]): boolean {
    return this.#installed.has(part.feature);
  }

  get hasWiring(): boolean {
    return Object.values(wiringParts).some((part) => this.supports(part));
  }

  buttonTargets(wiring: PicoWiring) {
    return enabledButtonTargets(this.catalog, wiring);
  }

  validButtonTarget(wiring: PicoWiring, target: unknown): target is Catalog["buttonTargets"][number] {
    return this.buttonTargets(wiring).some((key) => key === target);
  }

  missingFeature(wiring: PicoWiring): string {
    const missing = wiringGroups.find(
      (group) => wiringParts[group].active(wiring) && !this.supports(wiringParts[group]),
    );
    return missing ? wiringParts[missing].name + " is not imaged on this Pico" : "";
  }

  matchesImage(wiring: PicoWiring): boolean {
    return wiringGroups.every((group) => wiringParts[group].active(wiring) === this.supports(wiringParts[group]));
  }

  /** Raw logging follows the sensor on its bus and uses the configured pins on the other buses. */
  pins(sensor: PicoWiring["sensor"]) {
    const radio = this.transport === Radio.Esp8285 ? this.catalog.reserved : [];
    const logging = this.#installed.has(PicoFeature.Logging)
      ? this.catalog.loggingBuses
          .filter(({ id }) => !sensor.enabled || id !== sensor.bus)
          .flatMap(({ sda, scl }) => [sda, scl])
      : [];
    return new BoardPins(this.catalog.header, radio, logging);
  }
}

class BoardPins {
  constructor(
    private readonly header: Catalog["header"],
    readonly radio: readonly number[],
    readonly logging: readonly number[],
  ) {}

  available(gpio: number): boolean {
    return this.availableForSensor(gpio) && !this.logging.includes(gpio);
  }

  /** Moving the sensor also moves raw logging on the selected bus. */
  availableForSensor(gpio: number): boolean {
    return typeof gpio === "number" && this.header.some((pin) => pin === gpio) && !this.radio.includes(gpio);
  }

  conflict(wiring: PicoWiring): string {
    const used = Object.values(wiringParts).flatMap((part) => part.pins(wiring));
    if (new Set(used).size !== used.length) return "Each connection needs a separate GPIO";
    if (used.some((gpio) => this.radio.includes(gpio))) return "Leave the ESP8285 radio pins clear";
    if (used.some((gpio) => this.logging.includes(gpio))) return "Leave the raw I²C logging pins clear";
    return "";
  }
}
