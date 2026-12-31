import { $, setText, ground, sensorSupply, vsysPin, vsys, element, showStrip } from "./dom.js";
import { Signal, wiringGroups, wiringParts, pinBus } from "/debug/pico-pins.js";
import { terminals, terminalFor } from "/debug/wiring-draft.js";
import { rail, editableSetting } from "/manage/circuit.js";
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
const contacts = new Map([
  [ground, ["a GND pin", "a ground terminal"]],
  [sensorSupply, ["Pico 3V3", "sensor VDD"]],
  [rail.negative, ["fan return on the external supply", "fan GND pin 1"]],
  [rail.external, ["external supply +", "fan supply pin 2"]],
]);

export function createPins({ pins, sources }, { header }) {
  pins.clear();
  const left = [],
    right = [];
  for (const [index, value] of header.entries()) {
    const number = String(index + 1);
    const gpio = Number.isInteger(value);
    const name = gpio ? "GP" + value : value;
    const pin = Object.assign(element("button"), {
      type: "button",
      disabled: true,
      ariaLabel: `Pin ${number}, ${name}`,
    });
    pin.append(element("small", number), element("span", name));
    if (gpio) {
      pin.dataset.gpio = value;
      pins.set(value, pin);
    } else if (value === sensorSupply || value === ground) {
      pin.dataset.source = number;
      sources.set(number, pin);
      if (value === ground) pin.dataset.port = "pin-" + number + "-ground";
    } else if (value === vsysPin) pin.dataset.port = vsys;
    if (index < header.length / 2) left.push(pin);
    else right.unshift(pin);
  }
  $("left-pins").replaceChildren(...left);
  $("right-pins").replaceChildren(...right);
}

function configure(selection) {
  const { board, catalog, editable, wiring, virtual, shared, draft } = selection;
  for (const group of wiringGroups) {
    const part = wiringParts[group];
    const supported = board.supports(part);
    const present = part.active(wiring);
    Object.assign($("add-" + group), { hidden: !supported || present, disabled: !editable });
    $("remove-" + group).disabled = !editable;
    $(group + "-fields").hidden = !supported || !present;
  }
  $("press-button").hidden = $("encoder-controls").hidden = !virtual || !!shared;
  const targets = board.buttonTargets(wiring);
  function choices(select, control, optional) {
    const current = targets.includes(control.target) ? control.target : "";
    const values = optional || !current ? ["", ...targets] : targets;
    const prompt = optional ? "Monitor only" : "Choose a target";
    if (values.length !== select.length || values.some((value, index) => select.options[index].value !== value)) {
      const option = (value) => new Option(buttonTargetText[value]?.label ?? prompt, value);
      select.replaceChildren(...values.map(option));
    }
    select.value = current;
    select.disabled = !editable || !targets.length || (optional && !Number.isInteger(control.sw));
  }
  const { sensor, button, encoder, strip } = wiring;
  if (button) choices($("button-target"), button, false);
  choices($("encoder-target"), encoder, true);
  Object.assign($("sensor-address"), { disabled: !editable, value: sensor.address });
  $("sensor-settings").hidden = !draft.sensorConnected;
  $("sensor-instructions").hidden = draft.sensorConnected;
  setText("bus", "I²C" + sensor.bus);
  const pixels = $("strip-pixels");
  const count = Number.isFinite(strip.pixels) ? String(strip.pixels) : "";
  if (pixels.value !== count) pixels.value = count;
  pixels.max = catalog.strip.maxPixels;
  pixels.disabled = !editable;
  Object.assign($("strip-color"), { disabled: !editable, value: strip.color });
  const reported = selection.applied?.strip;
  if (!virtual) showStrip(reported?.enabled ? reported : null);
}

function sharedControls(parts) {
  for (const part of parts) {
    const handle = part.querySelector(".grip");
    let adjustable = false;
    for (const field of part.querySelectorAll(".part-settings input,.part-settings select,.erase")) {
      field.disabled = !editableSetting(field, true);
      adjustable ||= !field.disabled;
    }
    const toggle = editableSetting(handle, true);
    handle.disabled = !toggle && !adjustable;
    handle.title = toggle ? "Flip switch" : adjustable ? "Change voltage" : "Shared board";
    if (adjustable) handle.setAttribute("aria-haspopup", "dialog");
  }
}

function pinRole({ signal, part }, gpio) {
  if (part === wiringParts.sensor) return `I²C${pinBus(gpio)} ${signal.toUpperCase()}`;
  if (part === wiringParts.fan) return signal === Signal.Pwm ? "Fan PWM" : "Fan tach";
  return signalLabels[signal];
}

function renderPins(scene, show) {
  const { catalog, board, draft, wiring } = scene.selection;
  const { radio, logging } = board.pins(wiring.sensor);
  const roles = [];
  for (const [gpio, pin] of scene.pins) {
    const name = "GP" + gpio;
    const assigned = draft.at(gpio)?.signal ?? scene.power.connectedPort(pin)?.dataset.kind;
    const reserved = radio.includes(gpio) ? "RADIO" : logging.includes(gpio) ? "I²C LOGGING" : "";
    const role = reserved || assigned?.toUpperCase();
    pin.ariaLabel = `Pin ${catalog.header.indexOf(gpio) + 1}, ${name}` + (role ? ", " + role : "");
    pin.title = reserved ? "Reserved by the image" : assigned ? signalLabels[assigned] : name;
    pin.dataset.wire = assigned ?? "";
    const available = terminals.filter((terminal) => terminal.accepts(wiring, board, gpio));
    show(pin, !!assigned || available.length > 0 || scene.ports.some((port) => scene.power.matchesPort(port, pin)));
    if (scene.choice === pin) for (const terminal of available) roles.push(pinRole(terminal, gpio));
  }
  return roles;
}

function renderPower({ power, ports, sources }, show, roles) {
  function wire(contact, port) {
    contact.dataset.wire = port?.dataset.port ?? "";
    contact.toggleAttribute("data-return", !!port && power.powerType(port) === rail.negative);
    return show(contact);
  }
  for (const port of ports) {
    const source = power.powerTarget(port);
    port.title = source ? "Disconnect from " + source.ariaLabel : "Connect " + port.ariaLabel;
    if (wire(port, source && port) && !port.closest("[hidden]")) roles.push(port.ariaLabel);
  }
  for (const source of sources.values()) {
    if (source.dataset.port && power.powerTarget(source)) continue;
    const feed = power.connectedPort(source);
    source.title = feed ? "Disconnect " + feed.ariaLabel : source.ariaLabel;
    wire(source, feed);
  }
}

function hint({ selection, choice, power }, roles) {
  if (selection.shared)
    return "Shared copy · Flip switches and click components to adjust voltage. Changes reset on reload.";
  if (!choice) return "Drag a part to move it · Drag the grid to pan · Click a part for settings";
  const { signal, gpio, port, source, kind } = choice.dataset;
  if (gpio !== undefined) return `GP${gpio} → ${roles.join(" · ")}`;
  if (signal) return signalLabels[signal] + " → choose a highlighted GPIO.";
  if (port === vsys) return "VSYS → choose a regulated power output.";
  const type = port ? power.powerType(choice) : power.sourceType(choice);
  const descriptions = contacts.get(type) ?? contacts.get(rail.external);
  const target = kind ? "choose a highlighted terminal." : descriptions[port ? 0 : 1];
  const warning = source && power.sourceType(choice) === rail.external && power.voltageWarning(choice);
  return `${choice.ariaLabel} → ${target}` + (warning ? " " + warning : "");
}

export function renderTerminals(scene) {
  const { selection, power, parts } = scene;
  const { editable, wiring } = selection;
  configure(selection);
  if (selection.shared) sharedControls(parts);
  if (scene.choice && (!editable || scene.choice.closest("[hidden]") || power.attached(scene.choice)))
    scene.choice = null;
  const { choice } = scene;
  function show(button, available = true) {
    const selected = button === choice;
    const eligible = !!choice && !!power.pair(choice, button);
    button.ariaPressed = String(selected);
    button.disabled = !editable || !available || (!!choice && !selected && !eligible);
    button.classList.toggle("eligible", eligible);
    return eligible;
  }
  for (const { terminal, button } of scene.signalButtons) {
    const gpio = terminal.assigned(wiring);
    const name = signalLabels[terminal.signal];
    button.dataset.wire = gpio === null ? "" : terminal.signal;
    button.ariaLabel = gpio === null ? name : `${name}, GP${gpio}`;
    button.title = gpio === null ? "Connect " + name : "Connected to GP" + gpio;
    show(button);
  }
  for (const part of parts) {
    const trunk = terminalFor(part.dataset.trunk);
    if (!trunk) continue;
    const assigned = trunk.assigned(wiring) !== null;
    for (const node of part.querySelectorAll("[data-through]")) {
      node.dataset.wire = assigned ? trunk.signal : "";
      node.disabled = !editable || !assigned || !!choice;
    }
  }
  const roles = renderPins(scene, show);
  renderPower(scene, show, roles);
  scene.readings();
  $("cancel-wire").hidden = !choice;
  setText("diagram-hint", hint(scene, roles));
}
