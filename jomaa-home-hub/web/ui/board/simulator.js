import { $, showStrip, setText, denied } from "./dom.js";
import { clearMonitor } from "/manage/pin-monitor.js";
import { RequestScope } from "/home/request-scope.js";
import { fanChoices, populateFanControls } from "./fan-controls.js";
import { simulationInputs, inputControls } from "./simulation-input.js";
import { displayResults } from "./simulation-view.js";

export function simulator(scene, session, observations) {
  const request = new RequestScope().operation();
  populateFanControls($("sim-mode"), $("sim-polarity"));
  let timer;
  function stop() {
    clearTimeout(timer);
    request.cancel();
    clearMonitor(scene.pins);
    for (const id of ["sim-command", "sim-reading", "sim-fans"]) setText(id, "—");
    if (scene.selection?.virtual) observations.reset();
    for (const node of scene.canvas.querySelectorAll(".sim-output")) node.remove();
    showStrip(null);
    for (const part of scene.parts) {
      scene.motorSpeeds.delete(part);
      part.querySelector(".rotor")?.style.removeProperty("--speed");
    }
  }
  function controls(controls) {
    const { standalone, target, catalog } = scene.selection;
    const profile = catalog.simulation;
    $("sim-temp").min = profile.minCelsius;
    $("sim-temp").max = profile.maxCelsius;
    $("sim-temp").value = controls?.temperature ?? (profile.idleCelsius + profile.fullCelsius) / 2;
    $("sim-duty").value = controls?.duty ?? $("sim-duty").defaultValue;
    const inverted = standalone ? controls?.pwmInverted : (target.wifi?.fanInverted ?? profile.pwmInverted);
    const choices = fanChoices(controls?.mode, inverted);
    $("sim-mode").value = choices.mode ?? "";
    $("sim-polarity").value = choices.polarity ?? "";
  }

  const missingChoice = "Choose a fan control mode and PWM polarity.";
  function selectedControls() {
    const values = inputControls();
    if (!values) {
      stop();
      setText("sim-state", missingChoice);
    }
    return values;
  }
  function schedule() {
    const selected = scene.selection;
    if (!selected?.virtual) return;
    const controls = selectedControls();
    if (!controls) return;
    const { automatic, drawing: values } = controls;
    scene.diagram.controls = { ...scene.diagram.controls, ...values };
    scene.save();
    clearTimeout(timer);
    request.cancel();
    const sensor = selected.wiring.sensor.enabled;
    const profile = selected.catalog.simulation;
    $("sim-manual").hidden = automatic;
    $("sim-temperature").hidden = !sensor;
    setText("sim-percent", values.duty + "%");
    setText("sim-degrees", values.temperature + " °C");
    const endpoints = "0% at " + profile.idleCelsius + " °C · 100% at " + profile.fullCelsius + " °C.";
    const curve = sensor
      ? endpoints + " Missing sensor feedback requests 100%."
      : "No sensor. Automatic mode requests 100%.";
    setText("sim-curve", automatic ? curve : "");
    setText("sim-state", selected.shared ? "Updating copy…" : "Running firmware…");
    timer = setTimeout(run, profile.inputDelayMilliseconds);
  }

  async function run() {
    const selection = scene.selection;
    if (!selection?.virtual) return;
    const controls = selectedControls();
    if (!controls) return;
    stop();
    scene.draw();
    const input = simulationInputs(scene, controls);
    if (input.problem) return setText("sim-state", input.problem);
    showStrip(null, input.stripFault);
    return request.run(
      (signal) => session.gateway.simulate(input.body, selection.shared, signal),
      (result) => {
        if (scene.selection !== selection || !selection.virtual) return;
        observations.simulation(input.body, result);
        displayResults(scene, input, result, run);
      },
      (error) => {
        if (denied(error) || (selection.shared && error.status === 404)) session.failed(error, true);
        else setText("sim-state", error.message);
      },
    );
  }
  function snapshot() {
    const { owner, shared, pending } = session;
    const { diagram, selection } = scene;
    if (!owner || shared || !diagram || pending || !selection) throw new Error("Select a board first.");
    if (!selection.virtual) controls(diagram.controls);
    const selected = inputControls();
    if (!selected) throw new Error(missingChoice);
    const { body, problem } = simulationInputs(scene, selected, true);
    if (problem) throw new Error(problem);
    return {
      drawing: {
        ...diagram,
        wiring: selection.wiring,
        controls: { ...diagram.controls, pwmInverted: body.pwmInverted },
      },
      simulation: body,
    };
  }
  $("sim-run").onclick = run;
  $("simulator").querySelector(".sim-controls").oninput = schedule;
  function control(button, edit) {
    button.onclick = () => {
      const selection = scene.selection;
      if (!selection?.virtual || selection.shared || button.disabled) return;
      edit(scene.diagram, selection.catalog.simulation.maxEncoderSteps);
      schedule();
    };
  }
  control($("press-button"), (diagram) => diagram.clickButton());
  control($("encoder-click"), (diagram, max) => diagram.clickSwitch(max));
  for (const [id, turn] of [
    ["encoder-left", -1],
    ["encoder-right", 1],
    ["encoder-reset", 0],
  ]) {
    control($(id), (diagram, max) => diagram.rotate(turn, max));
  }
  return { stop, schedule, controls, snapshot };
}
