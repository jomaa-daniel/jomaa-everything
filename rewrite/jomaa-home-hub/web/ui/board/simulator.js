import { $, showStrip, setText, denied } from "./dom.js";
import { clearMonitor } from "/manage/pin-monitor.js";
import { RequestScope } from "/home/request-scope.js";
import { simulationInputs } from "./simulation-input.js";
import { displayResults } from "./simulation-view.js";

export function simulator(scene, session, observations) {
  const request = new RequestScope().operation();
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
    $("sim-mode").value = controls?.mode === "manual" ? "manual" : "auto";
    $("sim-duty").value = controls?.duty ?? $("sim-duty").defaultValue;
    const inverted = standalone ? controls?.pwmInverted : (target.wifi?.fanInverted ?? profile.pwmInverted);
    $("sim-polarity").value = inverted ? "inverted" : "normal";
  }

  function schedule() {
    const selection = scene.selection;
    if (!selection?.virtual) return;
    const { diagram } = scene;
    const { catalog, wiring, shared } = selection;
    diagram.controls = {
      ...diagram.controls,
      temperature: $("sim-temp").value,
      mode: $("sim-mode").value,
      duty: $("sim-duty").value,
      pwmInverted: $("sim-polarity").value === "inverted",
    };
    scene.save();
    clearTimeout(timer);
    request.cancel();
    const profile = catalog.simulation;
    const auto = $("sim-mode").value === "auto";
    $("sim-temperature").hidden = !wiring.sensor.enabled;
    $("sim-manual").hidden = auto;
    setText("sim-degrees", $("sim-temp").value + " °C");
    setText("sim-percent", $("sim-duty").value + "%");
    setText(
      "sim-curve",
      auto
        ? wiring.sensor.enabled
          ? `0% at ${profile.idleCelsius} °C · 100% at ${profile.fullCelsius} °C. Missing sensor feedback requests 100%.`
          : "No sensor. Automatic mode requests 100%."
        : "",
    );
    setText("sim-state", shared ? "Updating copy…" : "Running firmware…");
    timer = setTimeout(run, profile.inputDelayMilliseconds);
  }

  async function run() {
    const selection = scene.selection;
    if (!selection?.virtual) return;
    stop();
    scene.draw();
    const input = simulationInputs(scene);
    showStrip(null, input.stripFault);
    const limit = selection.catalog.simulation.maxFans;
    if (input.body.fans.length > limit) {
      setText("sim-state", `Connect up to ${limit} simulated fans.`);
      return;
    }
    const job = request.begin();
    try {
      const result = await session.gateway.simulate(input.body, selection.shared, job.signal);
      if (!job.isCurrent() || scene.selection !== selection || !selection.virtual) return;
      observations.simulation(input.body, result);
      displayResults(scene, input, result, run);
    } catch (error) {
      if (!job.isCurrent()) return;
      if (denied(error) || (selection.shared && error.status === 404)) session.failed(error, true);
      else setText("sim-state", error.message);
    } finally {
      job.finish();
    }
  }
  function snapshot() {
    const { owner, shared, pending } = session;
    const { diagram, selection } = scene;
    if (!owner || shared || !diagram || pending || !selection) throw new Error("Select a board first.");
    if (!selection.virtual) controls(diagram.controls);
    const { body } = simulationInputs(scene, true);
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
  $("press-button").onclick = () => {
    if (!scene.selection?.virtual || scene.selection.shared) return;
    scene.diagram.clickButton();
    schedule();
  };
  $("encoder-click").onclick = () => {
    if (!scene.selection?.virtual || scene.selection.shared || $("encoder-click").disabled) return;
    scene.diagram.clickSwitch(scene.selection.catalog.simulation.maxEncoderSteps);
    schedule();
  };
  for (const [id, turn] of [
    ["encoder-left", -1],
    ["encoder-right", 1],
    ["encoder-reset", 0],
  ]) {
    $(id).onclick = () => {
      if (!scene.selection?.virtual || scene.selection.shared) return;
      scene.diagram.rotate(turn, scene.selection.catalog.simulation.maxEncoderSteps);
      schedule();
    };
  }
  return { stop, schedule, controls, snapshot };
}
