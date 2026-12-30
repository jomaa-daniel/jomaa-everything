import { PicoBoard } from "/debug/pico-pins.js";
import { readFanControls } from "./fan-controls.js";
import { $ } from "./dom.js";
import { componentFor, components, rail, inputFor } from "/manage/circuit.js";
import { loadPath, fanPower, fanVoltages, reachesHeader } from "./power.js";

function fanSignals(part, { selection, power }) {
  if (part === $("fan-fields")) {
    const { pwm, tach } = selection.wiring.fan;
    return { pwm, tach };
  }
  return {
    pwm: power.gpioFor(inputFor(part, rail.pwm)),
    tach: power.gpioFor(inputFor(part, rail.tach)),
  };
}

function collectFans(scene, board) {
  const { powerTarget } = scene.power;
  const motors = new Map(),
    undriven = [];
  for (const part of scene.parts) {
    if (part.hidden || componentFor(part) !== components.fan) continue;
    const { pwm, tach } = fanSignals(part, scene);
    const reason = pwm === null ? "Connect PWM to run" : fanPower(loadPath(part, powerTarget), board, powerTarget);
    if (reason) {
      undriven.push({ part, pwm, tach, reason });
      continue;
    }
    const volts = fanVoltages(part, powerTarget);
    if (!volts.ratedVolts || !volts.supplyVolts)
      undriven.push({ part, pwm, tach, reason: "Set the fan and supply voltages" });
    else motors.set(part, { pwm, tach, ...volts, override: scene.diagram.outputs.pwm[pwm] ?? null });
  }
  return { motors, undriven };
}

export function inputControls() {
  const mode = $("sim-mode").value;
  const choice = readFanControls(mode, $("sim-polarity").value);
  if (!choice) return null;
  const { automatic, pwmInverted } = choice;
  const temperature = $("sim-temp").value;
  const duty = $("sim-duty").value;
  return { automatic, drawing: { temperature, duty, mode, pwmInverted } };
}

function stripWarning(wiring, ready, scene, board) {
  if (!wiring.strip.enabled) return "";
  if (!ready.strip.enabled) return "Connect DIN and set the pixel count";
  return scene.power.stripPower(board);
}

export function simulationInputs(scene) {
  const choices = inputControls();
  if (!choices) return { problem: "Choose a fan control mode and PWM polarity." };
  const { automatic, drawing: controls } = choices;
  const { selection, diagram, power } = scene;
  const { draft, board, wiring } = selection;
  const supply = power.boardPower();
  const { ready, targetReady } = draft.preview(board);
  const virtual = new PicoBoard(selection.catalog, board.transport, []);
  const conflict = virtual.pins(ready.sensor).conflict(ready);
  if (conflict) return { problem: conflict };
  const stripFault = stripWarning(wiring, ready, scene, supply);
  const { motors, undriven } = collectFans(scene, supply);
  const limit = selection.catalog.simulation.maxFans;
  if (motors.size > limit) return { problem: `Connect up to ${limit} simulated fans.` };
  const connected = (part, kind) => reachesHeader(inputFor(part, kind), power.powerTarget);
  const powered = (part) => connected(part, rail.sensorSupply) && connected(part, rail.ground);
  const encoderPowered = ready.encoder.enabled && powered($("encoder-fields"));
  const { encoderSteps = 0, buttonClicks = 0, encoderClicks = 0 } = diagram.controls ?? {};
  const body = {
    wiring: ready,
    transport: board.transport,
    fans: Array.from(motors.values()),
    sensorPowered: ready.sensor.enabled && powered($("sensor-fields")),
    encoderPowered,
    encoderSteps,
    automatic,
    temperature: Number(controls.temperature),
    percent: Number(controls.duty),
    pwmInverted: controls.pwmInverted,
  };
  if (ready.button && connected($("button-fields"), rail.ground)) body.buttonClicks = buttonClicks;
  if (encoderPowered && Number.isInteger(ready.encoder.sw)) body.encoderClicks = encoderClicks;
  return { body, targetReady, driven: Array.from(motors.keys()), undriven, stripFault };
}
