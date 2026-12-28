import { $, setText, ground, sensorSupply, vsys, element, showStrip } from "./dom.js";
import { Signal, wiringGroups, wiringParts, pinBus } from "/debug/pico-pins.js";
import { terminals, terminalFor } from "/debug/wiring-draft.js";
import { rail } from "/manage/circuit.js";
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
function headerPin(value, number, pins, sources) {
  const button = Object.assign(element("button"), { type: "button", disabled: true });
  const gpio = Number.isInteger(value);
  const label = gpio ? "GP" + value : value;
  const address = String(number);
  button.append(element("small", address), element("span", label));
  button.setAttribute("aria-label", "Pin " + address + ", " + label);
  if (gpio) {
    pins.set(value, button);
    button.dataset.gpio = String(value);
  } else if (value === sensorSupply || value === ground) {
    sources.set(address, button);
    button.dataset.source = address;
    if (value === ground) button.dataset.port = "pin-" + address + "-ground";
  } else if (value === "VSYS") button.dataset.port = vsys;
  return button;
}
export function createPins({ pins, sources }, { header }) {
  pins.clear();
  const buttons = header.map((value, i) => headerPin(value, i + 1, pins, sources));
  const split = buttons.length / 2;
  $("left-pins").replaceChildren(...buttons.slice(0, split));
  $("right-pins").replaceChildren(...buttons.slice(split).reverse());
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

function sharedControls({ canvas, parts }) {
  for (const field of canvas.querySelectorAll(".part-settings input,.part-settings select,.erase"))
    field.disabled = !field.matches('[data-setting="volts"]');
  for (const part of parts) {
    const handle = part.querySelector(".grip");
    const toggle = handle.classList.contains("toggle");
    const supply = part.querySelector('[data-setting="volts"]');
    handle.disabled = !(toggle || supply);
    if (toggle) handle.title = "Flip switch";
    else if (supply) {
      handle.title = "Change voltage";
      handle.setAttribute("aria-haspopup", "dialog");
    } else handle.title = "Shared board";
  }
}

function sensorControls({ draft, wiring, editable }) {
  const connected = draft.sensorConnected;
  const address = $("sensor-address");
  address.disabled = !editable;
  address.value = wiring.sensor.address;
  $("sensor-settings").hidden = !connected;
  $("sensor-instructions").hidden = connected;
  setText("bus", "I²C" + wiring.sensor.bus);
}

function signalPads({ signalButtons, selection }, show) {
  for (const { button, terminal } of signalButtons) {
    const line = terminal.signal;
    const gpio = terminal.assigned(selection.wiring);
    const caption = signalLabels[line];
    const wired = gpio !== null;
    const label = wired ? caption + ", GP" + gpio : caption;
    show(button);
    button.title = wired ? "Connected to GP" + gpio : "Connect " + caption;
    button.dataset.wire = wired ? line : "";
    button.setAttribute("aria-label", label);
  }
}

function powerPads({ power, ports, sources }, show) {
  function present(contact, target) {
    show(contact);
    contact.dataset.wire = target?.dataset.port ?? "";
    contact.toggleAttribute("data-return", !!target && power.powerType(target) === rail.negative);
  }
  const caption = (button) => button.getAttribute("aria-label");
  for (const input of ports) {
    const pin = power.powerTarget(input);
    present(input, pin && input);
    input.title = pin ? "Disconnect from " + caption(pin) : "Connect " + caption(input);
  }
  for (const pin of sources.values()) {
    if (pin.dataset.port && power.powerTarget(pin)) continue;
    const feed = power.connectedPort(pin);
    present(pin, feed);
    pin.title = feed ? "Disconnect " + caption(feed) : caption(pin);
  }
}

export function renderTerminals(scene) {
  const { selection, pins, ports, parts } = scene;
  const { catalog, board, wiring, draft, shared, editable: enabled } = selection;
  const { attached, pair, matchesPort, connectedPort, powerType, sourceType, voltageWarning } = scene.power;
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
  sensorControls(selection);
  if (shared) sharedControls(scene);
  signalPads(scene, showConnector);
  powerPads(scene, showConnector);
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
