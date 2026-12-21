import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";

const $ = (id) => document.getElementById(id);
const client = createJsonClient();
const requests = new RequestScope();
const devicesPath = "/api/devices";
const picosPath = "/api/picos";
const configurationPath = (id) => `${devicesPath}/${encodeURIComponent(id)}/configuration`;
const usbConfigurationPath = (id) => `${picosPath}/${encodeURIComponent(id)}/configuration`;
const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
const signalFeatures = { sda: "mcp9808", scl: "mcp9808", pwm: "fan", tach: "fan" };
const signalLabels = {
  sda: "MCP9808 / SDA",
  scl: "MCP9808 / SCL",
  pwm: "PWM controller / PWM",
  tach: "PWM controller / tach",
};
let catalog;
let targets = [];
let selected = null;
let wiring = null;
let installed = null;
let busy = false;
let inspecting = false;
let timer = null;
let activeRunId = null;
let signedIn = false;
let choice = null;
let storageKey;
function remember(key) {
  try {
    if (key) localStorage.setItem(storageKey, key);
    else localStorage.removeItem(storageKey);
  } catch {
    /* Storage can be disabled by the browser. */
  }
}
function remembered() {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}
let inspectionError = "";
let imageChanged = false;
let leaving = false;

const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const features = () =>
  selected?.connection === "wifi" ? (selected.configuration?.features ?? null) : (installed?.features ?? null);
const hasFeature = (id) => Boolean(features()?.includes(id));
const savedWiring = () =>
  selected?.connection === "wifi" ? (selected.configuration?.reportedWiring ?? null) : (installed?.wiring ?? null);
const desiredWiring = () =>
  selected?.connection === "wifi" ? (selected.configuration?.wiring ?? null) : (installed?.wiring ?? null);
const dirty = () => Boolean(wiring && desiredWiring() && !equal(wiring, desiredWiring()));
const configurable = () =>
  Boolean(!inspecting && selected?.available && savedWiring() && (hasFeature("mcp9808") || hasFeature("fan")));
function setText(id, message) {
  if ($(id).textContent !== message) $(id).textContent = message;
}
function notice(message, error = false) {
  setText("notice", message);
  $("notice").className = error ? "error" : "";
}
function endSession() {
  stopDebug();
  signedIn = false;
  requests.reset();
  clearTimeout(timer);
  selected = wiring = installed = null;
  targets = [];
  busy = inspecting = false;
  $("configuration").hidden = true;
  $("workspace").hidden = true;
  $("login-section").hidden = false;
  $("logout").hidden = true;
  $("refresh").hidden = true;
  $("pico-list").replaceChildren();
  drag = null;
  choice = null;
}
function fail(error) {
  if ([401, 403].includes(error.status)) endSession();
  notice(error.message, true);
}
function pending(configuration) {
  return (
    configuration &&
    (configuration.appliedRevision !== configuration.revision ||
      !equal(configuration.reportedWiring, configuration.wiring))
  );
}
async function refresh() {
  if (
    selected?.connection === "usb" &&
    dirty() &&
    !confirm("Discard unsaved connection changes and read this Pico again?")
  )
    return;
  const request = requests.begin("inventory");
  $("refresh").disabled = true;
  try {
    const [network, usb] = await Promise.allSettled([
      client.request(`${devicesPath}/picos`, { signal: request.signal }),
      client.request(picosPath, { signal: request.signal }),
    ]);
    if (!request.isCurrent()) return;
    if (network.status === "rejected") throw network.reason;
    if (usb.status === "rejected" && [401, 403].includes(usb.reason.status)) throw usb.reason;
    catalog = network.value;
    activeRunId = usb.status === "fulfilled" ? usb.value.activeRunId : null;
    targets = [
      ...(usb.status === "fulfilled"
        ? usb.value.targets.map((target) => ({ ...target, connection: "usb", key: `usb:${target.id}` }))
        : []),
      ...network.value.devices.map((target) => ({
        ...target,
        connection: "wifi",
        key: `wifi:${target.id}`,
        available: ["online", "degraded"].includes(target.status),
      })),
    ];
    if (!selected) {
      const key = remembered();
      const match = targets.find((target) => target.key === key);
      if (match) await choose(match);
    } else {
      const target = targets.find((item) => item.key === selected.key);
      if (target) {
        const unsaved = dirty(),
          replaced =
            target.connection === "wifi" && target.configuration?.installId !== selected.configuration?.installId;
        selected = { ...selected, ...target };
        if (target.connection === "wifi" && target.configuration) {
          if (unsaved && replaced) imageChanged = true;
          else if (!unsaved) wiring = structuredClone(target.configuration.wiring);
        }
      } else selected = { ...selected, available: false };
      if (selected.connection === "usb" && !activeRunId && !busy && !inspecting && selected.available)
        await choose(selected);
      else render();
    }
    renderTargets();
    notice(
      usb.status === "rejected"
        ? `Wi-Fi devices loaded. USB discovery failed: ${usb.reason.message}`
        : `${targets.length} Picos available to select.`,
    );
  } catch (error) {
    if (request.isCurrent()) fail(error);
  } finally {
    if (request.isCurrent()) $("refresh").disabled = false;
    request.finish();
  }
}
function renderTargets() {
  $("devices-empty").hidden = targets.length > 0;
  const list = $("pico-list");
  const entries = [...targets];
  if (selected && !targets.some((t) => t.key === selected.key)) entries.push(selected);
  list.replaceChildren(
    ...entries.map((target) => {
      const row = element("li", "");
      const button = element("button", "");
      button.type = "button";
      button.dataset.target = target.key;
      button.setAttribute("aria-pressed", String(target.key === selected?.key));
      button.disabled = busy;
      const kind = target.connection === "wifi" ? "Wi-Fi" : "USB";
      const status = target.available ? target.ip || target.uniqueId || target.mode || "Connected" : "Unavailable";
      button.append(element("strong", target.name), element("small", kind + " · " + status));
      if (target.key === selected?.key) button.append(element("span", "Open"));
      button.onclick = () => {
        if (busy || selected?.key === target.key || (dirty() && !confirm("Discard unsaved connection changes?")))
          return;
        remember(target.key);
        void choose(target);
        list.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
      };
      row.append(button);
      return row;
    }),
  );
}
async function choose(target) {
  if (busy) return;
  stopDebug();
  const request = requests.begin("selection");
  requests.cancel("poll");
  clearTimeout(timer);
  choice = drag = null;
  selected = target;
  installed = null;
  wiring = target ? structuredClone(catalog.defaults) : null;
  inspecting = Boolean(target);
  inspectionError = "";
  imageChanged = false;
  setText("apply-status", "");
  setText("apply-error", "");
  renderTargets();
  $("configuration").hidden = !target;
  if (!target) {
    request.finish();
    return;
  }
  render();
  try {
    if (target.connection === "wifi") {
      const result = await client.request(configurationPath(target.id), { signal: request.signal });
      if (!request.isCurrent()) return;
      selected = { ...target, configuration: result.configuration };
      if (result.configuration) wiring = structuredClone(result.configuration.wiring);
    } else if (target.mode === "runtime" && target.available && !activeRunId) {
      const state = await client.request(`${picosPath}/${encodeURIComponent(target.id)}/state`, {
        signal: request.signal,
      });
      if (!request.isCurrent()) return;
      installed = state;
      if (state.wiring) wiring = structuredClone(state.wiring);
    }
    inspecting = false;
    render();
    updateApplyStatus();
    if (target.connection === "wifi" && selected.configuration) schedulePoll();
  } catch (error) {
    if (request.isCurrent()) {
      inspecting = false;
      inspectionError = error.message;
      render();
      if ([401, 403].includes(error.status)) fail(error);
    }
  } finally {
    request.finish();
  }
}
function availablePins() {
  const transport =
    selected.connection === "wifi"
      ? selected.configuration?.transport
      : (installed?.wifi?.transport ?? catalog.defaultWifiTransport);
  return catalog.header.filter(
    (gpio) => typeof gpio === "number" && (transport !== "esp8285" || !catalog.reserved.includes(gpio)),
  );
}
function validation() {
  const sensor = wiring.sensor,
    fan = wiring.fan,
    pins = availablePins();
  if (sensor.enabled && !hasFeature("mcp9808")) return "MCP9808 is not imaged on this Pico.";
  if (fan.enabled && !hasFeature("fan")) return "PWM control is not imaged on this Pico.";
  if (sensor.enabled && (sensor.sda === null || sensor.scl === null))
    return "Connect both SDA and SCL to finish the temperature sensor.";
  if (fan.enabled && fan.pwm === null) return "Connect PWM to finish the fan. Tach is optional.";
  if (
    sensor.enabled &&
    (![sensor.sda, sensor.scl].every((p) => pins.includes(p)) ||
      sensor.sda % 2 ||
      sensor.scl % 2 !== 1 ||
      [sensor.sda, sensor.scl].some((p) => Math.floor(p / 2) % 2 !== sensor.bus))
  )
    return "Choose SDA and SCL pins on the selected I²C bus.";
  if (fan.enabled && (!pins.includes(fan.pwm) || (fan.tach !== null && !pins.includes(fan.tach))))
    return "Choose available PWM and tach pins.";
  const used = [
    ...(sensor.enabled ? [sensor.sda, sensor.scl] : []),
    ...(fan.enabled ? [fan.pwm, ...(fan.tach === null ? [] : [fan.tach])] : []),
  ];
  return new Set(used).size !== used.length ? "Each connection needs a separate GPIO." : "";
}
function status(id) {
  if (features() === null) return "Unknown · installed image unavailable";
  if (!hasFeature(id)) return "Not imaged";
  const saved = savedWiring();
  if (id === "mcp9808" || id === "fan") {
    if (!saved) return "Unknown · wiring unavailable";
    const connection = id === "mcp9808" ? saved.sensor : saved.fan;
    if (!connection.enabled) return "Not configured";
    return `Configured · ${connectionSummary(id, saved)}`;
  }
  return "Not configured";
}
function connectionSummary(id, value) {
  const connection = id === "mcp9808" ? value.sensor : value.fan;
  if (!connection.enabled) return "Not configured";
  const pin = (gpio) => (gpio === null ? "unconnected" : `GP${gpio}`);
  return id === "mcp9808"
    ? `I²C${connection.bus} / 0x${connection.address.toString(16)} / SDA ${pin(connection.sda)} / SCL ${pin(connection.scl)}`
    : `PWM ${pin(connection.pwm)} / tach ${pin(connection.tach)}`;
}
function connectionChange(id, draft) {
  const configuration = selected.configuration,
    key = id === "mcp9808" ? "sensor" : "fan";
  if (draft)
    return desiredWiring() && !equal(wiring[key], desiredWiring()[key])
      ? `Draft${!hasFeature(id) ? ` for ${id === "mcp9808" ? "MCP9808" : "PWM"} (${features() === null ? "image unavailable" : "not imaged"})` : ""} · ${connectionSummary(id, wiring)}`
      : "";
  if (!hasFeature(id)) return "";
  return selected.connection === "wifi" &&
    pending(configuration) &&
    !equal(configuration.wiring[key], configuration.reportedWiring[key])
    ? `Queued revision ${configuration.revision} · ${connectionSummary(id, configuration.wiring)}`
    : "";
}
function renderFeatureStatus() {
  setText(
    "feature-status",
    features() === null
      ? "Unknown"
      : catalog.features
          .filter((f) => hasFeature(f.id))
          .map((f) => f.label)
          .join(" · ") || "None",
  );
  $("features-empty").hidden = features() === null || hasFeature("mcp9808") || hasFeature("fan");
  for (const [prefix, id] of [
    ["sensor", "mcp9808"],
    ["fan", "fan"],
  ]) {
    setText(prefix + "-status", `On Pico · ${status(id)}`);
    for (const draft of [false, true]) {
      const change = connectionChange(id, draft),
        line = prefix + (draft ? "-draft" : "-queued");
      setText(line, change);
      $(line).hidden = !change;
    }
    $(prefix + "-summary").hidden = !hasFeature(id) && !connectionChange(id, true);
  }
}
function updateApplyStatus() {
  if (selected?.connection !== "wifi") return;
  const configuration = selected.configuration;
  setText(
    "apply-status",
    pending(configuration)
      ? `Revision ${configuration.revision} queued / waiting for the Pico to report its connections.`
      : configuration
        ? configuration.revision
          ? `Revision ${configuration.revision} applied / connections reported by the Pico.`
          : "Connections reported by the Pico."
        : "",
  );
}
const canvas = $("canvas");
const terminals = [...canvas.querySelectorAll("[data-signal]")];
const pins = new Map();
const signalGroup = (signal) => (signalFeatures[signal] === "fan" ? "fan" : "sensor");
const pinBus = (gpio) => Math.floor(gpio / 2) % 2;
const signals = Object.keys(signalFeatures);
function assigned(signal) {
  const part = wiring[signalGroup(signal)];
  return part.enabled ? part[signal] : null;
}
function onPin(gpio) {
  return signals.find((signal) => assigned(signal) === gpio);
}
function compatible(signal, gpio) {
  if (!hasFeature(signalFeatures[signal]) || !availablePins().includes(gpio)) return false;
  const taken = onPin(gpio);
  if (taken && taken !== signal) return false;
  if (signalGroup(signal) === "fan") return true;
  const partner = assigned(signal === "sda" ? "scl" : "sda");
  return gpio % 2 === (signal === "sda" ? 0 : 1) && (partner === null || pinBus(gpio) === pinBus(partner));
}
function connect(signal, gpio) {
  if (!compatible(signal, gpio)) return;
  const part = wiring[signalGroup(signal)];
  part[signal] = gpio;
  if (signalGroup(signal) === "sensor") part.bus = pinBus(gpio);
  choice = null;
  if (wiring.sensor.enabled && signalGroup(signal) === "sensor") {
    const other = signal === "sda" ? "scl" : "sda";
    if (assigned(other) === null) choice = canvas.querySelector(`[data-signal="${other}"]`);
  }
  if (signal === "tach" && wiring.fan.pwm === null) choice = canvas.querySelector('[data-signal="pwm"]');
  render();
}
function activate(button) {
  if (!button || button.disabled || busy || !configurable()) return;
  if (choice && choice !== button && Boolean(choice.dataset.signal) !== Boolean(button.dataset.signal)) {
    connect(button.dataset.signal || choice.dataset.signal, Number(button.dataset.gpio ?? choice.dataset.gpio));
    return;
  }
  choice = choice === button ? null : button;
  renderDiagram();
}
function selectedSignal() {
  return choice?.dataset.signal || onPin(Number(choice?.dataset.gpio));
}
$("disconnect").onclick = () => {
  const signal = selectedSignal();
  if (signal) wiring[signalGroup(signal)][signal] = null;
  choice = null;
  render();
};
function cancelWire() {
  choice = null;
  renderDiagram();
}
$("cancel-wire").onclick = cancelWire;
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && choice) cancelWire();
});
for (const group of ["sensor", "fan"]) {
  $("add-" + group).onclick = () => {
    const part = wiring[group];
    part.enabled = true;
    for (const signal of signals) if (signalGroup(signal) === group) part[signal] = null;
    const gpio = choice?.dataset.gpio;
    if (gpio !== undefined && group === "sensor") {
      connect(Number(gpio) % 2 === 0 ? "sda" : "scl", Number(gpio));
    } else {
      if (gpio === undefined) choice = null;
      render();
    }
  };
  $("remove-" + group).onclick = () => {
    wiring[group] = { ...desiredWiring()[group], enabled: false };
    choice = null;
    render();
  };
}
$("sensor-address").replaceChildren(
  ...Array.from({ length: 8 }, (_, index) => {
    const address = 0x18 + index;
    const option = element("option", "0x" + address.toString(16));
    option.value = String(address);
    return option;
  }),
);
$("sensor-address").onchange = () => {
  wiring.sensor.address = Number($("sensor-address").value);
  render();
};

function createPins() {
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
    }
    if (index < rows) $("left-pins").append(pin);
    else $("right-pins").prepend(pin);
  });
}
function renderDiagram() {
  if (!wiring || $("diagram-cell").hidden) {
    choice = null;
    return;
  }
  if (!pins.size) createPins();
  const enabled = configurable() && !busy;
  if (
    !enabled ||
    (choice?.dataset.signal &&
      (!hasFeature(signalFeatures[choice.dataset.signal]) || !wiring[signalGroup(choice.dataset.signal)].enabled))
  )
    choice = null;
  const selectedPin = choice?.dataset.gpio;
  const signal = choice?.dataset.signal;
  const free = availablePins();
  for (const [gpio, pin] of pins) {
    const assignedSignal = onPin(gpio);
    const reserved = !free.includes(gpio);
    pin.dataset.wire = assignedSignal ?? "";
    pin.setAttribute(
      "aria-label",
      `Pin ${catalog.header.indexOf(gpio) + 1}, GP${gpio}${reserved ? ", RADIO" : assignedSignal ? ", " + assignedSignal.toUpperCase() : ""}`,
    );
    pin.setAttribute("aria-pressed", String(choice === pin));
    pin.disabled =
      !enabled || reserved || (signal ? !compatible(signal, gpio) : !signals.some((id) => compatible(id, gpio)));
    pin.classList.toggle("eligible", Boolean(signal && !pin.disabled));
    pin.title = reserved ? "Reserved for Wi-Fi" : assignedSignal ? signalLabels[assignedSignal] : "GP" + gpio;
  }
  for (const group of ["sensor", "fan"]) {
    const supported = hasFeature(group === "fan" ? "fan" : "mcp9808");
    const add = $("add-" + group);
    add.hidden = !supported || wiring[group].enabled;
    add.disabled =
      !enabled ||
      Boolean(
        choice &&
        (selectedPin === undefined ||
          !signals.some((id) => signalGroup(id) === group && compatible(id, Number(selectedPin)))),
      );
    $(group + "-fields").hidden = !supported || !wiring[group].enabled;
    $("remove-" + group).disabled = !enabled;
  }
  $("fan-guide").hidden = $("fan-fields").hidden;
  $("sensor-settings").hidden = assigned("sda") === null || assigned("scl") === null;
  $("sensor-address").value = String(wiring.sensor.address);
  $("sensor-address").disabled = !enabled;
  setText("bus", "I²C" + wiring.sensor.bus);
  for (const button of terminals) {
    const id = button.dataset.signal;
    const gpio = assigned(id);
    button.disabled = !enabled || (selectedPin !== undefined && !compatible(id, Number(selectedPin)));
    button.setAttribute("aria-pressed", String(choice === button));
    button.setAttribute("aria-label", signalLabels[id] + (gpio === null ? "" : `, GP${gpio}`));
    button.dataset.wire = gpio === null ? "" : id;
    button.classList.toggle("eligible", selectedPin !== undefined && !button.disabled);
    button.title = gpio === null ? "Connect " + signalLabels[id] : "Connected to GP" + gpio;
  }
  const current = selectedSignal();
  const roles =
    selectedPin === undefined
      ? []
      : signals
          .filter((id) => compatible(id, Number(selectedPin)))
          .map((id) =>
            signalGroup(id) === "sensor"
              ? `I²C${pinBus(Number(selectedPin))} ${id.toUpperCase()}`
              : id === "pwm"
                ? "Fan PWM"
                : "Fan tach",
          );

  $("disconnect").hidden = !choice || !current || assigned(current) === null;
  $("cancel-wire").hidden = !choice;
  setText(
    "diagram-hint",
    signal
      ? `${signalLabels[signal]} → choose a highlighted GPIO.`
      : selectedPin !== undefined
        ? `GP${selectedPin} → ${current ? signalLabels[current] + ". Disconnect to reuse this pin." : roles.join(" · ")}`
        : !wiring.sensor.enabled && !wiring.fan.enabled
          ? "Add a part or choose a GPIO to start."
          : "Drag between a terminal and a GPIO, or tap both ends.",
  );
  drawWires();
}

function endpoint(button) {
  const box = button.getBoundingClientRect();
  const origin = $("wire-traces").getBoundingClientRect();
  const left = getComputedStyle(button).getPropertyValue("--side").trim() === "left";
  return {
    x: (left ? box.left : box.right) - origin.left,
    y: box.top + box.height / 2 - origin.top,
    left,
    height: box.height,
  };
}
function wire(from, to, signal) {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  const mid = (from.x + to.x) / 2;
  if (signal && from.left === to.left) {
    // Reach the far bank through the gap above the pin labels.
    const board = $("pico-board").getBoundingClientRect();
    const near = (to.left ? board.right : board.left) - $("wire-traces").getBoundingClientRect().left;
    const channel = (near + from.x) / 2;
    const y = to.y - to.height / 2;
    const turn = to.x + (to.left ? -1 : 1) * Math.min(7, Math.abs(from.x - near) / 3);
    path.setAttribute(
      "d",
      `M${from.x} ${from.y} C${channel} ${from.y} ${channel} ${y} ${near} ${y} H${to.x} Q${turn} ${y} ${turn} ${y + 7} V${to.y - 7} Q${turn} ${to.y} ${to.x} ${to.y}`,
    );
  } else path.setAttribute("d", `M${from.x},${from.y} C${mid},${from.y} ${mid},${to.y} ${to.x},${to.y}`);
  path.dataset.wire = signal ?? "";
  path.setAttribute("class", signal ? signalGroup(signal) + "-wire" : "preview");
  $("wire-traces").append(path);
}
let drag = null;
function drawWires() {
  $("wire-traces").replaceChildren();
  if (!selected || !wiring || !canvas.offsetWidth) return;
  const { width, height } = $("wire-traces").getBoundingClientRect();
  $("wire-traces").setAttribute("viewBox", `0 0 ${width} ${height}`);
  for (const terminal of terminals) {
    const id = terminal.dataset.signal;
    const pin = pins.get(assigned(id));
    if (pin && terminal.offsetWidth) wire(endpoint(terminal), endpoint(pin), id);
  }
  if (drag?.point) wire(endpoint(drag.start), drag.point);
}
const layout = new ResizeObserver(drawWires);
for (const part of [canvas, $("pico-board"), $("sensor-fields"), $("fan-fields")]) layout.observe(part);
const connector = (node) => node?.closest("button[data-signal],button[data-gpio]");
canvas.addEventListener("click", (event) => activate(connector(event.target)));
canvas.addEventListener("pointerdown", (event) => {
  const start = connector(event.target);
  if (!start || start.disabled || !event.isPrimary || event.button !== 0) return;
  drag = { start, id: event.pointerId };
});
canvas.addEventListener("pointermove", (event) => {
  if (drag?.id !== event.pointerId) return;
  if (!drag.point && connector(document.elementFromPoint(event.clientX, event.clientY)) === drag.start) return;
  if (!drag.point) {
    canvas.setPointerCapture(event.pointerId);
    choice = drag.start;
    renderDiagram();
  }
  const box = $("wire-traces").getBoundingClientRect();
  drag.point = { x: event.clientX - box.left, y: event.clientY - box.top };
  drawWires();
});
canvas.addEventListener("pointerup", (event) => {
  if (drag?.id !== event.pointerId) return;
  const moving = drag.point;
  drag = null;
  if (!moving || !choice) return;
  const target = connector(document.elementFromPoint(event.clientX, event.clientY));
  if (target && Boolean(target.dataset.signal) !== Boolean(choice?.dataset.signal)) activate(target);
  drawWires();
});
canvas.addEventListener("pointercancel", () => {
  drag = null;
  drawWires();
});

function render() {
  if (!selected || !wiring) return;
  if (!dirty()) imageChanged = false;
  $("configuration").hidden = false;
  $("selected-device").textContent = `${selected.name} / ${selected.ip || selected.uniqueId || selected.id}`;
  $("connection-kind").textContent = selected.connection === "usb" ? "USB" : "Wi-Fi";
  setText(
    "selection-status",
    inspecting
      ? "Reading installed image and wiring…"
      : selected.connection === "usb" && activeRunId
        ? "A USB imaging operation is active. Refresh when it finishes."
        : inspectionError
          ? `Could not read this Pico: ${inspectionError}`
          : !selected.available
            ? "This Pico is unavailable. Refresh after it reconnects."
            : imageChanged
              ? "The Pico image changed while you were editing. Your draft is kept; review its saved connections or discard the draft."
              : !savedWiring()
                ? "Image this Pico with the current firmware to read and configure its connections."
                : "",
  );
  $("retry-inspection").hidden = !inspectionError;
  $("selection-status").classList.toggle("error", Boolean(inspectionError));
  $("selection-status").classList.toggle("warning", imageChanged);
  const wifi = selected.connection === "wifi" && savedWiring() && (hasFeature("fan") || hasFeature("mcp9808"));
  $("debug-panel").hidden = !wifi;
  if (!wifi || !configurable() || pending(selected.configuration)) stopDebug();
  $("debug-toggle").disabled = !wifi || !configurable() || pending(selected.configuration) || busy;
  renderFeatureStatus();
  $("diagram-cell").hidden = !hasFeature("mcp9808") && !hasFeature("fan");
  $("wiring-fields").disabled = busy;
  setText("wiring-error", inspecting ? "" : validation());
  $("discard").hidden = !dirty();
  $("discard").disabled = busy;
  $("save").disabled =
    !configurable() ||
    busy ||
    !dirty() ||
    Boolean(validation()) ||
    (selected.connection === "usb" && Boolean(activeRunId));
  $("save").textContent = busy ? "Saving…" : "Save connections";
  $("save-description").textContent =
    activeRunId && selected.connection === "usb"
      ? "A USB imaging operation is active. Wait for it to finish."
      : dirty()
        ? "Unsaved connection changes. Saving preserves the installed features and restarts the Pico."
        : "Configure connections for the installed image. Its features remain unchanged.";
  const configuration = selected.configuration;
  setText(
    "temperature-reading",
    configuration?.sensorError ||
      (configuration?.celsius != null ? `${configuration.celsius.toFixed(2)} °C / reported by MCP9808` : ""),
  );
  renderDiagram();
}
function schedulePoll() {
  clearTimeout(timer);
  timer = setTimeout(() => void poll(), catalog.pollMilliseconds);
}
async function poll() {
  if (!signedIn || selected?.connection !== "wifi" || busy) return;
  const request = requests.begin("poll"),
    targetKey = selected.key;
  try {
    const { configuration } = await client.request(configurationPath(selected.id), { signal: request.signal });
    if (!request.isCurrent() || selected?.key !== targetKey) return;
    const replaced = configuration?.installId !== selected.configuration?.installId,
      unsaved = dirty();
    selected = { ...selected, configuration };
    if (replaced && configuration) {
      if (unsaved) imageChanged = true;
      else wiring = structuredClone(configuration.wiring);
    }
    setText("apply-error", "");
    updateApplyStatus();
    render();
    schedulePoll();
  } catch (error) {
    if (request.isCurrent()) {
      if ([401, 403].includes(error.status)) fail(error);
      else {
        setText("apply-error", `Could not read connection status: ${error.message}. Retrying…`);
        schedulePoll();
      }
    }
  } finally {
    request.finish();
  }
}
$("wiring-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || !configurable() || !dirty() || validation() || (selected.connection === "usb" && activeRunId)) return;
  const request = requests.begin("save"),
    targetKey = selected.key;
  requests.cancel("poll");
  clearTimeout(timer);
  stopDebug();
  choice = null;
  busy = true;
  setText("apply-error", "");
  renderTargets();
  render();
  try {
    const result = await client.request(
      selected.connection === "wifi" ? configurationPath(selected.id) : usbConfigurationPath(selected.id),
      { method: "PUT", body: wiring, signal: request.signal },
    );
    if (!request.isCurrent() || selected?.key !== targetKey) return;
    if (selected.connection === "wifi") {
      selected = { ...selected, configuration: result.configuration };
      imageChanged = false;
      updateApplyStatus();
    } else {
      installed = result;
      wiring = structuredClone(result.wiring);
      imageChanged = false;
      setText("apply-status", "Connections saved on the Pico / restarting with the same installed features.");
    }
  } catch (error) {
    if (request.isCurrent()) {
      setText("apply-error", `Save was not confirmed: ${error.message}. Check reported connections before retrying.`);
      if ([401, 403].includes(error.status)) fail(error);
    }
  } finally {
    if (request.isCurrent()) {
      busy = false;
      renderTargets();
      render();
      if (selected?.connection === "wifi") schedulePoll();
    }
    request.finish();
  }
});
$("refresh").addEventListener("click", () => void refresh());
$("logout").addEventListener("click", async () => {
  if (dirty() && !confirm("Discard unsaved connection changes and sign out?")) return;
  try {
    await client.request("/api/logout", { method: "POST" });
    remember(null);
    endSession();
    notice("Signed out.");
  } catch (error) {
    fail(error);
  }
});
$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await client.request("/api/login", {
      method: "POST",
      body: {
        ...($("username").value.trim() ? { username: $("username").value.trim() } : {}),
        password: $("password").value,
      },
    });
    $("password").value = "";
    await start();
  } catch (error) {
    fail(error);
  }
});
async function start() {
  try {
    const session = await client.request("/api/session");
    if (!session.owner && !session.scopes.includes("devices"))
      throw new Error("Devices access is required to configure Picos.");
    storageKey = JSON.stringify(["pico", session.username, new URL(location.href).searchParams.get("node")]);
    signedIn = true;
    $("login-section").hidden = true;
    $("workspace").hidden = false;
    $("logout").hidden = false;
    $("refresh").hidden = false;
    await refresh();
  } catch (error) {
    endSession();
    fail(error);
  }
}
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    leaving = false;
    selected = wiring = installed = null;
    busy = inspecting = false;
    $("configuration").hidden = true;
    void start();
  }
});
window.addEventListener("pagehide", () => {
  stopDebug();
  requests.reset();
  clearTimeout(timer);
});
void start();

$("discard").addEventListener("click", () => {
  choice = null;
  wiring = structuredClone(desiredWiring());
  imageChanged = false;
  setText("apply-error", "");
  render();
});
$("retry-inspection").addEventListener("click", () => void choose(selected));
document.addEventListener("click", (event) => {
  const anchor = event.target.closest("a[href]");
  if (!anchor || anchor.target === "_blank" || event.ctrlKey || event.metaKey || event.shiftKey || !dirty()) return;
  const destination = new URL(anchor.href, location.href);
  if (destination.pathname === location.pathname && destination.search === location.search) return;
  if (!confirm("Discard unsaved connection changes?")) event.preventDefault();
  else leaving = true;
});
window.addEventListener("beforeunload", (event) => {
  if (dirty() && !leaving) {
    event.preventDefault();
    event.returnValue = "";
  }
});

let debugging = false;
let debugTimer;
function stopDebug() {
  debugging = false;
  clearTimeout(debugTimer);
  requests.cancel("debug");
  $("debug-toggle").setAttribute("aria-pressed", "false");
  setText("debug-toggle", "Start debug");
  $("debug-view").hidden = true;
  $("debug-details").open = false;
  for (const id of ["debug-rows", "fan-plot", "sensor-plot"]) $(id).replaceChildren();
  $("sensor-stream").hidden = $("fan-stream").hidden = $("fan-key").hidden = true;
  setText("debug-stats", "");
}
function rawText(sample) {
  return sample.error ?? (sample.raw === null ? "—" : "0x" + sample.raw.toString(16).toUpperCase().padStart(4, "0"));
}
function plot(id, rows, key, low, high, style) {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  const start = rows[0].elapsed;
  const span = rows.at(-1).elapsed - start || 1;
  const range = high - low;
  let d = "",
    previous;
  for (const row of rows) {
    if (row[key] === null) {
      previous = null;
      continue;
    }
    const x = 4 + (412 * (row.elapsed - start)) / span;
    const y = range ? 88 - (80 * (row[key] - low)) / range : 48;
    if (style === "edges") d += `M${x},88 V${y}`;
    else d += `${previous?.sequence === row.sequence - 1 ? "L" : "M"}${x},${y} h0`;
    previous = row;
  }
  path.setAttribute("d", d);
  path.setAttribute("class", style);
  $(id).append(path);
}
function showSamples(data) {
  const { samples, skipped, ageMilliseconds, leaseMilliseconds, sampleMilliseconds } = data;
  const last = samples.at(-1);
  const { sensor, fan } = savedWiring();
  $("sensor-stream").hidden = !hasFeature("mcp9808");
  $("fan-stream").hidden = !hasFeature("fan");
  const stale = last && ageMilliseconds >= leaseMilliseconds;
  setText(
    "debug-state",
    !last
      ? "Waiting for the Pico. Debug support requires a USB image with live readings."
      : stale
        ? "Stream interrupted. Showing the last received samples."
        : "Receiving samples from the Pico",
  );
  $("debug-state").className = stale ? "warning" : "";
  for (const id of ["sensor-plot", "fan-plot", "debug-rows"]) $(id).replaceChildren();
  setText("debug-sensor-pins", connectionSummary("mcp9808", savedWiring()));
  setText("debug-fan-pins", connectionSummary("fan", savedWiring()));
  for (const id of ["debug-temperature", "debug-register", "debug-duty", "debug-rpm", "debug-stats"]) setText(id, "");
  $("fan-key").hidden = !fan.enabled || last?.edges == null;
  if (!last) return;
  const rows = samples.map((item, i) => ({
    ...item,
    pulses:
      i && item.edges !== null && samples[i - 1].edges !== null && item.edges >= samples[i - 1].edges
        ? item.edges - samples[i - 1].edges
        : null,
  }));
  if (sensor.enabled) {
    setText(
      "debug-temperature",
      last.error ?? (last.celsius === null ? "Waiting for a reading" : last.celsius.toFixed(2) + " °C"),
    );
    const temperatures = rows.map((r) => r.celsius).filter((t) => t !== null);
    const low = Math.min(...temperatures),
      high = Math.max(...temperatures);
    setText(
      "debug-register",
      "Ambient register · " +
        rawText(last) +
        (temperatures.length ? ` · ${low.toFixed(2)} to ${high.toFixed(2)} °C` : ""),
    );
    if (temperatures.length) plot("sensor-plot", rows, "celsius", low, high, "temperature");
  }
  if (fan.enabled) {
    setText("debug-duty", last.percent === null ? "Waiting for PWM" : `${last.percent}% duty · ${last.hz} Hz`);
    const peak = Math.max(1, ...rows.map((r) => r.pulses ?? 0));
    setText(
      "debug-rpm",
      last.edges === null
        ? "Tach not connected"
        : `${data.rpm ?? "—"} RPM · ${last.edges} edges since boot · ${last.level ? "high" : "low"}`,
    );
    plot("fan-plot", rows, "pulses", 0, peak, "edges");
    plot("fan-plot", rows, "percent", 0, 100, "duty");
  }
  const elapsed = last.elapsed - samples[0].elapsed;
  const rate = elapsed ? (((samples.length - 1) * 1000) / elapsed).toFixed(1) : "—";
  setText(
    "debug-stats",
    `${rate} samples/s · target ${sampleMilliseconds} ms · ${samples.length} samples · ${skipped} skipped · ${ageMilliseconds} ms since upload`,
  );
  if ($("debug-details").open)
    $("debug-rows").replaceChildren(
      ...rows.reverse().map((row) => {
        const tr = element("tr", "");
        for (const value of [
          row.sequence,
          row.elapsed,
          rawText(row),
          row.celsius,
          row.percent === null ? null : row.percent + "%",
          row.hz,
          row.pulses,
          row.level,
        ])
          tr.append(element("td", value ?? "—"));
        return tr;
      }),
    );
}
async function readDebug() {
  if (!debugging) return;
  const req = requests.begin("debug");
  let delay = catalog.pollMilliseconds;
  try {
    const data = await client.request(`${devicesPath}/${encodeURIComponent(selected.id)}/debug`, {
      method: "POST",
      signal: req.signal,
    });
    if (!req.isCurrent()) return;
    delay = data.reportMilliseconds;
    showSamples(data);
  } catch (error) {
    if (!req.isCurrent()) return;
    if ([401, 403].includes(error.status)) {
      fail(error);
      return;
    }
    setText("debug-state", "Stream paused · " + error.message);
  } finally {
    if (req.isCurrent() && debugging) debugTimer = setTimeout(readDebug, delay);
    req.finish();
  }
}
$("debug-toggle").onclick = () => {
  if (debugging) {
    stopDebug();
    return;
  }
  debugging = true;
  $("debug-toggle").setAttribute("aria-pressed", "true");
  setText("debug-toggle", "Stop debug");
  setText("debug-state", "Starting capture…");
  $("debug-view").hidden = false;
  void readDebug();
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopDebug();
});
