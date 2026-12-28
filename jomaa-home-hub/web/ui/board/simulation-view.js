import { $, rawText, showStrip, setText } from "./dom.js";
import { simOutput } from "./simulation-input.js";
import { buttonTargetText } from "./terminal-view.js";
import { renderMonitor, clickCount } from "/manage/pin-monitor.js";

function presentSignals({ sensor }, body, result) {
  let temperature = result.error ? "No response" : "No sensor";
  if (result.raw !== null) temperature = result.temperature + " °C · " + rawText(result);
  setText("sim-reading", temperature);
  setText("sim-command", result.percent + "% PWM");
  if (sensor.enabled) simOutput($("sensor-fields"), temperature);
  if (result.encoder) {
    const parts = ["Position " + result.encoder.position];
    if (result.encoder.clicks !== undefined) parts.push("SW " + clickCount(result.encoder.clicks));
    simOutput($("encoder-fields"), parts.join(" · "));
  }
  if (body.buttonClicks !== undefined) {
    const button = buttonTargetText[body.wiring.button.target];
    simOutput($("button-fields"), result.buttonPaused ? button.paused : button.active);
  }
}

function showFans(scene, { active, driven }, fans) {
  const maximum = scene.selection.catalog.simulation.maxRpm;
  let running = 0;
  for (const [index, reading] of fans.entries()) {
    const part = driven[index];
    const { signalPercent, hz, motorRpm, rpm, powered } = reading;
    scene.motorSpeeds.set(part, motorRpm);
    part.querySelector(".rotor").style.setProperty("--speed", String(motorRpm / maximum));
    if (motorRpm > 0) running++;
    const info = [signalPercent + "% at fan", hz + " Hz", motorRpm + " RPM", "tach " + (rpm ?? "unwired")];
    simOutput(part, powered ? info.join(" · ") : "Stopped · check power, return and ratings");
  }
  const one = fans.length === 1 && active.length === 1;
  setText("sim-fans", one ? fans[0].motorRpm + " RPM" : running + " spinning / " + active.length);
}

export function displayResults(scene, input, result, runSimulation) {
  const { selection, diagram, pins, parts, power } = scene;
  const { wiring, shared, catalog } = selection;
  presentSignals(wiring, input.body, result);
  showStrip(result.strip, input.stripFault);
  showFans(scene, input, result.fans);
  renderMonitor({
    readOnly: !!shared,
    result,
    wiring,
    undriven: input.undriven,
    parts,
    pins,
    model: catalog.simulation,
    outputs: diagram.outputs,
    gpioFor: power.gpioFor,
    powerTarget: power.powerTarget,
    rawText,
    run() {
      if (selection === scene.selection && selection.virtual) {
        scene.save();
        void runSimulation();
      }
    },
  });
  setText("sim-state", shared ? "Shared simulation" : "Ran " + result.firmware);
  scene.viewport.positionParts();
  scene.draw();
}
