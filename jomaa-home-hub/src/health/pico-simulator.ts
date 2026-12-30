import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Fields, parseJson } from "../json.js";
import { simulator as limits, imageSettings, imageCommand } from "../images/options.js";
import { positive } from "../startup/schema.js";
import { Signal, isWifiTransport, type WifiTransport } from "../pico-pins.js";
import { simulatedWiring, type PicoWiring } from "../pico-wiring.js";
import { releaseRoot } from "../settings.js";
import { HealthError } from "./reporter.js";

const command = imageCommand(limits.value("command"));
const capacity = positive(limits.value("maxConcurrent"), "simulation.maxConcurrent");
const fanCount = positive(limits.value("maxFans"), "simulation.maxFans");
const travel = positive(limits.value("maxEncoderSteps"), "simulation.maxEncoderSteps");
const maximum = positive(limits.value("maxCelsius"), "simulation.maxCelsius");
const minimum = limits.int("minCelsius");
const execute = promisify(execFile);

function invalid(): never {
  throw new HealthError(400, "Invalid simulator inputs");
}
function bounded(value: number | null, min: number, max: number) {
  if (value === null || !(min <= value && value <= max)) invalid();
  return value;
}

/** A PWM channel can drive several simulated fans, all with the same requested duty. */
function fanBank(items: readonly unknown[], wiring: PicoWiring, transport: WifiTransport) {
  const duties = new Map<number, number | null>();
  return items.map((item) => {
    const source = new Fields(item, "virtual fan").exact(
      "supplyVolts",
      "ratedVolts",
      Signal.Tach,
      Signal.Pwm,
      "override",
    );
    const ratedVolts = source.number("ratedVolts");
    const supplyVolts = source.number("supplyVolts");
    if (!ratedVolts || supplyVolts === null || supplyVolts < 0 || supplyVolts > ratedVolts)
      throw new Error("Invalid fan supply");
    const pins = { enabled: true, pwm: source.value(Signal.Pwm), tach: source.value(Signal.Tach) };
    const { pwm, tach } = simulatedWiring({ ...wiring, fan: pins }, transport).fan;
    const override = source.int("override");
    if (override !== null && (override < 0 || override > 100)) throw new Error("PWM duty must be 0–100%");
    const shared = duties.get(pwm);
    if (shared !== undefined && shared !== override) throw new Error("Shared PWM pins need one duty");
    duties.set(pwm, override);
    return { pwm, tach, supplyVolts, ratedVolts, override };
  });
}
function readControls(source: Fields) {
  const flag = (key: string) => source.bool(key) ?? invalid();
  const clicks = (key: string, limit: number) => (source.has(key) ? bounded(source.int(key), 0, limit) : 0);
  return {
    temperature: bounded(source.number("temperature"), minimum ?? invalid(), maximum),
    percent: bounded(source.int("percent"), 0, 100),
    sensorPowered: flag("sensorPowered"),
    automatic: flag("automatic"),
    pwmInverted: flag("pwmInverted"),
    encoderPowered: flag("encoderPowered"),
    encoderSteps: bounded(source.int("encoderSteps"), -travel, travel),
    encoderClicks: clicks("encoderClicks", travel),
    buttonClicks: clicks("buttonClicks", 2),
  };
}
function simulationRequest(value: unknown) {
  const source = new Fields(value, "simulation");
  const input = readControls(source);
  source.only("transport", "wiring", "fans", ...Object.keys(input));
  const fans = source.value("fans");
  if (!Array.isArray(fans) || fans.length > fanCount) invalid();
  const transport = source.string("transport");
  if (!isWifiTransport(transport)) throw new HealthError(400, "Invalid virtual board transport");
  try {
    const wiring = simulatedWiring(source.value("wiring"), transport);
    if (input.encoderClicks) {
      const { enabled, sw } = wiring.encoder;
      if (!input.encoderPowered || !enabled || sw === undefined)
        throw new Error("Power the rotary encoder and connect SW before clicking");
    }
    if (input.buttonClicks && !wiring.button) throw new Error("Connect a momentary button before clicking");
    return { ...input, wiring, transport, fans: fanBank(fans, wiring, transport) };
  } catch (reason) {
    throw new HealthError(400, reason instanceof Error ? reason.message : "Invalid pins");
  }
}
const [program, ...args] = command;
let active = 0;
export async function simulate(value: unknown) {
  const input = simulationRequest(value);
  if (!program) throw new HealthError(503, "Simulator unavailable");
  if (active >= capacity) throw new HealthError(429, "Simulator busy. Try again.");
  const { commandTimeoutSeconds, maxOutputBytes } = imageSettings();
  active++;
  try {
    const job = execute(program, args, {
      env: { PATH: process.env["PATH"] },
      cwd: releaseRoot,
      encoding: "utf8",
      timeout: commandTimeoutSeconds * 1000,
      maxBuffer: maxOutputBytes,
    });
    job.child.stdin?.on("error", () => {}).end(JSON.stringify(input));
    const { stdout } = await job;
    return parseJson(stdout);
  } catch {
    throw new HealthError(503, "The virtual Pico could not complete this run");
  } finally {
    active--;
  }
}
