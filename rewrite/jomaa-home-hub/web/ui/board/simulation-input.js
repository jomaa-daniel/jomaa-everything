import { $, element } from "./dom.js";
import { loadPath, fanPower, fanVoltages, reachesHeader } from "./power.js";
export function simOutput(part, text) {
  const output = part.querySelector(".sim-output") ?? element("p", "");
  output.className = "sim-output";
  output.textContent = text;
  if (!output.isConnected) part.append(output);
}
export function simulationInputs(scene, snapshot = false) {
  const { canvas, parts, diagram, selection, power } = scene;
  const { gpioFor, powerTarget, boardPower, stripPower } = power;
  const { wiring, draft } = selection;
  const board = boardPower();
  const { ready, targetReady } = draft.preview(selection.board, $("strip-pixels").validity.valid);
  const stripFault = !wiring.strip.enabled
    ? ""
    : !ready.strip.enabled
      ? "Connect DIN and set the pixel count"
      : stripPower(board);
  const active = parts.filter((part) => part.dataset.kind === "fan" && !part.hidden);
  const fans = [];
  const driven = [];
  for (const part of active) {
    const main = part === $("fan-fields");
    const pwm = main ? wiring.fan.pwm : gpioFor(part.querySelector('[data-kind="pwm"]'));
    const tach = main ? wiring.fan.tach : gpioFor(part.querySelector('[data-kind="tach"]'));
    if (pwm === null) {
      if (!snapshot) simOutput(part, "Connect PWM to run");
      continue;
    }
    const { supplyVolts, ratedVolts } = fanVoltages(part, powerTarget);
    const fault =
      fanPower(loadPath(part, powerTarget), board, powerTarget) ||
      ((!ratedVolts || !supplyVolts) && "Set the fan and supply voltages");
    if (fault) {
      if (!snapshot) simOutput(part, fault);
      continue;
    }
    driven.push(part);
    fans.push({ pwm, tach, supplyVolts, ratedVolts, override: diagram.outputs.pwm[pwm] ?? null });
  }

  const sensorPowered =
    ready.sensor.enabled &&
    Boolean(
      reachesHeader(canvas.querySelector('[data-port="vdd"]'), powerTarget) &&
      reachesHeader(canvas.querySelector('[data-port="sensor-ground"]'), powerTarget),
    );
  const encoderPowered =
    ready.encoder.enabled &&
    reachesHeader(canvas.querySelector('[data-port="encoder-power"]'), powerTarget) &&
    reachesHeader(canvas.querySelector('[data-port="encoder-ground"]'), powerTarget);
  const encoderSteps = diagram.controls?.encoderSteps ?? 0;
  const switchConnected = encoderPowered && Number.isInteger(ready.encoder.sw);
  const encoderClicks = switchConnected ? (diagram.controls?.encoderClicks ?? 0) : 0;
  const buttonConnected = ready.button && reachesHeader($("button-fields").querySelector("[data-port]"), powerTarget);
  if (!snapshot) {
    $("press-button").disabled = !buttonConnected;
    if (wiring.button && !buttonConnected) {
      const message = !selection.board.validButtonTarget(wiring, wiring.button.target)
        ? "Choose a target"
        : targetReady
          ? "Connect GPIO and ground"
          : "Wire the selected target";
      simOutput($("button-fields"), message);
    }
  }
  if (!snapshot && wiring.encoder.enabled) {
    $("encoder-click").disabled = !switchConnected || encoderClicks >= selection.catalog.simulation.maxEncoderSteps;
    for (const id of ["encoder-left", "encoder-right", "encoder-reset"]) $(id).disabled = !encoderPowered;
    if (!ready.encoder.enabled) simOutput($("encoder-fields"), "Connect CLK and DT");
    else if (!encoderPowered) simOutput($("encoder-fields"), "Connect + to 3V3 and GND to ground");
  }
  const body = {
    wiring: ready,
    transport: selection.board.transport,
    fans,
    sensorPowered,
    encoderPowered: Boolean(encoderPowered),
    encoderSteps,
    ...(switchConnected ? { encoderClicks } : {}),
    ...(buttonConnected ? { buttonClicks: diagram.controls?.buttonClicks ?? 0 } : {}),
    temperature: Number($("sim-temp").value),
    automatic: $("sim-mode").value === "auto",
    pwmInverted: $("sim-polarity").value === "inverted",
    percent: Number($("sim-duty").value),
  };
  return { body, active, driven, stripFault };
}
