import { PicoBoard } from "/debug/pico-pins.js";
import { readFanControls } from "./fan-controls.js";
import { $, element } from "./dom.js";
import { componentFor, components } from "/manage/circuit.js";
import { loadPath, fanPower, fanVoltages, reachesHeader } from "./power.js";

export function simOutput(part, text) {
  let node = part.querySelector(".sim-output");
  if (!node) {
    node = element("p", text);
    node.className = "sim-output";
    part.append(node);
  } else if (node.textContent !== text) node.textContent = text;
}

function fanSignals(part, { selection, power }) {
  if (part === $("fan-fields")) {
    const { pwm, tach } = selection.wiring.fan;
    return { pwm, tach };
  }
  return {
    pwm: power.gpioFor(part.querySelector('[data-kind="pwm"]')),
    tach: power.gpioFor(part.querySelector('[data-kind="tach"]')),
  };
}

function collectFans(scene, board, snapshot) {
  const { powerTarget } = scene.power;
  const active = [],
    driven = [],
    undriven = [],
    fans = [];
  for (const part of scene.parts) {
    if (part.hidden || componentFor(part) !== components.fan) continue;
    active.push(part);
    const signals = fanSignals(part, scene);
    const { pwm } = signals;
    let reason = pwm === null ? "Connect PWM to run" : fanPower(loadPath(part, powerTarget), board, powerTarget);
    if (!reason) {
      const volts = fanVoltages(part, powerTarget);
      if (volts.ratedVolts && volts.supplyVolts) {
        const override = scene.diagram.outputs.pwm[pwm] ?? null;
        driven.push(part);
        fans.push({ ...signals, ...volts, override });
        continue;
      }
      reason = "Set the fan and supply voltages";
    }
    undriven.push({ ...signals, reason });
    if (!snapshot) simOutput(part, reason);
  }
  return { active, driven, undriven, fans };
}

export function inputControls() {
  const mode = $("sim-mode").value;
  const fan = readFanControls(mode, $("sim-polarity").value);
  if (!fan) return null;
  return {
    automatic: fan.automatic,
    drawing: {
      temperature: $("sim-temp").value,
      duty: $("sim-duty").value,
      mode,
      pwmInverted: fan.pwmInverted,
    },
  };
}

function renderInputs(selection, body, targetReady) {
  const { wiring, catalog, board } = selection;
  const button = $("press-button");
  button.disabled = body.buttonClicks === undefined;
  if (wiring.button && button.disabled) {
    const valid = board.validButtonTarget(wiring, wiring.button.target);
    simOutput(
      $("button-fields"),
      !valid ? "Choose a target" : targetReady ? "Connect GPIO and ground" : "Wire the selected target",
    );
  }
  if (!wiring.encoder.enabled) return;
  $("encoder-click").disabled =
    body.encoderClicks === undefined || body.encoderClicks >= catalog.simulation.maxEncoderSteps;
  for (const control of [$("encoder-left"), $("encoder-right"), $("encoder-reset")])
    control.disabled = !body.encoderPowered;
  if (!body.encoderPowered)
    simOutput(
      $("encoder-fields"),
      body.wiring.encoder.enabled ? "Connect + to 3V3 and GND to ground" : "Connect CLK and DT",
    );
}

function stripWarning(wiring, ready, scene, board) {
  if (!wiring.strip.enabled) return "";
  if (!ready.strip.enabled) return "Connect DIN and set the pixel count";
  return scene.power.stripPower(board);
}

export function simulationInputs(scene, { automatic, drawing: controls }, snapshot = false) {
  const { selection, diagram, canvas, power } = scene;
  const { draft, board, wiring } = selection;
  const supply = power.boardPower();
  const { ready, targetReady } = draft.preview(board);
  const virtual = new PicoBoard(selection.catalog, board.transport, []);
  const conflict = virtual.pins(ready.sensor).conflict(ready);
  if (conflict) return { problem: conflict };
  const stripFault = stripWarning(wiring, ready, scene, supply);
  const { fans, active, driven, undriven } = collectFans(scene, supply, snapshot);
  const limit = selection.catalog.simulation.maxFans;
  if (fans.length > limit) return { problem: `Connect up to ${limit} simulated fans.` };
  const connected = (selector) => reachesHeader(canvas.querySelector(selector), power.powerTarget);
  const sensorPowered =
    ready.sensor.enabled && connected('[data-port="vdd"]') && connected('[data-port="sensor-ground"]');
  const encoderPowered =
    ready.encoder.enabled && connected('[data-port="encoder-power"]') && connected('[data-port="encoder-ground"]');
  const body = {
    wiring: ready,
    transport: board.transport,
    fans,
    sensorPowered,
    encoderPowered: !!encoderPowered,
    encoderSteps: diagram.controls?.encoderSteps ?? 0,
    temperature: Number(controls.temperature),
    percent: Number(controls.duty),
    automatic,
    pwmInverted: controls.pwmInverted,
  };
  if (encoderPowered && Number.isInteger(ready.encoder.sw)) body.encoderClicks = diagram.controls?.encoderClicks ?? 0;
  if (ready.button && connected("#button-fields [data-port]")) body.buttonClicks = diagram.controls?.buttonClicks ?? 0;
  if (!snapshot) renderInputs(selection, body, targetReady);
  return { body, active, driven, undriven, stripFault };
}
