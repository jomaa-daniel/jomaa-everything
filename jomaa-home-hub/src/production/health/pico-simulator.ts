import { isWifiTransport } from "../../pico-pins.js";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { Fields, parseJson } from "../json.js";
import { imageConfigFile, imageSettings } from "../../picos.js";
import { picoWiring, type PicoWiring } from "../pico-wiring.js";
import { releaseRoot } from "../settings.js";
import { HealthError } from "../../health/store.js";

const config = new Fields(parseJson(readFileSync(imageConfigFile, "utf8")), "images");
const simulator = new Fields(config.value("simulation"), "simulation");
function positive(key: string) {
  const value = simulator.int(key);
  if (value === null || value <= 0) throw new Error("Invalid simulator setting " + key);
  return value;
}
const maxConcurrent = positive("maxConcurrent");
const maxFans = positive("maxFans");
const maxEncoderSteps = positive("maxEncoderSteps");
const minCelsius = simulator.int("minCelsius");
const maxCelsius = positive("maxCelsius");
const command = simulator.list("command").filter((arg): arg is string => typeof arg === "string" && arg.length > 0);
const run = promisify(execFile);
let jobs = 0;

export async function simulate(value: unknown) {
  const input = new Fields(value, "simulation").only(
    "wiring",
    "transport",
    "temperature",
    "sensorPowered",
    "automatic",
    "pwmInverted",
    "percent",
    "fans",
    "encoderPowered",
    "encoderSteps",
    "encoderClicks",
    "buttonClicks",
  );
  const temperature = input.number("temperature"),
    percent = input.int("percent"),
    automatic = input.bool("automatic"),
    pwmInverted = input.bool("pwmInverted"),
    sensorPowered = input.bool("sensorPowered"),
    encoderPowered = input.bool("encoderPowered"),
    encoderSteps = input.int("encoderSteps"),
    encoderClicks = input.has("encoderClicks") ? input.int("encoderClicks") : 0,
    buttonClicks = input.has("buttonClicks") ? input.int("buttonClicks") : 0;
  if (
    minCelsius === null ||
    temperature === null ||
    temperature < minCelsius ||
    temperature > maxCelsius ||
    percent === null ||
    percent < 0 ||
    percent > 100 ||
    automatic === null ||
    pwmInverted === null ||
    sensorPowered === null ||
    encoderPowered === null ||
    encoderSteps === null ||
    Math.abs(encoderSteps) > maxEncoderSteps ||
    encoderClicks === null ||
    encoderClicks < 0 ||
    encoderClicks > maxEncoderSteps ||
    buttonClicks === null ||
    buttonClicks < 0 ||
    buttonClicks > 2 ||
    !Array.isArray(input.value("fans")) ||
    input.list("fans").length > maxFans
  )
    throw new HealthError(400, "Invalid simulator inputs");
  const transport = input.string("transport");
  if (!isWifiTransport(transport)) throw new HealthError(400, "Invalid virtual board transport");
  let wiring: PicoWiring;
  let fans;
  try {
    wiring = picoWiring(input.value("wiring"), transport);
    if (encoderClicks && (!encoderPowered || !wiring.encoder.enabled || wiring.encoder.sw === undefined))
      throw new Error("Power the rotary encoder and connect SW before clicking");
    if (buttonClicks && !wiring.button) throw new Error("Connect a momentary button before clicking");
    const channels = new Map<number, number | null>();
    fans = input.list("fans").map((item) => {
      const f = new Fields(item, "virtual fan")
        .only("supplyVolts", "ratedVolts", "tach", "pwm", "override")
        .required("supplyVolts", "ratedVolts", "tach", "pwm", "override");
      const supplyVolts = f.number("supplyVolts");
      const ratedVolts = f.number("ratedVolts");
      if (supplyVolts === null || ratedVolts === null || ratedVolts <= 0 || supplyVolts < 0 || supplyVolts > ratedVolts)
        throw new Error("Invalid fan supply");
      const { fan } = picoWiring(
        { ...wiring, fan: { enabled: true, pwm: f.value("pwm"), tach: f.value("tach") } },
        transport,
      );
      const override = f.int("override");
      if (override !== null && (override < 0 || override > 100)) throw new Error("PWM duty must be 0–100%");
      if (channels.has(fan.pwm) && channels.get(fan.pwm) !== override) throw new Error("Shared PWM pins need one duty");
      channels.set(fan.pwm, override);
      return { pwm: fan.pwm, tach: fan.tach, supplyVolts, ratedVolts, override };
    });
  } catch (error) {
    throw new HealthError(400, error instanceof Error ? error.message : "Invalid pins");
  }
  const [program, ...args] = command;
  if (!program) throw new HealthError(503, "Simulator unavailable");
  if (jobs >= maxConcurrent) throw new HealthError(429, "Simulator busy. Try again.");
  const limits = imageSettings();
  jobs++;
  try {
    const job = run(program, args, {
      cwd: releaseRoot,
      timeout: limits.commandTimeoutSeconds * 1000,
      maxBuffer: limits.maxOutputBytes,
      env: { PATH: process.env["PATH"] },
      encoding: "utf8",
    });
    job.child.stdin
      ?.on("error", () => {})
      .end(
        JSON.stringify({
          wiring,
          transport,
          temperature,
          percent,
          automatic,
          pwmInverted,
          sensorPowered,
          fans,
          encoderPowered,
          encoderSteps,
          encoderClicks,
          buttonClicks,
        }),
      );
    return parseJson((await job).stdout);
  } catch {
    throw new HealthError(503, "The virtual Pico could not complete this run");
  } finally {
    jobs--;
  }
}
