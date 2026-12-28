import { $, rawText, showStrip, setText } from "./dom.js";
import { simOutput } from "./simulation-input.js";
import { buttonTargetText } from "./terminal-view.js";
import { renderMonitor, clickCount } from "/manage/pin-monitor.js";
export function displayResults(scene, { body, active, driven, stripFault }, result, runSimulation) {
  const {
    selection,
    diagram,
    motorSpeeds,
    pins,
    parts,
    power: { gpioFor, powerTarget },
  } = scene;
  const { wiring, catalog, shared } = selection;
  const temperature =
    result.raw === null
      ? result.error
        ? "No response"
        : "No sensor"
      : `${result.temperature} °C · ${rawText(result)}`;
  setText("sim-reading", temperature);
  setText("sim-command", result.percent + "% PWM");
  setText("sim-fans", result.fans.filter((f) => f.motorRpm > 0).length + " spinning / " + active.length);
  if (wiring.sensor.enabled) simOutput($("sensor-fields"), temperature);
  if (result.encoder) {
    const { clicks, position } = result.encoder;
    const sw = clicks === undefined ? "" : ` · SW ${clickCount(clicks)}`;
    simOutput($("encoder-fields"), `Position ${position}${sw}`);
  }
  if (body.wiring.button && !$("press-button").disabled) {
    const text = buttonTargetText[body.wiring.button.target];
    simOutput($("button-fields"), result.buttonPaused ? text.paused : text.active);
  }
  showStrip(result.strip, stripFault);
  if (result.fans.length === 1 && active.length === 1) setText("sim-fans", result.fans[0].motorRpm + " RPM");
  result.fans.forEach((fan, index) => {
    const part = driven[index];
    const rotor = part.querySelector(".rotor");
    motorSpeeds.set(part, fan.motorRpm);
    rotor.style.setProperty("--speed", String(fan.motorRpm / catalog.simulation.maxRpm));
    simOutput(
      part,
      fan.powered
        ? `${fan.signalPercent}% at fan · ${fan.hz} Hz · ${fan.motorRpm} RPM · tach ${fan.rpm ?? "unwired"}`
        : "Stopped · check power, return and ratings",
    );
  });
  renderMonitor({
    readOnly: !!shared,
    result,
    wiring,
    active,
    driven,
    parts,
    pins,
    model: catalog.simulation,
    outputs: diagram.outputs,
    gpioFor,
    powerTarget,
    rawText,
    run: () => {
      if (!selection.virtual || selection !== scene.selection) return;
      scene.save();
      void runSimulation();
    },
  });
  setText("sim-state", shared ? "Shared simulation" : `Ran ${result.firmware}`);
  scene.viewport.positionParts();
  scene.draw();
}
