import { readFileSync } from "node:fs";
import { Fields } from "./json.js";
import { releaseRoot } from "./settings.js";

export const requiredImageFeatures = ["health", "wifi", "ota"] as const;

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
  if (
    features.includes("i2c") &&
    wiring.fan.enabled &&
    wiringCatalog().buses.some((bus) =>
      [bus.sda, bus.scl].some((pin) => pin === wiring.fan.pwm || pin === wiring.fan.tach),
    )
  )
    throw new Error("PWM or tach overlaps an imaged I²C bus");
}

export interface PicoWiring {
  sensor: { enabled: boolean; bus: number; sda: number; scl: number; address: number };
  fan: { enabled: boolean; pwm: number; tach: number | null };
}

export function wiringCatalog() {
  const config = JSON.parse(readFileSync(new URL("jomaa-images/config.json", releaseRoot), "utf8")) as {
    sensor: { bus: number; address: number };
    fan: { gpio: number; tachGpio: number | null; frequencyHz: number };
    pollMilliseconds: number;
    defaultWifiTransport: string;
    features: { id: string; label: string; requires: string[] }[];
  };
  const runtime = JSON.parse(
    readFileSync(new URL("jomaa-home-hub/devices/pico-health/stream.json", releaseRoot), "utf8"),
  ) as {
    buses: { id: number; sda: number; scl: number }[];
    espUart: { tx: number; rx: number };
  };
  const bus = runtime.buses.find((item) => item.id === config.sensor.bus);
  if (!bus) throw new Error("MCP9808 default bus is not configured");
  return {
    features: config.features,
    pwmFrequencyHz: config.fan.frequencyHz,
    buses: runtime.buses,
    defaultWifiTransport: config.defaultWifiTransport,
    header: picoHeader,
    reserved: [runtime.espUart.tx, runtime.espUart.rx],
    pollMilliseconds: config.pollMilliseconds,
    defaults: {
      sensor: { enabled: false, bus: bus.id, sda: bus.sda, scl: bus.scl, address: config.sensor.address },
      fan: { enabled: false, pwm: config.fan.gpio, tach: config.fan.tachGpio },
    } satisfies PicoWiring,
  };
}

export function picoWiring(value: unknown, transport: string | null): PicoWiring {
  const root = new Fields(value, "Pico wiring").only("sensor", "fan").required("sensor", "fan");
  const sensor = new Fields(root.value("sensor"), "MCP9808")
    .only("enabled", "bus", "sda", "scl", "address")
    .required("enabled", "bus", "sda", "scl", "address");
  const fan = new Fields(root.value("fan"), "PWM controller")
    .only("enabled", "pwm", "tach")
    .required("enabled", "pwm", "tach");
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
  };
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
  ];
  if (new Set(used).size !== used.length) throw new Error("Each connection needs a separate GPIO");
  if (transport === "esp8285" && used.some((gpio) => wiringCatalog().reserved.includes(gpio)))
    throw new Error("Leave the ESP8285 radio pins clear");
  return result;
}

export interface PicoHardware {
  pwm: { gpio: number; frequencyHz: number; dutyU16: number; tachGpio: number | null } | null;
  sensor: { bus: number; sda: number; scl: number; address: number } | null;
}

export function picoHardware(value: unknown): PicoHardware {
  const f = new Fields(value, "Pico hardware").only("pwm", "sensor").required("pwm", "sensor");
  let pwm: PicoHardware["pwm"] = null,
    sensor: PicoHardware["sensor"] = null;
  if (f.value("pwm") !== null) {
    const p = new Fields(f.value("pwm"), "PWM readback")
      .only("gpio", "frequencyHz", "dutyU16", "tachGpio")
      .required("gpio", "frequencyHz", "dutyU16", "tachGpio");
    const gpio = p.int("gpio"),
      frequencyHz = p.int("frequencyHz"),
      dutyU16 = p.int("dutyU16"),
      tachGpio = p.int("tachGpio");
    if (
      gpio === null ||
      frequencyHz === null ||
      frequencyHz <= 0 ||
      dutyU16 === null ||
      dutyU16 < 0 ||
      dutyU16 > 65535 ||
      (p.value("tachGpio") !== null && tachGpio === null)
    )
      throw new Error("Invalid PWM readback");
    pwm = { gpio, frequencyHz, dutyU16, tachGpio };
  }
  if (f.value("sensor") !== null) {
    const s = new Fields(f.value("sensor"), "I²C readback")
      .only("bus", "sda", "scl", "address")
      .required("bus", "sda", "scl", "address");
    const bus = s.int("bus"),
      sda = s.int("sda"),
      scl = s.int("scl"),
      address = s.int("address");
    if (bus === null || sda === null || scl === null || address === null) throw new Error("Invalid I²C readback");
    sensor = { bus, sda, scl, address };
  }
  return { pwm, sensor };
}

export function hardwareMatches(
  wiring: PicoWiring,
  hardware: PicoHardware,
  frequencyHz = wiringCatalog().pwmFrequencyHz,
): boolean {
  const pwm = hardware.pwm,
    sensor = hardware.sensor;
  return (
    (wiring.fan.enabled
      ? pwm !== null &&
        pwm.gpio === wiring.fan.pwm &&
        pwm.tachGpio === wiring.fan.tach &&
        pwm.frequencyHz === frequencyHz
      : pwm === null) &&
    (wiring.sensor.enabled
      ? sensor !== null &&
        sensor.bus === wiring.sensor.bus &&
        sensor.sda === wiring.sensor.sda &&
        sensor.scl === wiring.sensor.scl &&
        sensor.address === wiring.sensor.address
      : sensor === null)
  );
}
