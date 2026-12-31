import { $, element, rawText, showStrip, setText } from "./dom.js";
import { buttonTargetText } from "./terminal-view.js";
import { clearMonitor, renderMonitor, clickCount } from "/manage/pin-monitor.js";

function simOutput(part, text) {
  let node = part.querySelector(".sim-output");
  if (!node) {
    node = element("p", text);
    node.className = "sim-output";
    part.append(node);
  } else if (node.textContent !== text) node.textContent = text;
}

export function displayInputs(selection, { body, targetReady, undriven, stripFault }) {
  showStrip(null, stripFault);
  for (const { part, reason } of undriven) simOutput(part, reason);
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

export function clearResults(scene) {
  clearMonitor(scene.pins);
  showStrip(null);
  for (const id of ["sim-command", "sim-reading", "sim-fans"]) setText(id, "—");
  scene.canvas.querySelectorAll(".sim-output").forEach((node) => node.remove());
  for (const part of scene.parts) {
    scene.motorSpeeds.delete(part);
    part.querySelector(".rotor")?.style.removeProperty("--speed");
  }
}

function motors(scene, { driven, undriven }, fans) {
  const total = driven.length + undriven.length;
  const running = fans.filter((fan) => fan.motorRpm > 0).length;
  const { maxRpm } = scene.selection.catalog.simulation;
  fans.forEach(({ powered, signalPercent, hz, motorRpm, rpm }, index) => {
    const part = driven[index];
    scene.motorSpeeds.set(part, motorRpm);
    part.querySelector(".rotor").style.setProperty("--speed", motorRpm / maxRpm);
    const message = `${signalPercent}% at fan · ${hz} Hz · ${motorRpm} RPM · tach ${rpm ?? "unwired"}`;
    simOutput(part, powered ? message : "Stopped · check power, return and ratings");
  });
  const single = total === 1 && fans.length === 1;
  setText("sim-fans", single ? fans[0].motorRpm + " RPM" : `${running} spinning / ${total}`);
}

export function displayResults(scene, input, result, rerun) {
  const { selection, diagram, power } = scene;
  const { encoder, temperature, raw, error } = result;
  const degrees = raw === null ? (error ? "No response" : "No sensor") : `${temperature} °C · ${rawText(result)}`;
  setText("sim-reading", degrees);
  setText("sim-command", result.percent + "% PWM");
  if (selection.wiring.sensor.enabled) simOutput($("sensor-fields"), degrees);
  if (encoder) {
    const suffix = encoder.clicks === undefined ? "" : " · SW " + clickCount(encoder.clicks);
    simOutput($("encoder-fields"), "Position " + encoder.position + suffix);
  }
  if (input.body.buttonClicks !== undefined) {
    const { paused, active } = buttonTargetText[input.body.wiring.button.target];
    simOutput($("button-fields"), result.buttonPaused ? paused : active);
  }
  showStrip(result.strip, input.stripFault);
  motors(scene, input, result.fans);
  renderMonitor({
    pins: scene.pins,
    parts: scene.parts,
    result,
    outputs: diagram.outputs,
    rawText,
    model: selection.catalog.simulation,
    wiring: selection.wiring,
    readOnly: !!selection.shared,
    powerTarget: power.powerTarget,
    gpioFor: power.gpioFor,
    undriven: input.undriven,
    run() {
      if (selection !== scene.selection || diagram !== scene.diagram || !selection.virtual) return;
      scene.save();
      void rerun();
    },
  });
  setText("sim-state", selection.shared ? "Shared simulation" : "Ran " + result.firmware);
  scene.redraw();
}
