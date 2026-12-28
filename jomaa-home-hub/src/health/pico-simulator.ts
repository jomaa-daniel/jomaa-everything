import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Fields, parseJson } from "../json.js";
import { simulator as limits, imageSettings, imageCommand } from "../images/options.js";
import { positive } from "../startup/schema.js";
import { isWifiTransport, type WifiTransport } from "../pico-pins.js";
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
  return value !== null && value >= min && value <= max ? value : invalid();
}

/** A PWM channel can drive several simulated fans, all with the same requested duty. */
function fanBank(items: readonly unknown[], wiring: PicoWiring, transport: WifiTransport) {
  const duties = new Map<number, number | null>();
  return items.map((item) => {
    const source = new Fields(item, "virtual fan").exact("supplyVolts", "ratedVolts", "tach", "pwm", "override");
    const supplyVolts = source.number("supplyVolts");
    const ratedVolts = source.number("ratedVolts");
    if (!ratedVolts || supplyVolts === null || supplyVolts < 0 || ratedVolts < supplyVolts)
      throw new Error("Invalid fan supply");
    const pins = { enabled: true, pwm: source.value("pwm"), tach: source.value("tach") };
    const { pwm, tach } = simulatedWiring({ ...wiring, fan: pins }, transport).fan;
    const override = source.int("override");
    if (override !== null && (override < 0 || override > 100)) throw new Error("PWM duty must be 0–100%");
    if (duties.has(pwm) && duties.get(pwm) !== override) throw new Error("Shared PWM pins need one duty");
    duties.set(pwm, override);
    return { pwm, tach, supplyVolts, ratedVolts, override };
  });
}
function readControls(source: Fields) {
  const clicks = (key: string, limit: number) => (source.has(key) ? bounded(source.int(key), 0, limit) : 0);
  return {
    temperature: bounded(source.number("temperature"), minimum ?? invalid(), maximum),
    percent: bounded(source.int("percent"), 0, 100),
    sensorPowered: source.bool("sensorPowered") ?? invalid(),
    automatic: source.bool("automatic") ?? invalid(),
    pwmInverted: source.bool("pwmInverted") ?? invalid(),
    encoderPowered: source.bool("encoderPowered") ?? invalid(),
    encoderSteps: bounded(source.int("encoderSteps"), -travel, travel),
    encoderClicks: clicks("encoderClicks", travel),
    buttonClicks: clicks("buttonClicks", 2),
  };
}
function simulationRequest(value: unknown) {
  const source = new Fields(value, "simulation");
  const input = readControls(source);
  source.only("transport", "wiring", "fans", ...Object.keys(input));
  const items = source.value("fans");
  if (!Array.isArray(items) || items.length > fanCount) invalid();
  const transport = source.string("transport");
  if (!isWifiTransport(transport)) throw new HealthError(400, "Invalid virtual board transport");
  try {
    const wiring = simulatedWiring(source.value("wiring"), transport);
    const liveSwitch = input.encoderPowered && wiring.encoder.enabled && wiring.encoder.sw !== undefined;
    if (input.encoderClicks > 0 && !liveSwitch)
      throw new Error("Power the rotary encoder and connect SW before clicking");
    if (input.buttonClicks > 0 && !wiring.button) throw new Error("Connect a momentary button before clicking");
    return { ...input, wiring, transport, fans: fanBank(items, wiring, transport) };
  } catch (reason) {
    throw new HealthError(400, reason instanceof Error ? reason.message : "Invalid pins");
  }
}
class Simulator {
  #busy = 0;
  async run(input: ReturnType<typeof simulationRequest>) {
    const [program, ...args] = command;
    if (!program) throw new HealthError(503, "Simulator unavailable");
    if (this.#busy >= capacity) throw new HealthError(429, "Simulator busy. Try again.");
    const { commandTimeoutSeconds, maxOutputBytes } = imageSettings();
    this.#busy++;
    try {
      const result = execute(program, args, {
        env: { PATH: process.env["PATH"] },
        encoding: "utf8",
        cwd: releaseRoot,
        timeout: 1000 * commandTimeoutSeconds,
        maxBuffer: maxOutputBytes,
      });
      result.child.stdin?.on("error", () => {}).end(JSON.stringify(input));
      const { stdout } = await result;
      return parseJson(stdout);
    } catch {
      throw new HealthError(503, "The virtual Pico could not complete this run");
    } finally {
      this.#busy--;
    }
  }
}
const simulator = new Simulator();
export async function simulate(value: unknown) {
  return simulator.run(simulationRequest(value));
}
