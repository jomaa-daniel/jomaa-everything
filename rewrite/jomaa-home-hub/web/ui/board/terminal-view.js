import { $, setText, ground, sensorSupply, vsys, element, showStrip } from "./dom.js";
import { Signal, wiringGroups, wiringParts, pinBus } from "/debug/pico-pins.js";
import { terminals, terminalFor } from "/debug/wiring-draft.js";
const signalLabels = {
  [Signal.Sda]: "MCP9808 / SDA",
  [Signal.Scl]: "MCP9808 / SCL",
  [Signal.Pwm]: "PWM controller / PWM",
  [Signal.Tach]: "PWM controller / tach",
  [Signal.Clk]: "Rotary encoder / CLK",
  [Signal.Dt]: "Rotary encoder / DT",
  [Signal.Sw]: "Rotary encoder / SW",
  [Signal.Data]: "WS2815 / DIN",
  [Signal.Gpio]: "Momentary button / GPIO",
};
export const buttonTargetText = {
  fan: { label: "Fan PWM", active: "Fan PWM enabled", paused: "Fan paused" },
  strip: { label: "WS2815 RGB strip", active: "Strip enabled", paused: "Strip off" },
};
export function createPins({ pins, sources }, catalog) {
  pins.clear();
  const rows = catalog.header.length / 2;
  for (const bank of [$("left-pins"), $("right-pins")]) bank.replaceChildren();
  catalog.header.forEach((gpio, index) => {
    const pin = element("button", "");
    pin.type = "button";
    const label = typeof gpio === "number" ? `GP${gpio}` : gpio;
    pin.append(element("small", String(index + 1)), element("span", label));
    pin.setAttribute("aria-label", `Pin ${index + 1}, ${label}`);
    pin.disabled = true;
    if (typeof gpio === "number") {
      pins.set(gpio, pin);
      pin.dataset.gpio = String(gpio);
    } else if (gpio === ground || gpio === sensorSupply) {
      pin.dataset.source = String(index + 1);
      if (gpio === ground) pin.dataset.port = "pin-" + pin.dataset.source + "-ground";
      sources.set(pin.dataset.source, pin);
    } else if (gpio === "VSYS") {
      pin.dataset.port = vsys;
    }
    if (index < rows) $("left-pins").append(pin);
    else $("right-pins").prepend(pin);
  });
}

function renderTargets(select, targets, control, enabled, optional = false) {
  const target = targets.includes(control.target) ? control.target : "";
  const choices = optional || !target ? ["", ...targets] : targets;
  const prompt = optional ? "Monitor only" : "Choose a target";
  if (choices.length !== select.options.length || choices.some((value, i) => select.options[i].value !== value))
    select.replaceChildren(...choices.map((value) => new Option(buttonTargetText[value]?.label ?? prompt, value)));
  select.value = target;
  select.disabled = !enabled || !targets.length;
}

export function renderTerminals(scene) {
  const { canvas, selection, pins, ports, parts, sources, signalButtons } = scene;
  const { catalog, board, wiring, draft, shared, editable: enabled } = selection;
  const { attached, pair, matchesPort, connectedPort, powerTarget, powerType, sourceType, voltageWarning } =
    scene.power;
  if (!enabled || scene.choice?.closest("[hidden]") || (scene.choice && attached(scene.choice))) scene.choice = null;
  const selectedPin = scene.choice?.dataset.gpio;
  const signal = scene.choice?.dataset.signal;
  function showConnector(button, available = true) {
    const active = button === scene.choice;
    const eligible = Boolean(scene.choice && pair(scene.choice, button));
    button.disabled = !enabled || !available || Boolean(scene.choice && !active && !eligible);
    button.setAttribute("aria-pressed", String(active));
    button.classList.toggle("eligible", eligible);
  }

  const { radio, logging } = board.pins(wiring.sensor);
  for (const [gpio, pin] of pins) {
    const assignedSignal = draft.at(gpio)?.signal ?? connectedPort(pin)?.dataset.kind;
    const reserved = radio.includes(gpio) ? "RADIO" : logging.includes(gpio) ? "I²C LOGGING" : "";
    const role = reserved || assignedSignal?.toUpperCase();
    pin.dataset.wire = assignedSignal ?? "";
    pin.setAttribute("aria-label", `Pin ${catalog.header.indexOf(gpio) + 1}, GP${gpio}${role ? ", " + role : ""}`);
    showConnector(
      pin,
      assignedSignal ||
        terminals.some((terminal) => draft.connect(terminal, board, gpio)) ||
        ports.some((port) => matchesPort(port, pin)),
    );
    pin.title = reserved ? "Reserved by the image" : assignedSignal ? signalLabels[assignedSignal] : "GP" + gpio;
  }
  for (const group of wiringGroups) {
    const supported = board.supports(wiringParts[group]);
    const add = $("add-" + group);
    add.hidden = !supported || wiringParts[group].active(wiring);
    add.disabled = !enabled;
    $(group + "-fields").hidden = !supported || !wiringParts[group].active(wiring);
    $("remove-" + group).disabled = !enabled;
  }
  $("encoder-controls").hidden = !selection.virtual || !!shared;
  $("press-button").hidden = !selection.virtual || !!shared;
  const targets = board.buttonTargets(wiring);
  if (wiring.button) renderTargets($("button-target"), targets, wiring.button, enabled);
  renderTargets($("encoder-target"), targets, wiring.encoder, enabled && Number.isInteger(wiring.encoder.sw), true);
  const pixels = Number.isFinite(wiring.strip.pixels) ? String(wiring.strip.pixels) : "";
  if ($("strip-pixels").value !== pixels) $("strip-pixels").value = pixels;
  $("strip-pixels").max = catalog.strip.maxPixels;
  $("strip-color").value = wiring.strip.color;
  $("strip-pixels").disabled = $("strip-color").disabled = !enabled;
  if (!selection.virtual) {
    const applied = selection.applied?.strip;
    showStrip(applied?.enabled ? applied : null);
  }

  if (scene.choice?.closest("[hidden]")) scene.choice = null;
  $("sensor-settings").hidden = !selection.draft.sensorConnected;
  $("sensor-instructions").hidden = !$("sensor-settings").hidden;
  $("sensor-address").value = String(wiring.sensor.address);
  $("sensor-address").disabled = !enabled;
  if (shared) {
    for (const field of canvas.querySelectorAll(".part-settings input,.part-settings select"))
      field.disabled = field.dataset.setting !== "volts";
    for (const button of canvas.querySelectorAll(".erase")) button.disabled = true;
    for (const part of parts) {
      const grip = part.querySelector(".grip");
      const editable = grip.matches(".toggle") || part.querySelector('[data-setting="volts"]');
      grip.disabled = !editable;
      grip.title = editable ? (grip.matches(".toggle") ? "Flip switch" : "Change voltage") : "Shared board";
      if (editable && !grip.matches(".toggle")) grip.setAttribute("aria-haspopup", "dialog");
    }
  }
  setText("bus", "I²C" + wiring.sensor.bus);
  for (const { button, terminal } of signalButtons) {
    const id = terminal.signal;
    const gpio = terminal.assigned(wiring);
    showConnector(button);
    button.setAttribute("aria-label", signalLabels[id] + (gpio === null ? "" : `, GP${gpio}`));
    button.dataset.wire = gpio === null ? "" : id;

    button.title = gpio === null ? "Connect " + signalLabels[id] : "Connected to GP" + gpio;
  }
  for (const port of ports) {
    const source = powerTarget(port);
    showConnector(port);
    port.toggleAttribute("data-return", Boolean(source && powerType(port) === "return"));
    port.dataset.wire = source ? port.dataset.port : "";
    port.title = source
      ? "Disconnect from " + source.getAttribute("aria-label")
      : "Connect " + port.getAttribute("aria-label");
  }
  for (const source of sources.values()) {
    if (source.dataset.port && powerTarget(source)) continue;
    const port = connectedPort(source);
    showConnector(source);
    source.toggleAttribute("data-return", Boolean(port && powerType(port) === "return"));
    source.dataset.wire = port?.dataset.port ?? "";
    source.title = port ? "Disconnect " + port.getAttribute("aria-label") : source.getAttribute("aria-label");
  }
  scene.readings();
  for (const part of parts) {
    if (!part.dataset.trunk) continue;
    const linked = terminalFor(part.dataset.trunk).assigned(wiring) !== null;
    for (const button of part.querySelectorAll("[data-through]")) {
      button.disabled = !enabled || !linked || Boolean(scene.choice);
      button.dataset.wire = linked ? part.dataset.trunk : "";
      button.onclick = () => {
        if (linked) {
          draft.disconnect(terminalFor(part.dataset.trunk));
          scene.changed();
        }
      };
    }
  }
  const roles =
    selectedPin === undefined
      ? []
      : terminals
          .filter((terminal) => draft.connect(terminal, board, Number(selectedPin)))
          .map(({ signal: id, part }) => {
            if (part === wiringParts.sensor) return `I²C${pinBus(Number(selectedPin))} ${id.toUpperCase()}`;
            if (part === wiringParts.fan) return id === Signal.Pwm ? "Fan PWM" : "Fan tach";
            return signalLabels[id];
          });

  $("cancel-wire").hidden = !scene.choice;
  let hint = "Drag a part to move it · Drag the grid to pan · Click a part for settings";
  if (signal) hint = signalLabels[signal] + " → choose a highlighted GPIO.";
  else if (selectedPin !== undefined) hint = `GP${selectedPin} → ${roles.join(" · ")}`;
  else if (scene.choice) {
    const type = scene.choice.dataset.port ? powerType(scene.choice) : sourceType(scene.choice);
    const mate =
      type === ground
        ? "a GND pin"
        : type === sensorSupply
          ? "Pico 3V3"
          : type === "return"
            ? "fan return on the external supply"
            : "external supply +";
    hint =
      scene.choice.getAttribute("aria-label") +
      " → " +
      (scene.choice.dataset.port
        ? mate
        : type === ground
          ? "a ground terminal"
          : type === sensorSupply
            ? "sensor VDD"
            : type === "return"
              ? "fan GND pin 1"
              : "fan supply pin 2");
  }
  if (scene.choice?.dataset.kind) hint = scene.choice.getAttribute("aria-label") + " → choose a highlighted terminal.";
  if (selectedPin !== undefined) {
    const names = ports
      .filter((port) => !port.closest("[hidden]") && pair(port, scene.choice))
      .map((port) => port.getAttribute("aria-label"));
    if (names.length) hint = "GP" + selectedPin + " → " + roles.concat(names).join(" · ");
  }
  if (scene.choice?.dataset.port === vsys) hint = "VSYS → choose a regulated power output.";
  if (scene.choice?.dataset.source && sourceType(scene.choice) === "external") {
    const warning = voltageWarning(scene.choice);
    if (warning) hint += " " + warning;
  }
  setText(
    "diagram-hint",
    shared ? "Shared copy · Flip switches and click components to adjust voltage. Changes reset on reload." : hint,
  );
}
