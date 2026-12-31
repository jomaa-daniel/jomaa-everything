import { $, denied, setText } from "./dom.js";
import { RequestScope } from "/home/request-scope.js";
import { fanChoices, populateFanControls } from "./fan-controls.js";
import { inputControls, simulationInputs } from "./simulation-input.js";
import { clearResults, displayInputs, displayResults } from "./simulation-view.js";

function showControls({ wiring, shared, catalog }, { automatic, drawing }) {
  const { idleCelsius, fullCelsius } = catalog.simulation;
  const sensor = wiring.sensor.enabled;
  $("sim-temperature").hidden = !sensor;
  $("sim-manual").hidden = automatic;
  setText("sim-percent", drawing.duty + "%");
  setText("sim-degrees", drawing.temperature + " °C");
  const curve = sensor
    ? `0% at ${idleCelsius} °C · 100% at ${fullCelsius} °C. Missing sensor feedback requests 100%.`
    : "No sensor. Automatic mode requests 100%.";
  setText("sim-curve", automatic ? curve : "");
  setText("sim-state", shared ? "Updating copy…" : "Running firmware…");
}

export function simulator(scene, session, observations) {
  const mode = $("sim-mode"),
    polarity = $("sim-polarity");
  populateFanControls(mode, polarity);
  function controls(saved) {
    const { catalog, target, standalone } = scene.selection;
    const settings = catalog.simulation;
    const inverted = standalone ? saved?.pwmInverted : (target.wifi?.fanInverted ?? settings.pwmInverted);
    const choices = fanChoices(saved?.mode, inverted);
    mode.value = choices.mode ?? "";
    polarity.value = choices.polarity ?? "";
    $("sim-duty").value = saved?.duty ?? $("sim-duty").defaultValue;
    Object.assign($("sim-temp"), {
      min: settings.minCelsius,
      max: settings.maxCelsius,
      value: saved?.temperature ?? (settings.idleCelsius + settings.fullCelsius) / 2,
    });
  }
  function snapshot() {
    const { selection, diagram } = scene;
    if (!diagram || session.pending || !session.canShare) throw new Error("Select a board first.");
    if (!selection.virtual) controls(diagram.controls);
    const { problem, body: simulation } = simulationInputs(scene);
    if (problem) throw new Error(problem);
    const drawing = {
      ...diagram,
      wiring: selection.wiring,
      controls: { ...diagram.controls, pwmInverted: simulation.pwmInverted },
    };
    return { drawing, simulation };
  }
  const pending = new RequestScope().operation();
  let timer;
  function cancel() {
    clearTimeout(timer);
    pending.cancel();
  }
  function stop() {
    cancel();
    if (scene.selection?.virtual) observations.reset();
    clearResults(scene);
  }
  function run() {
    const board = scene.selection;
    if (!board?.virtual) return;
    stop();
    scene.draw();
    const input = simulationInputs(scene);
    if (input.problem) return setText("sim-state", input.problem);
    displayInputs(board, input);
    const { shared } = board;
    return pending.run(
      (signal) => session.gateway.simulate(input.body, shared, signal),
      (result) => {
        if (board !== scene.selection || !board.virtual) return;
        observations.simulation(input.body, result);
        displayResults(scene, input, result, run);
      },
      (error) => {
        if (denied(error) || (shared && error.status === 404)) return session.failed(error, true);
        setText("sim-state", error.message);
      },
    );
  }
  function schedule() {
    if (!scene.selection?.virtual) return;
    cancel();
    const values = inputControls();
    if (!values) return run();
    Object.assign((scene.diagram.controls ??= {}), values.drawing);
    scene.save();
    showControls(scene.selection, values);
    timer = setTimeout(run, scene.selection.catalog.simulation.inputDelayMilliseconds);
  }
  $("sim-run").onclick = run;
  $("simulator").querySelector(".sim-controls").oninput = schedule;
  function bind(node, change) {
    node.onclick = () => {
      const board = scene.selection;
      if (!board?.virtual || board.shared || node.disabled) return;
      change(scene.diagram, board.catalog.simulation.maxEncoderSteps);
      schedule();
    };
  }
  bind($("press-button"), (diagram) => diagram.clickButton());
  bind($("encoder-click"), (diagram, max) => diagram.clickSwitch(max));
  bind($("encoder-left"), (diagram, max) => diagram.rotate(-1, max));
  bind($("encoder-right"), (diagram, max) => diagram.rotate(1, max));
  bind($("encoder-reset"), (diagram, max) => diagram.rotate(0, max));
  return { schedule, stop, snapshot, controls };
}
