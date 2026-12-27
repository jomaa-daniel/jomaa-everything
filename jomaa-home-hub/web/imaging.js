import { setupSharing, sharedLinks, sharedDrawing, simulateSharedDrawing } from "/debug/sharing.js";
import { renderMonitor, clearMonitor, clickCount } from "/manage/pin-monitor.js";
import { setupFanControl } from "/manage/fan-control.js";
import { activityKey, wireActivity } from "/manage/wire-activity.js";
import {
  components,
  picoParts,
  addPartButton,
  makePart,
  partIcon,
  buildBody,
  ratings,
  readSettings,
  writeSettings,
  createsLoop,
  supplyVoltage,
  updateReadings,
  fanPower,
  fanVoltages,
  hasCommonGround,
  powerPath,
  loadPath,
  reachesHeader,
} from "/manage/circuit.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { openPrototype } from "/debug/prototype.js";
import { bindPointerDrag } from "/debug/pointer-drag.js";

const $ = (id) => document.getElementById(id);
const locationUrl = new URL(location.href);
const isPrototype = locationUrl.pathname.replace(/\/$/, "") === "/debug/prototype";
const node = locationUrl.searchParams.get("node");
for (const id of ["prototype-link", "prototype-back"]) {
  if (node !== null) {
    const url = new URL($(id).href);
    url.searchParams.set("node", node);
    $(id).href = url;
  }
}
if (isPrototype) {
  document.title = "Prototype board · Jomaa Home";
  $("debug-title").textContent = "Prototype board";
  document.querySelector(".header-path").textContent = "/ prototype board";
  $("prototype-back").hidden = false;
  $("notice").textContent = "Opening prototype board…";
}
let closePrototype;
const client = createJsonClient();
const requests = new RequestScope();
const devicesPath = "/api/devices";
const picosPath = "/api/picos";
const selectFanControl = setupFanControl(
  client,
  devicesPath,
  (error) => {
    if (![401, 403].includes(error.status)) return false;
    fail(error);
    return true;
  },
  observeFan,
);
const activity = wireActivity($("wire-traces"));
const simulatorKey = "simulator";
const configurationPath = (id) => `${devicesPath}/${encodeURIComponent(id)}/configuration`;
const usbConfigurationPath = (id) => `${picosPath}/${encodeURIComponent(id)}/configuration`;
const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
const wiringFeatures = Object.fromEntries(Object.entries(picoParts).map(([kind, part]) => [kind, part.feature]));
const wiringGroups = Object.keys(wiringFeatures);
const signalGroups = {
  sda: "sensor",
  scl: "sensor",
  pwm: "fan",
  tach: "fan",
  clk: "encoder",
  dt: "encoder",
  sw: "encoder",
  data: "strip",
  gpio: "button",
};
const signalLabels = {
  sda: "MCP9808 / SDA",
  scl: "MCP9808 / SCL",
  pwm: "PWM controller / PWM",
  tach: "PWM controller / tach",
  clk: "Rotary encoder / CLK",
  dt: "Rotary encoder / DT",
  sw: "Rotary encoder / SW",
  data: "WS2815 / DIN",
  gpio: "Momentary button / GPIO",
};
const buttonTargetText = {
  fan: { label: "Fan PWM", active: "Fan PWM enabled", paused: "Fan paused" },
  strip: { label: "WS2815 RGB strip", active: "Strip enabled", paused: "Strip off" },
};
function buttonTargets(board) {
  return catalog.buttonTargets.filter((group) => board[group].enabled);
}
function renderButtonTarget(select, control, enabled, optional = false) {
  const targets = buttonTargets(wiring);
  const target = targets.includes(control.target) ? control.target : "";
  const choices = optional || !target ? ["", ...targets] : targets;
  const prompt = optional ? "Monitor only" : "Choose a target";
  if (choices.length !== select.options.length || choices.some((value, i) => select.options[i].value !== value))
    select.replaceChildren(...choices.map((value) => new Option(buttonTargetText[value]?.label ?? prompt, value)));
  select.value = target;
  select.disabled = !enabled || !targets.length;
}
let catalog;
let targets = [];
let selected = null;
let wiring = null;
let installed = null;
let busy = false;
let inspecting = false;
let timer = null;
let activeRunId = null;
let discoveryError = "";
let owner = false;
let shared = null;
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
const wifiConfiguration = () => selected?.wifi?.configuration;
const wifiReady = () => Boolean(selected?.wifi?.available && wifiConfiguration());
const usbReady = () => Boolean(selected?.usb?.available && selected.usb.mode === "runtime" && !activeRunId);
const wifiWiring = () => (wifiReady() || !installed ? wifiConfiguration() : null);
const features = () => wifiWiring()?.features ?? installed?.features ?? null;
const hasFeature = (id) => Boolean(features()?.includes(id));
const hasWiringFeature = () => Object.values(wiringFeatures).some(hasFeature);
const savedWiring = () => wifiWiring()?.reportedWiring ?? installed?.wiring ?? null;
const desiredWiring = () => wifiWiring()?.wiring ?? installed?.wiring ?? null;
const hasBoardWiring = () => Boolean(savedWiring() && hasWiringFeature());
const reachable = (board) => board?.wifi?.available || board?.usb?.available;
let simulating = false;
let offlineDraft = null;
const standalone = () => selected?.key === simulatorKey;
const virtual = () => simulating || standalone();
const virtualDrawing = () => simulating && !hasBoardWiring() && !offlineDraft;
const virtualPart = (group) => simulating && !hasFeature(wiringFeatures[group]);
const disconnected = () => !standalone() && !reachable(selected);
const canWire = (group) =>
  virtualDrawing() ||
  (disconnected() && !hasBoardWiring()) ||
  hasFeature(wiringFeatures[group]) ||
  (["strip", "button"].includes(group) && virtualPart(group));
const dirty = () =>
  Boolean(!standalone() && !virtualDrawing() && wiring && !equal(wiring, desiredWiring() ?? catalog.defaults));
const boardReady = () =>
  !inspectionError && hasBoardWiring() && (wifiReady() || (usbReady() && Boolean(installed?.wiring)));
const configurable = () => !shared && !inspecting && (virtual() || disconnected() || boardReady());
const canApply = () => configurable() && !virtual() && boardReady();
const unsavedChanges = () => dirty() && !equal(offlineDraft?.wiring, wiring);
const draftKey = () => JSON.stringify([storageKey, "draft", selected.key]);

function readDraft() {
  try {
    return JSON.parse(localStorage.getItem(draftKey()));
  } catch {
    return null;
  }
}

function syncDraft() {
  if (virtual() || inspecting || busy || (!offlineDraft && !disconnected())) return;
  try {
    if (!dirty()) {
      if (offlineDraft) localStorage.removeItem(draftKey());
      offlineDraft = null;
    } else if (unsavedChanges()) {
      const draft = { wiring: structuredClone(wiring), installId: wifiConfiguration()?.installId };
      localStorage.setItem(draftKey(), JSON.stringify(draft));
      offlineDraft = draft;
    }
  } catch {
    notice("This browser cannot save the wiring draft.", true);
  }
}
function setText(id, message) {
  if ($(id).textContent !== message) $(id).textContent = message;
}
function notice(message, error = false) {
  setText("notice", message);
  $("notice").className = error ? "error" : "";
}
function endSession() {
  closePrototype?.();
  closePrototype = null;
  $("prototype").hidden = $("prototype-link").hidden = true;
  stopSimulation();
  stopDebug();
  selectFanControl(null);
  resetActivity();
  simulating = false;
  signedIn = owner = false;
  $("board-sharing").close();
  $("share-board").hidden = true;
  $("shared-drawings").hidden = true;
  $("shared-drawings").replaceChildren();
  shared = diagramKey = simulationDrawing = null;
  requests.reset();
  clearTimeout(timer);
  selected = wiring = installed = offlineDraft = null;
  targets = [];
  discoveryError = "";
  busy = inspecting = false;
  $("configuration").hidden = true;
  $("workspace").hidden = true;
  $("login-section").hidden = false;
  $("logout").hidden = true;
  $("refresh").hidden = $("open-simulator").hidden = true;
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
function physicalBoards(usbTargets, wifiDevices) {
  const boards = new Map();
  for (const usb of usbTargets) {
    const key = usb.uniqueId ?? `usb:${usb.id}`;
    boards.set(key, { key, name: usb.name, usb, wifi: null });
  }
  for (const device of wifiDevices) {
    const key = device.uniqueId ?? `wifi:${device.id}`;
    const board = boards.get(key);
    const available = ["online", "degraded"].includes(device.status);
    boards.set(key, { key, name: device.name, usb: board?.usb ?? null, wifi: { ...device, available } });
  }
  return [...boards.values()];
}
function scheduleRefresh() {
  clearTimeout(timer);
  if (signedIn && catalog && !shared && !document.hidden)
    timer = setTimeout(() => void refresh({ automatic: true }), catalog.pollMilliseconds);
}
const cardStates = (boards) => boards.map((board) => [board.key, board.name, targetStatus(board)]);
async function refresh({ automatic = false } = {}) {
  if (shared || busy) return;
  if (inspecting) {
    scheduleRefresh();
    return;
  }
  clearTimeout(timer);
  const request = requests.begin("inventory");
  if (!automatic) $("refresh").disabled = true;
  try {
    const [network, usb] = await Promise.allSettled([
      client.request(`${devicesPath}/picos`, { signal: request.signal }),
      client.request(picosPath, { signal: request.signal }),
    ]);
    if (!request.isCurrent()) return;
    if (network.status === "rejected") throw network.reason;
    if (usb.status === "rejected" && [401, 403].includes(usb.reason.status)) throw usb.reason;
    const previousCards = cardStates(targets);
    const wasUsbReady = usbReady();
    const wasWifiReady = wifiReady();
    catalog = network.value;
    activeRunId = usb.status === "fulfilled" ? usb.value.activeRunId : null;
    targets = physicalBoards(usb.status === "fulfilled" ? usb.value.targets : [], network.value.devices);
    updateSimulationAction();
    if (!virtual() && !busy && !inspecting) {
      const key = selected?.key ?? remembered();
      if (key === simulatorKey) return openExample();
      const target = targets.find((item) => item.key === key);
      const unsaved = dirty();
      if (!selected && key) {
        const rememberedUsb = /^[0-9a-f]{16}$/.test(key) ? { key, name: `Pico ${key}`, usb: null, wifi: null } : null;
        if (target || rememberedUsb) await choose(target ?? rememberedUsb, { fetchWifi: false });
      } else if (selected) {
        const previous = selected;
        selected = target ?? {
          ...previous,
          usb: null,
          wifi: previous.wifi && { ...previous.wifi, available: false },
        };
        const before = previous.wifi?.configuration;
        const reported = wifiConfiguration();
        if (
          wifiReady() &&
          pending(before) &&
          reported.appliedRevision === before.revision &&
          !pending(reported) &&
          reported.reportedWiring.strip.enabled
        ) {
          confirmActivity([["data", reported.reportedWiring.strip.data, "out"]]);
        }
        if (unsaved && wifiConfiguration()?.installId !== previous.wifi?.configuration?.installId) imageChanged = true;
        if (
          !automatic ||
          (!wifiReady() && usbReady() && (!wasUsbReady || wasWifiReady || previous.usb?.id !== selected.usb?.id))
        ) {
          await readBoard({ preserveDraft: unsaved, fetchWifi: false });
        } else if (!equal(previous, selected) || wasUsbReady !== usbReady()) {
          if (wifiReady()) inspectionError = "";
          if (!unsaved) wiring = structuredClone(desiredWiring() ?? catalog.defaults);
          updateApplyStatus();
          render();
        }
      }
    } else if (simulating) {
      showConnectionStatus();
    }
    if (!request.isCurrent()) return;
    if (!automatic || !equal(previousCards, cardStates(targets))) renderTargets();
    const error = usb.status === "rejected" ? `Wi-Fi devices loaded. USB discovery failed: ${usb.reason.message}` : "";
    if (!automatic || error !== discoveryError) notice(error, Boolean(error));
    discoveryError = error;
  } catch (error) {
    if (request.isCurrent()) {
      discoveryError = error.message;
      fail(error);
    }
  } finally {
    if (request.isCurrent()) {
      $("refresh").disabled = false;
      scheduleRefresh();
    }
    request.finish();
  }
}
function targetStatus({ usb, wifi }) {
  const usbStatus = usb?.available ? (usb.mode === "bootsel" ? "USB BOOTSEL" : "USB") : "";
  const wifiStatus = wifi?.available ? "Wi-Fi" : "";
  if (!usbStatus && !wifiStatus) return "Disconnected";
  const needsImage = wifiStatus && !usbStatus && !wifi.configuration;
  return [usbStatus, wifiStatus, needsImage && "Needs imaging"].filter(Boolean).join(" · ");
}
function renderTargets() {
  const list = $("pico-list");
  const entries = [...targets];
  if (!standalone() && selected && !targets.some((target) => target.key === selected.key))
    entries.push({ ...selected, usb: null, wifi: null });
  $("devices-empty").hidden = entries.length > 0;
  list.replaceChildren(
    ...entries.map((target) => {
      const card = element("li", "");
      const button = element("button", "");
      button.type = "button";
      button.dataset.target = target.key;
      button.setAttribute("aria-pressed", String(target.key === selected?.key));
      button.disabled = busy;
      button.append(element("strong", target.name), element("small", targetStatus(target)));
      button.onclick = () => {
        if (
          busy ||
          selected?.key === target.key ||
          (unsavedChanges() && !confirm("Discard unsaved connection changes?"))
        )
          return;
        remember(target.key);
        void choose(targets.find((item) => item.key === target.key) ?? target);
        list.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
      };
      card.append(button);
      return card;
    }),
  );
}
async function choose(target, options) {
  if (busy) return;
  closeWireMenu();
  stopDebug();
  stopSimulation();
  resetActivity();
  choice = drag = null;
  if (virtual()) notice("");
  simulating = false;
  selected = target;
  installed = null;
  offlineDraft = readDraft();
  wiring = structuredClone(offlineDraft?.wiring ?? desiredWiring() ?? catalog.defaults);
  imageChanged = Boolean(
    offlineDraft?.installId && wifiConfiguration() && offlineDraft.installId !== wifiConfiguration().installId,
  );
  setText("apply-status", "");
  setText("apply-error", "");
  showMode();
  renderTargets();
  await readBoard({ ...options, preserveDraft: Boolean(offlineDraft) });
}
async function readBoard({ preserveDraft = false, fetchWifi = true } = {}) {
  const request = requests.begin("selection");
  clearTimeout(timer);
  const readWifi = fetchWifi && selected.wifi?.available;
  inspecting = Boolean(readWifi || (!wifiReady() && usbReady()));
  inspectionError = "";
  render();
  try {
    if (readWifi) {
      const { configuration } = await client.request(configurationPath(selected.wifi.id), { signal: request.signal });
      if (!request.isCurrent()) return;
      selected.wifi = { ...selected.wifi, configuration };
    }
    if (!wifiReady() && usbReady()) {
      const state = await client.request(`${picosPath}/${encodeURIComponent(selected.usb.id)}/state`, {
        signal: request.signal,
      });
      if (!request.isCurrent()) return;
      installed = state;
    }
    if (!preserveDraft) wiring = structuredClone(desiredWiring() ?? catalog.defaults);
    updateApplyStatus();
  } catch (error) {
    if (!request.isCurrent()) return;
    inspectionError = error.message;
    if ([401, 403].includes(error.status)) fail(error);
  } finally {
    if (request.isCurrent()) {
      inspecting = false;
      render();
      scheduleRefresh();
    }
    request.finish();
  }
}
function boardTransport() {
  return wifiWiring()?.transport ?? installed?.wifi?.transport ?? catalog.defaultWifiTransport;
}
function availablePins(group) {
  const transport = boardTransport();
  const loggingPins =
    hasFeature("i2c") && group !== "sensor"
      ? catalog.loggingBuses
          .filter(({ id }) => !wiring.sensor.enabled || id !== wiring.sensor.bus)
          .flatMap(({ sda, scl }) => [sda, scl])
      : [];
  return catalog.header.filter(
    (gpio) =>
      typeof gpio === "number" &&
      (transport !== "esp8285" || !catalog.reserved.includes(gpio)) &&
      !loggingPins.includes(gpio),
  );
}
function validation() {
  const { sensor, fan, encoder, strip, button } = wiring;
  const pins = availablePins();
  if (sensor.enabled && !hasFeature("mcp9808")) return "MCP9808 is not imaged on this Pico.";
  if (fan.enabled && !hasFeature("fan")) return "PWM control is not imaged on this Pico.";
  if (encoder.enabled && !hasFeature("encoder")) return "Rotary encoder is not imaged on this Pico.";
  if (strip.enabled && !canWire("strip")) return "WS2815 is not imaged on this Pico.";
  if (button && !canWire("button")) return "Momentary button is not imaged on this Pico.";
  if (button && !buttonTargets(wiring).includes(button.target)) return "Choose an enabled button target.";
  if (button && !pins.includes(button.gpio)) return "Connect the button to an available GPIO.";
  if (strip.enabled && !pins.includes(strip.data)) return "Connect DIN to an available GPIO.";
  if (strip.enabled && (!Number.isInteger(strip.pixels) || strip.pixels < 1 || strip.pixels > catalog.strip.maxPixels))
    return `Enter between 1 and ${catalog.strip.maxPixels} strip pixels.`;
  if (sensor.enabled && (sensor.sda === null || sensor.scl === null))
    return "Connect both SDA and SCL to finish the temperature sensor.";
  if (fan.enabled && fan.pwm === null) return "Connect PWM to finish the fan. Tach is optional.";
  if (encoder.enabled && (encoder.clk === null || encoder.dt === null))
    return "Connect both CLK and DT to finish the rotary encoder.";
  if (encoder.enabled && encoder.target && !buttonTargets(wiring).includes(encoder.target))
    return "Choose an enabled output for SW.";
  if (
    sensor.enabled &&
    (![sensor.sda, sensor.scl].every((p) => availablePins("sensor").includes(p)) ||
      sensor.sda % 2 ||
      sensor.scl % 2 !== 1 ||
      [sensor.sda, sensor.scl].some((p) => Math.floor(p / 2) % 2 !== sensor.bus))
  )
    return "Choose SDA and SCL pins on the selected I²C bus.";
  if (fan.enabled && (!pins.includes(fan.pwm) || (fan.tach !== null && !pins.includes(fan.tach))))
    return "Choose available PWM and tach pins.";
  const encoderPins = [encoder.clk, encoder.dt];
  if (encoder.sw !== undefined) encoderPins.push(encoder.sw);
  if (encoder.enabled && !encoderPins.every((p) => pins.includes(p))) return "Choose available CLK and DT pins.";
  const used = [
    ...(sensor.enabled ? [sensor.sda, sensor.scl] : []),
    ...(fan.enabled ? [fan.pwm, ...(fan.tach === null ? [] : [fan.tach])] : []),
    ...(encoder.enabled ? encoderPins : []),
    ...(strip.enabled ? [strip.data] : []),
    ...(button ? [button.gpio] : []),
  ];
  return new Set(used).size !== used.length ? "Each connection needs a separate GPIO." : "";
}
function connectionSummary(group, value) {
  const connection = value[group];
  if (!connection.enabled) return "Not configured";
  const pin = (gpio) => (gpio === null ? "unconnected" : `GP${gpio}`);
  if (group === "sensor")
    return `I²C${connection.bus} / 0x${connection.address.toString(16)} / SDA ${pin(connection.sda)} / SCL ${pin(connection.scl)}`;
  if (group === "fan") return `PWM ${pin(connection.pwm)} / tach ${pin(connection.tach)}`;
  const sw = connection.sw === undefined ? "" : ` / SW ${pin(connection.sw)}`;
  return `CLK ${pin(connection.clk)} / DT ${pin(connection.dt)}${sw}`;
}
function updateApplyStatus() {
  if (!wifiReady()) return;
  if (pending(wifiConfiguration())) setText("apply-status", "Saving to Pico…");
  else if ($("apply-status").textContent === "Saving to Pico…") setText("apply-status", "Saved");
}
const canvas = $("canvas");
const terminals = [...canvas.querySelectorAll("[data-signal]")];
const pins = new Map();
const signalGroup = (signal) => signalGroups[signal];
const wiredGroup = (group) => (group === "button" ? Boolean(wiring.button) : wiring[group].enabled);
const pinBus = (gpio) => Math.floor(gpio / 2) % 2;
const signals = Object.keys(signalGroups);
function assigned(signal) {
  const group = signalGroup(signal);
  return wiredGroup(group) ? (wiring[group][signal] ?? null) : null;
}
function onPin(gpio) {
  return signals.find((signal) => assigned(signal) === gpio);
}
function compatible(signal, gpio) {
  const group = signalGroup(signal);
  if (!canWire(group) || !availablePins(group).includes(gpio)) return false;
  const taken = onPin(gpio);
  if (taken && taken !== signal) return false;
  if (group !== "sensor") return true;
  const partner = assigned(signal === "sda" ? "scl" : "sda");
  return gpio % 2 === (signal === "sda" ? 0 : 1) && (partner === null || pinBus(gpio) === pinBus(partner));
}

ratings($("fan-fields"), "Rated", "Draw");
let ports = [...canvas.querySelectorAll("[data-port]")];
const sources = new Map([...canvas.querySelectorAll("[data-source]")].map((pin) => [pin.dataset.source, pin]));
let parts = [...canvas.querySelectorAll("#pico-board,.part")];
let diagramKey;
let diagram;
let moving = null;
const ground = "GND",
  sensorSupply = "3V3";
const vsys = "vsys";
function voltageWarning(pin) {
  const volts = supplyVoltage(pin, powerTarget);
  const { minVolts, maxVolts } = catalog.vsys;
  if (volts && volts >= minVolts && volts <= maxVolts) return "";
  return (
    (volts ? volts + " V is outside the VSYS range." : "Set the source voltage.") +
    " VSYS requires " +
    minVolts +
    "–" +
    maxVolts +
    " V."
  );
}
function showSupplyWarning() {
  const pin = powerTarget(canvas.querySelector('[data-port="vsys"]'));
  const warning = $("vsys-warning");
  warning.textContent = pin ? voltageWarning(pin) : "";
  warning.hidden = !warning.textContent;
}
function powerType(port) {
  if (port.dataset.port === vsys) return "external";
  if (port.dataset.source) return "return";
  if (port.dataset.kind) return port.dataset.kind;
  if (port.dataset.port === "fan-power") return "external";
  if (port.dataset.port === "fan-ground") return "return";
  return port.dataset.port === "vdd" ? sensorSupply : ground;
}
function sourceType(source) {
  return source.dataset.kind ?? catalog.header[Number(source.dataset.source) - 1] ?? source.dataset.source;
}
function sourceKey(pin) {
  return pin.dataset.source ?? Number(pin.dataset.gpio);
}
function lookupSource(key) {
  return typeof key === "number" ? pins.get(key) : sources.get(key);
}
function gpioSource(pin) {
  const seen = new Set();
  while (pin?.closest("[data-rail]")) {
    const part = pin.closest("[data-rail]");
    if (seen.has(part)) return null;
    seen.add(part);
    if (part.dataset.trunk) return assigned(part.dataset.trunk);
    pin = lookupSource(diagram.power[part.querySelector("[data-port]").dataset.port]);
  }
  return pin?.dataset.gpio === undefined ? null : Number(pin.dataset.gpio);
}
function gpioFor(port) {
  return gpioSource(lookupSource(diagram.power[port.dataset.port]));
}
function matchesPort(port, pin) {
  const type = powerType(port);
  if (pin.dataset.gpio === undefined) {
    if (pin.dataset.source === undefined || type !== sourceType(pin) || port.closest(".part") === pin.closest(".part"))
      return false;
    if (type !== "sda" && type !== "scl") return true;
  }
  const gpio = gpioSource(pin);
  if (gpio === null) return Boolean(pin.dataset.source);
  if (!availablePins().includes(gpio) || (pin.dataset.gpio !== undefined && onPin(gpio))) return false;
  if (type === "pwm" || type === "tach") return true;
  if (type === "analog") return [26, 27, 28].includes(gpio);
  if (type !== "sda" && type !== "scl") return false;
  const other = port.closest(".part").querySelector(type === "sda" ? '[data-kind="scl"]' : '[data-kind="sda"]');
  const partner = other ? gpioFor(other) : null;
  return gpio % 2 === (type === "sda" ? 0 : 1) && (partner === null || pinBus(partner) === pinBus(gpio));
}
function powerTarget(port) {
  if (port.closest("[hidden]")) return null;
  const source = lookupSource(diagram.power[port.dataset.port]);
  return source && !source.closest("[hidden]") && matchesPort(port, source) ? source : null;
}
function indexParts() {
  ports = [...canvas.querySelectorAll("[data-port]")];
  parts = [...canvas.querySelectorAll("#pico-board,.part")];
  sources.clear();
  for (const source of canvas.querySelectorAll("[data-source]")) sources.set(source.dataset.source, source);
}
function removePart(part) {
  if (shared) return;
  const incoming = part.querySelector("[data-port]");
  const through = part.querySelector('[data-source$="-out"]');
  const destination = through && connectedPort(through);
  const original = incoming && powerTarget(incoming);
  const outputs = new Set([...part.querySelectorAll("[data-source]")].map(sourceKey));
  for (const port of ports) {
    if (part.contains(port) || outputs.has(diagram.power[port.dataset.port])) delete diagram.power[port.dataset.port];
  }
  if (part.dataset.rail && destination && original) diagram.power[destination.dataset.port] = sourceKey(original);
  delete diagram.positions[part.id];
  if (diagram.grid) delete diagram.grid[part.id];
  delete diagram.settings[part.id];
  delete diagram.outputs.screens[part.id];
  diagram.items = diagram.items.filter((item) => item.id !== part.id);
  layout.unobserve(part);
  part.remove();
  choice = null;
  indexParts();
  saveDiagram();
  renderDiagram();
}
function insertPart(item) {
  const part = makePart(item, removePart, catalog.simulation.oled);
  $("extensions").append(part);
  bindMovement(part);
  layout.observe(part);
  return part;
}
for (const [kind, { name, paletteName = name }] of Object.entries(picoParts)) {
  $("add-" + kind).replaceChildren(partIcon(kind), paletteName);
  buildBody($(kind + "-fields"), name);
}
for (const button of $("wire-menu").querySelectorAll("[data-mode]")) button.prepend(partIcon(button.dataset.mode));
for (const [kind, spec] of Object.entries(components)) {
  if (spec.inline) continue;
  const add = addPartButton(kind, kind === "fan" ? "Extra fan" : spec.name, () => {
    if (shared) return;
    const item = { kind, id: "part-" + crypto.randomUUID() };
    diagram.items.push(item);
    const part = insertPart(item);
    indexParts();
    saveDiagram();
    renderDiagram();
    part.querySelector(".grip").focus({ preventScroll: true });
    part.scrollIntoView({ block: "center", inline: "nearest" });
  });
  add.dataset.add = kind;
  $("palette").append(add);
}
canvas.addEventListener("input", (event) => {
  if (!event.target.dataset.setting) return;
  if (shared && !event.target.matches('[data-setting="closed"],[data-setting="volts"]')) return;
  const part = event.target.closest(".part");
  diagram.settings[part.id] = readSettings(part);
  saveDiagram();
  updateReadings(parts, powerTarget, gpioFor, catalog.simulation.referenceVolts);
  showSupplyWarning();
  if (virtual()) queueSimulation();
  drawWires();
});
const viewport = $("board-scroll");
const plane = $("pan-plane");
let pan;
let zoomFocus;
let margin = { left: 0, top: 0, right: 0, bottom: 0 };
function resetPlane() {
  zoomFocus = null;
  margin = { left: 0, top: 0, right: 0, bottom: 0 };
  plane.style.padding = "";
  viewport.style.backgroundPosition = "";
  viewport.scrollTo(0, 0);
}
// Preserve the grid origin in the viewport when extending its top or left edge.
function extendPlane(left, top, right, bottom) {
  const x = viewport.scrollLeft - margin.left;
  const y = viewport.scrollTop - margin.top;
  const next = {
    left: Math.max(margin.left, Math.ceil(left)),
    top: Math.max(margin.top, Math.ceil(top)),
    right: Math.max(margin.right, Math.ceil(right)),
    bottom: Math.max(margin.bottom, Math.ceil(bottom)),
  };
  if (Object.keys(next).every((key) => margin[key] === next[key])) return;
  margin = next;
  plane.style.padding = `${margin.top}px ${margin.right}px ${margin.bottom}px ${margin.left}px`;
  viewport.style.backgroundPosition = margin.left + "px " + margin.top + "px";
  viewport.scrollTo(x + margin.left, y + margin.top);
}
function panTo(x, y) {
  extendPlane(-x, -y, x, y);
  viewport.scrollTo(x + margin.left, y + margin.top);
}
function centerView() {
  const bounds = parts.filter((part) => part.offsetWidth).map((part) => part.getBoundingClientRect());
  if (!bounds.length) return;
  const view = viewport.getBoundingClientRect();
  const middle = (start, end) =>
    (Math.min(...bounds.map((box) => box[start])) + Math.max(...bounds.map((box) => box[end]))) / 2;
  panTo(
    viewport.scrollLeft - margin.left + middle("left", "right") - view.left - viewport.clientWidth / 2,
    viewport.scrollTop - margin.top + middle("top", "bottom") - view.top - viewport.clientHeight / 2,
  );
}
$("center-view").onclick = centerView;
viewport.addEventListener("pointerdown", (event) => {
  if (!event.isPrimary || event.button !== 0 || event.target.closest(".part,#pico-board,.hit,button")) return;
  pan = {
    id: event.pointerId,
    x: viewport.scrollLeft - margin.left + event.clientX,
    y: viewport.scrollTop - margin.top + event.clientY,
  };
  viewport.setPointerCapture(event.pointerId);
  viewport.classList.add("panning");
});
viewport.addEventListener("pointermove", (event) => {
  if (pan?.id !== event.pointerId) return;
  const x = pan.x - event.clientX,
    y = pan.y - event.clientY;
  panTo(x, y);
});
viewport.addEventListener("lostpointercapture", (event) => {
  if (pan?.id !== event.pointerId) return;
  pan = null;
  viewport.classList.remove("panning");
});
const zooms = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5];
function setZoom(value) {
  diagram.zoom = zooms.includes(value) ? value : 1;
  canvas.style.transform = `scale(${diagram.zoom})`;
  $("zoom-reset").textContent = Math.round(diagram.zoom * 100) + "%";
  $("zoom-out").disabled = diagram.zoom === zooms[0];
  $("zoom-in").disabled = diagram.zoom === zooms.at(-1);
}
for (const [id, step] of [
  ["zoom-out", -1],
  ["zoom-in", 1],
  ["zoom-reset", 0],
]) {
  $(id).onclick = () => {
    const halfWidth = viewport.clientWidth / 2;
    const halfHeight = viewport.clientHeight / 2;
    const cx = viewport.scrollLeft - margin.left + halfWidth;
    const cy = viewport.scrollTop - margin.top + halfHeight;
    // Keep the exact board point across rounded browser scroll offsets.
    if (zoomFocus?.cx !== cx || zoomFocus.cy !== cy) zoomFocus = { x: cx / diagram.zoom, y: cy / diagram.zoom };
    setZoom(step ? zooms[zooms.indexOf(diagram.zoom) + step] : 1);
    panTo(zoomFocus.x * diagram.zoom - halfWidth, zoomFocus.y * diagram.zoom - halfHeight);
    zoomFocus.cx = viewport.scrollLeft - margin.left + halfWidth;
    zoomFocus.cy = viewport.scrollTop - margin.top + halfHeight;
    saveDiagram();
    drawWires();
  };
}
function connectedPort(source) {
  return ports.find((port) => powerTarget(port) === source);
}
function loadDiagram() {
  const path = [storageKey, "diagram", selected.key];
  if (virtualDrawing()) path.push(simulatorKey);
  const key = JSON.stringify(path);
  if (key === diagramKey) return;
  closeWireMenu();
  resetPlane();
  diagramKey = key;
  moving = null;
  let saved;
  try {
    saved = standalone() ? simulationDrawing : JSON.parse(localStorage.getItem(key));
  } catch {
    saved = null;
  }
  if (virtualDrawing()) wiring = structuredClone(saved?.wiring ?? catalog.defaults);
  for (const old of $("extensions").children) layout.unobserve(old);
  $("extensions").replaceChildren();
  diagram = { power: {}, positions: {}, settings: {}, items: [], grid: saved?.grid };
  diagram.outputs = saved?.outputs ?? { pwm: {}, screens: {} };
  diagram.controls = saved?.controls;
  setZoom(saved?.zoom);
  if (Array.isArray(saved?.items))
    for (const item of saved.items) {
      if (!item || !Object.hasOwn(components, item.kind) || !/^part-[0-9a-f-]+$/.test(item.id) || $(item.id)) continue;
      diagram.items.push(item);
      insertPart(item);
    }
  indexParts();
  for (const port of ports) {
    const target = lookupSource(saved?.power?.[port.dataset.port]);
    if (target && matchesPort(port, target) && !Object.values(diagram.power).includes(sourceKey(target)))
      diagram.power[port.dataset.port] = sourceKey(target);
  }
  for (const part of parts) {
    writeSettings(part, saved?.settings?.[part.id]);
    diagram.settings[part.id] = readSettings(part);
    const point = saved?.positions?.[part.id];
    if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) diagram.positions[part.id] = point;
  }
}
function saveDiagram() {
  if (shared) return;
  try {
    const drawing =
      standalone() || virtualDrawing()
        ? { ...diagram, wiring }
        : { ...diagram, power: physicalConnections(diagram.power) };
    localStorage.setItem(diagramKey, JSON.stringify(drawing));
  } catch {
    notice("This browser cannot save the diagram.", true);
  }
}
function attached(button) {
  const { gpio, signal, port, source } = button.dataset;
  if (signal) return assigned(signal) !== null;
  if (gpio !== undefined) return Boolean(onPin(Number(gpio)) || connectedPort(button));
  if (port && powerTarget(button)) return true;
  return source !== undefined && Boolean(connectedPort(button));
}
function pair(a, b) {
  if (!a || !b || a === b || attached(a) || attached(b)) return null;
  // Header grounds accept a return lead and can also feed a ground terminal.
  const input = (button) => button.dataset.signal || (button.dataset.port && !button.dataset.source);
  const terminal = input(a) ? a : input(b) ? b : a.dataset.port ? a : b;
  const pin = terminal === a ? b : a;
  const { signal, port } = terminal.dataset;
  if (signal && pin.dataset.gpio !== undefined && compatible(signal, Number(pin.dataset.gpio)))
    return { terminal, pin };
  if (port && matchesPort(terminal, pin)) {
    if (port === vsys && supplyVoltage(pin, powerTarget) && voltageWarning(pin)) return null;
    if (pin.dataset.source !== undefined && createsLoop(terminal.closest(".part"), pin.closest(".part"), powerTarget))
      return null;
    return { terminal, pin };
  }
  return null;
}
function clearSignal(signal) {
  if (signal === "sw") {
    delete wiring.encoder.sw;
    delete wiring.encoder.target;
    delete diagram.controls?.encoderClicks;
  } else wiring[signalGroup(signal)][signal] = null;
}
function detach(button) {
  const signal = button.dataset.signal || onPin(Number(button.dataset.gpio));
  if (signal) clearSignal(signal);
  else {
    const port = button.dataset.port && powerTarget(button) ? button : connectedPort(button);
    delete diagram.power[port.dataset.port];
    saveDiagram();
  }
}
function activate(button) {
  if (!button || button.disabled || busy || !configurable()) return;
  if (button === choice) choice = null;
  else if (attached(button)) {
    choice = null;
    detach(button);
  } else if (!choice) choice = button;
  else {
    const match = pair(choice, button);
    if (!match) return;
    const { terminal, pin } = match;
    const { signal, port } = terminal.dataset;
    if (signal) {
      const gpio = Number(pin.dataset.gpio);
      const part = wiring[signalGroup(signal)];
      part[signal] = gpio;
      if (signalGroup(signal) === "sensor") part.bus = pinBus(gpio);
    } else {
      for (const key of Object.keys(diagram.power))
        if (diagram.power[key] === sourceKey(pin)) delete diagram.power[key];
      diagram.power[port] = sourceKey(pin);
      saveDiagram();
    }
    choice = null;
  }
  render();
}
function cancelWire() {
  closeWireMenu();
  choice = null;
  renderDiagram();
}
$("cancel-wire").onclick = cancelWire;
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && choice) cancelWire();
});
for (const group of wiringGroups) {
  $("add-" + group).onclick = () => {
    if (shared) return;
    if (group === "button") {
      const available = buttonTargets(wiring);
      const { gpio, target } = catalog.button;
      wiring.button = { gpio, target: available.includes(target) ? target : (available[0] ?? target) };
    } else wiring[group].enabled = true;
    for (const signal of signals) if (signalGroup(signal) === group) clearSignal(signal);
    render();
  };
  $("remove-" + group).onclick = () => {
    if (shared) return;
    const baseline = standalone() ? catalog.defaults : (desiredWiring() ?? catalog.defaults);
    if (group === "button") {
      delete wiring.button;
      delete diagram.controls?.buttonClicks;
      delete diagram.power["button-ground"];
    } else wiring[group] = { ...baseline[group], enabled: false };
    if (group === "encoder") clearSignal("sw");
    if (wiring.encoder.target === group) delete wiring.encoder.target;
    choice = null;
    render();
  };
}
$("button-target").onchange = () => {
  wiring.button.target = $("button-target").value;
  delete diagram.controls?.buttonClicks;
  render();
};
$("encoder-target").onchange = () => {
  const target = $("encoder-target").value;
  if (target) wiring.encoder.target = target;
  else delete wiring.encoder.target;
  delete diagram.controls?.encoderClicks;
  render();
};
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
$("strip-pixels").oninput = () => {
  wiring.strip.pixels = $("strip-pixels").valueAsNumber;
  render();
};
$("strip-color").oninput = () => {
  wiring.strip.color = $("strip-color").value;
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
function renderDiagram() {
  if (!wiring || $("diagram-cell").hidden) {
    choice = null;
    return;
  }
  if (!pins.size) createPins();
  loadDiagram();
  const enabled = configurable() && !busy;
  if (!enabled || choice?.closest("[hidden]") || (choice && attached(choice))) choice = null;
  const selectedPin = choice?.dataset.gpio;
  const signal = choice?.dataset.signal;
  function showConnector(button, available = true) {
    const active = button === choice;
    const eligible = Boolean(choice && pair(choice, button));
    button.disabled = !enabled || !available || Boolean(choice && !active && !eligible);
    button.setAttribute("aria-pressed", String(active));
    button.classList.toggle("eligible", eligible);
  }
  const free = availablePins();
  const radio = boardTransport() === "esp8285" ? catalog.reserved : [];
  for (const [gpio, pin] of pins) {
    const assignedSignal = onPin(gpio) ?? connectedPort(pin)?.dataset.kind;
    const reserved = free.includes(gpio) ? "" : radio.includes(gpio) ? "RADIO" : "I²C LOGGING";
    const role = reserved || assignedSignal?.toUpperCase();
    pin.dataset.wire = assignedSignal ?? "";
    pin.setAttribute("aria-label", `Pin ${catalog.header.indexOf(gpio) + 1}, GP${gpio}${role ? ", " + role : ""}`);
    showConnector(
      pin,
      assignedSignal || signals.some((id) => compatible(id, gpio)) || ports.some((port) => matchesPort(port, pin)),
    );
    pin.title = reserved ? "Reserved by the image" : assignedSignal ? signalLabels[assignedSignal] : "GP" + gpio;
  }
  for (const group of wiringGroups) {
    const supported = canWire(group);
    const add = $("add-" + group);
    add.hidden = !supported || wiredGroup(group);
    add.disabled = !enabled;
    $(group + "-fields").hidden = !supported || !wiredGroup(group);
    $("remove-" + group).disabled = !enabled;
  }
  $("encoder-controls").hidden = !virtual() || !!shared;
  $("press-button").hidden = !virtual() || !!shared;
  if (wiring.button) renderButtonTarget($("button-target"), wiring.button, enabled);
  renderButtonTarget($("encoder-target"), wiring.encoder, enabled && assigned("sw") !== null, true);
  const pixels = Number.isFinite(wiring.strip.pixels) ? String(wiring.strip.pixels) : "";
  if ($("strip-pixels").value !== pixels) $("strip-pixels").value = pixels;
  $("strip-pixels").max = catalog.strip.maxPixels;
  $("strip-color").value = wiring.strip.color;
  $("strip-pixels").disabled = $("strip-color").disabled = !enabled;
  if (!virtual()) {
    const applied = savedWiring()?.strip;
    showStrip(applied?.enabled ? applied : null);
  }

  if (choice?.closest("[hidden]")) choice = null;
  $("sensor-settings").hidden = assigned("sda") === null || assigned("scl") === null;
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
  for (const button of terminals) {
    const id = button.dataset.signal;
    const gpio = assigned(id);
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
  updateReadings(parts, powerTarget, gpioFor, catalog.simulation.referenceVolts);
  showSupplyWarning();
  if (virtual()) queueSimulation();
  for (const part of parts) {
    if (!part.dataset.trunk) continue;
    const linked = assigned(part.dataset.trunk) !== null;
    for (const button of part.querySelectorAll("[data-through]")) {
      button.disabled = !enabled || !linked || Boolean(choice);
      button.dataset.wire = linked ? part.dataset.trunk : "";
      button.onclick = () => {
        if (linked) {
          clearSignal(part.dataset.trunk);
          render();
        }
      };
    }
  }
  const roles =
    selectedPin === undefined
      ? []
      : signals
          .filter((id) => compatible(id, Number(selectedPin)))
          .map((id) => {
            const group = signalGroup(id);
            if (group === "sensor") return `I²C${pinBus(Number(selectedPin))} ${id.toUpperCase()}`;
            if (group === "fan") return id === "pwm" ? "Fan PWM" : "Fan tach";
            return signalLabels[id];
          });

  $("cancel-wire").hidden = !choice;
  let hint = "Drag a part to move it · Drag the grid to pan · Click a part for settings";
  if (signal) hint = signalLabels[signal] + " → choose a highlighted GPIO.";
  else if (selectedPin !== undefined) hint = `GP${selectedPin} → ${roles.join(" · ")}`;
  else if (choice) {
    const type = choice.dataset.port ? powerType(choice) : sourceType(choice);
    const mate =
      type === ground
        ? "a GND pin"
        : type === sensorSupply
          ? "Pico 3V3"
          : type === "return"
            ? "fan return on the external supply"
            : "external supply +";
    hint =
      choice.getAttribute("aria-label") +
      " → " +
      (choice.dataset.port
        ? mate
        : type === ground
          ? "a ground terminal"
          : type === sensorSupply
            ? "sensor VDD"
            : type === "return"
              ? "fan GND pin 1"
              : "fan supply pin 2");
  }
  if (choice?.dataset.kind) hint = choice.getAttribute("aria-label") + " → choose a highlighted terminal.";
  if (selectedPin !== undefined) {
    const names = ports
      .filter((port) => !port.closest("[hidden]") && pair(port, choice))
      .map((port) => port.getAttribute("aria-label"));
    if (names.length) hint = "GP" + selectedPin + " → " + roles.concat(names).join(" · ");
  }
  if (choice?.dataset.port === vsys) hint = "VSYS → choose a regulated power output.";
  if (choice?.dataset.source && sourceType(choice) === "external") {
    const warning = voltageWarning(choice);
    if (warning) hint += " " + warning;
  }
  setText(
    "diagram-hint",
    shared ? "Shared copy · Flip switches and click components to adjust voltage. Changes reset on reload." : hint,
  );
  positionParts();
  drawWires();
}

const menu = $("wire-menu");
let menuAnchor;
function closeWireMenu() {
  if (menu.matches(":popover-open")) menu.hidePopover();
}
function openWireMenu(port, point) {
  if (!attached(port) || busy || choice || !configurable()) return;
  const signal = port.dataset.signal;
  const rail = signal ?? powerType(port);
  const owner = diagram;
  const source = signal ? assigned(signal) : powerTarget(port);
  setText("wire-name", port.getAttribute("aria-label"));
  for (const button of menu.querySelectorAll("button")) {
    const kind = button.dataset.mode;
    button.hidden =
      (!components[kind].inline && rail !== "external") || (kind === "parallel" && ["tach", "analog"].includes(rail));
    button.onclick = () => {
      closeWireMenu();
      if (
        busy ||
        diagram !== owner ||
        !configurable() ||
        !port.isConnected ||
        !attached(port) ||
        source !== (signal ? assigned(signal) : powerTarget(port))
      )
        return;
      const item = { kind, id: "part-" + crypto.randomUUID(), rail, signal };
      diagram.items.push(item);
      const part = insertPart(item);
      if (!signal) {
        const input = part.querySelector("[data-port]");
        const through = part.querySelector("[data-source]");
        diagram.power[input.dataset.port] = sourceKey(source);
        diagram.power[port.dataset.port] = sourceKey(through);
      }
      indexParts();
      positionParts();
      placeSplice(part, point);
      saveDiagram();
      cancelWire();
      part.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
  }
  menuAnchor = canvas.getBoundingClientRect();
  menu.showPopover();
  menu.style.left = Math.max(8, Math.min(point.x + 4, innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(point.y + 4, innerHeight - menu.offsetHeight - 8)) + "px";
  menu.querySelector("button:not([hidden])").focus({ preventScroll: true });
}
function placeSplice(part, point) {
  const board = canvas.getBoundingClientRect();
  const area = space(part);
  const scale = board.width / canvas.offsetWidth;
  const box = part.getBoundingClientRect();
  const obstacles = parts
    .filter((other) => other !== part && !other.hidden)
    .map((other) => other.getBoundingClientRect());
  const step = parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch")) * scale;
  let best = Infinity;
  const region = $("wire-traces").getBoundingClientRect();
  for (let y = region.top - board.top; y <= region.bottom - board.bottom + area.y * scale; y += step) {
    const top = board.top + area.top * scale + y;
    for (let x = region.left - board.left; x <= region.right - board.right + area.x * scale; x += step) {
      const left = board.left + 10 * scale + x;
      const score = (left + box.width / 2 - point.x) ** 2 + (top + box.height / 2 - point.y) ** 2;
      if (
        score >= best ||
        obstacles.some(
          (obstacle) =>
            left < obstacle.right + step &&
            left + box.width > obstacle.left - step &&
            top < obstacle.bottom + step &&
            top + box.height > obstacle.top - step,
        )
      )
        continue;
      best = score;
      diagram.positions[part.id] = { x: x / (area.x * scale || 1), y: y / (area.y * scale || 1) };
    }
  }
}
window.addEventListener("resize", closeWireMenu);
document.addEventListener(
  "scroll",
  (event) => {
    if (!menu.matches(":popover-open") || menu.contains(event.target)) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.x !== menuAnchor.x || rect.y !== menuAnchor.y) closeWireMenu();
  },
  true,
);

function faceConnections(links) {
  const center = (part) => {
    const box = part.getBoundingClientRect();
    return box.left + box.width / 2;
  };
  const pico = center($("pico-board"));
  const peers = new Map();
  for (const [a, b] of links) {
    peers.set(a, b);
    peers.set(b, a);
  }
  for (const part of parts) {
    if (part === $("pico-board") || part.hidden) continue;
    const x = center(part);
    const side = x < pico ? "right" : "left";
    if (part.dataset.side !== side) part.dataset.side = side;
    const banks = { left: [], right: [] };
    for (const terminal of part.querySelectorAll(".terminal")) {
      const peer = peers.get(terminal)?.closest(".part");
      const other = peer ? center(peer) : pico;
      let facing = Math.abs(other - x) < 1 ? side : x < other ? "right" : "left";
      if (
        !peer &&
        !peers.has(terminal) &&
        (part.dataset.rail || ["switch", "buck", "boost"].includes(part.dataset.kind))
      ) {
        facing =
          terminal.dataset.port ||
          (terminal.matches("[data-through]") && !terminal.previousElementSibling.matches("[data-through]"))
            ? "left"
            : "right";
      }
      banks[facing].push(terminal);
    }
    for (const [facing, bank] of Object.entries(banks)) {
      if (diagram.grid && part.dataset.kind === "fan") {
        const supply = bank.findIndex((terminal) => (terminal.dataset.kind ?? powerType(terminal)) === "external");
        const back = bank.findIndex((terminal) => (terminal.dataset.kind ?? powerType(terminal)) === "return");
        if (back >= 0 && supply > back) [bank[back], bank[supply]] = [bank[supply], bank[back]];
      }
      bank.forEach((terminal, i) => {
        if (terminal.dataset.side !== facing) terminal.dataset.side = facing;
        const row = String(i - (bank.length - 1) / 2);
        if (terminal.style.getPropertyValue("--row") !== row) terminal.style.setProperty("--row", row);
      });
    }
  }
}

function endpoint(button, origin) {
  const box = button.getBoundingClientRect();
  const left = Boolean(button.closest('#left-pins, .terminal[data-side="left"]'));
  return {
    x: (left ? box.left : box.right) - origin.left,
    y: box.top + box.height / 2 - origin.top,
    left,
  };
}

// Each cell is a background dot. Wires share the grid and prefer unused tracks.
function wireGrid(origin) {
  const scale = origin.width / parseFloat(getComputedStyle($("wire-traces")).width);
  const pitch = parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch")) * scale;
  const columns = Math.max(1, Math.round(origin.width / pitch));
  const rows = Math.max(1, Math.round(origin.height / pitch));
  const cells = columns * rows;
  const clearance = pitch * 0.8;
  const occupied = new Uint8Array(cells);
  const used = new Uint8Array(cells);
  const dot = (index) => (index + 0.5) * pitch;
  const column = (cell) => cell % columns;
  const row = (cell) => Math.floor(cell / columns);
  const clamp = (n, count) => Math.max(0, Math.min(count - 1, n));
  for (const part of [...parts, canvas.querySelector(".usb-port")]) {
    if (!part.offsetWidth) continue;
    const box = part.getBoundingClientRect();
    const first = Math.ceil((box.left - origin.left - clearance) / pitch - 0.5);
    const last = Math.floor((box.right - origin.left + clearance) / pitch - 0.5);
    for (let y = 0; y < rows; y++) {
      if (dot(y) < box.top - origin.top - clearance || dot(y) > box.bottom - origin.top + clearance) continue;
      occupied.fill(1, y * columns + Math.max(0, first), y * columns + Math.min(columns, last + 1));
    }
  }
  function anchor(point) {
    const x = point.x / pitch - 0.5;
    const start = point.left === undefined ? Math.round(x) : point.left ? Math.floor(x - 1) : Math.ceil(x + 1);
    return clamp(Math.floor(point.y / pitch), rows) * columns + clamp(start, columns);
  }
  // A* on four neighbours. Crossing a wire costs more than bending around it.
  function route(start, end) {
    const distance = (cell) => Math.abs(column(cell) - column(end)) + Math.abs(row(cell) - row(end));
    const cost = new Float64Array(cells).fill(Infinity);
    const parent = new Int32Array(cells).fill(-1);
    const buckets = [];
    let priority = distance(start);
    cost[start] = 0;
    buckets[priority] = [start];
    while (priority < buckets.length) {
      const current = buckets[priority]?.pop();
      if (current === undefined) {
        priority++;
        continue;
      }
      if (cost[current] + distance(current) !== priority) continue;
      if (current === end) break;
      for (const next of [current - 1, current + 1, current - columns, current + columns]) {
        if (next < 0 || next >= cells || Math.abs(column(next) - column(current)) > 1) continue;
        const bend = parent[current] !== -1 && next - current !== current - parent[current];
        const score = cost[current] + 1 + (bend ? 3 : 0) + (used[next] ? 6 : 0) + (occupied[next] ? columns + rows : 0);
        if (score >= cost[next]) continue;
        cost[next] = score;
        parent[next] = current;
        (buckets[score + distance(next)] ??= []).push(next);
      }
    }
    const track = [];
    for (let cell = end; cell !== -1; cell = parent[cell]) {
      used[cell] = 1;
      track.push(cell);
    }
    return track.reverse();
  }
  return (from, to) => {
    const start = anchor(from);
    const end = anchor(to);
    const track = route(start, end);
    if (canvas.classList.contains("formatted") && from.left !== to.left && to.left !== undefined) {
      const turns = track.filter((cell, i) => i && i < track.length - 1 && cell - track[i - 1] !== track[i + 1] - cell);
      const bend = turns.find((cell) => row(cell) !== row(start)) ?? turns[0] ?? track[Math.floor(track.length / 2)];
      if (turns.every((cell) => column(cell) === column(bend))) {
        return `M${from.x} ${from.y} H${dot(column(bend))} V${to.y} H${to.x}`;
      }
    }
    let d = `M${from.x} ${from.y} H${dot(column(track[0]))} V${dot(row(track[0]))}`;
    for (let i = 1; i < track.length; i++) {
      const step = track[i] - track[i - 1];
      if (track[i + 1] - track[i] === step) continue;
      d += Math.abs(step) === 1 ? ` H${dot(column(track[i]))}` : ` V${dot(row(track[i]))}`;
    }
    return d + ` V${to.y} H${to.x}`;
  };
}

function connections() {
  const links = [];
  for (const terminal of terminals) {
    const id = terminal.dataset.signal;
    const pin = pins.get(assigned(id));
    if (pin && terminal.offsetWidth) {
      const junction = parts.find((part) => part.dataset.trunk === id);
      if (junction) {
        const [input, output] = junction.querySelectorAll("[data-through]");
        links.push([terminal, output, id, false]);
        links.push([input, pin, id, false]);
      } else links.push([terminal, pin, id]);
    }
  }
  for (const port of ports) {
    const source = powerTarget(port);
    if (source && source.offsetWidth) links.push([port, source, port.dataset.port]);
  }
  return links;
}

function boardPower() {
  const input = canvas.querySelector('[data-port="vsys"]');
  const source = powerTarget(input);
  if (!source || voltageWarning(source)) return null;
  return powerPath(
    input,
    ports.filter((port) => port.dataset.source),
    powerTarget,
  );
}

const motorSpeeds = new WeakMap();
let fanObservation = null;
let captureObservation = null;

function resetActivity() {
  fanObservation = captureObservation = null;
  activity.clear();
}

function confirmActivity(observations, age = 0) {
  activity.confirm(observations, catalog.signalActivityMilliseconds - age);
}

function observeFan(fan) {
  if (virtual() || !fan.available) return;
  const report = fan.report;
  const previous = fanObservation;
  const sameBoot = previous?.bootId === report.bootId;
  if (sameBoot && previous.sequence >= report.sequence) return;
  fanObservation = report;
  const observed = [];
  const applied = report.appliedRevision;
  const button = savedWiring()?.button;
  const toggled = sameBoot && report.pausedByButton !== previous.pausedByButton;
  if (button?.target === "fan" && toggled) observed.push(["gpio", button.gpio, "in"]);
  if (
    toggled ||
    (applied !== null &&
      ((report.percentCurrent > 0 && report.percentCurrent < 100) ||
        (sameBoot && applied !== previous.appliedRevision)))
  )
    observed.push(["pwm", report.gpio, "out"]);
  if (report.tach?.pulses > 0) observed.push(["tach", report.tach.gpio, "in"]);
  confirmActivity(observed, fan.ageMilliseconds);
}

function observeCapture(data, wiring) {
  const rows = data.samples;
  const last = rows.at(-1);
  if (!last || data.ageMilliseconds >= data.leaseMilliseconds) return;
  const previous = captureObservation?.bootId === data.bootId ? captureObservation.last : null;
  if (previous?.sequence >= last.sequence) return;
  captureObservation = { bootId: data.bootId, last };
  const fresh = rows.filter((row) => !previous || row.sequence > previous.sequence);
  const observedRows = previous ? [previous, ...fresh] : fresh;
  const observed = [];
  const { sensor, fan, encoder } = wiring;
  if (sensor.enabled && fresh.some((row) => row.raw != null && row.error == null))
    observed.push(["sda", sensor.sda, "in"], ["sda", sensor.sda, "out"], ["scl", sensor.scl, "out"]);
  if (fan.enabled && last.hz > 0 && last.percent > 0 && last.percent < 100) observed.push(["pwm", fan.pwm, "out"]);
  if (fan.enabled && last.edges != null && observedRows.some((row) => row.edges != null && row.edges < last.edges))
    observed.push(["tach", fan.tach, "in"]);
  if (encoder.enabled && last.encoder) {
    const levels = observedRows.flatMap(({ encoder }) => (encoder ? [encoder] : []));
    for (const signal of ["clk", "dt"])
      if (levels.some((level) => level[signal] !== last.encoder[signal]))
        observed.push([signal, encoder[signal], "in"]);
    if (
      encoder.sw !== undefined &&
      levels.some((level) => level.sw !== last.encoder.sw || level.clicks !== last.encoder.clicks)
    )
      observed.push(["sw", encoder.sw, "in"]);
  }
  confirmActivity(observed, data.ageMilliseconds);
}

function powerFlow() {
  const board = boardPower();
  const flowing = new Set(board?.ports);
  for (const part of parts) {
    if (part.hidden || part.dataset.rail || part === $("pico-board")) continue;
    const input = part.querySelector('[data-port="vdd"],[data-port][data-kind="3V3"]');
    if (input) {
      const back = part.querySelector('[data-port="sensor-ground"],[data-port][data-kind="GND"]');
      const branch = new Set();
      const read = (port) => {
        branch.add(port);
        return powerTarget(port);
      };
      if (reachesHeader(input, read) && reachesHeader(back, read)) for (const port of branch) flowing.add(port);
      continue;
    }
    const path = loadPath(part, powerTarget);
    if (part.dataset.kind === "fan") {
      const rotor = part.querySelector(".rotor");
      const running = path && (!virtual() || motorSpeeds.get(part) > 0);
      rotor.classList.toggle("spinning", Boolean(running));
      if (!running) continue;
    }
    if (part.dataset.kind === "strip" && stripPower(board, path)) continue;
    if (path) for (const port of path.ports) flowing.add(port);
  }
  return flowing;
}

// The CSS grid supplies default positions. Routing covers the actual drawing.
function sizeDrawing(svg) {
  const box = canvas.getBoundingClientRect();
  const scale = box.width / canvas.offsetWidth;
  const pitch = parseFloat(getComputedStyle(canvas).getPropertyValue("--pitch"));
  viewport.style.setProperty("--dot-gap", pitch * diagram.zoom + "px");
  const step = pitch * scale;
  const extra = (distance) => (distance > 0 ? (Math.ceil(distance / step) + 2) * pitch : 0);
  let left = 0,
    top = 0,
    right = 0,
    bottom = 0;
  for (const part of [...parts, canvas.querySelector(".usb-port")]) {
    if (!part.offsetWidth) continue;
    const rect = part.getBoundingClientRect();
    left = Math.max(left, extra(box.left - rect.left));
    top = Math.max(top, extra(box.top - rect.top));
    right = Math.max(right, extra(rect.right - box.right));
    bottom = Math.max(bottom, extra(rect.bottom - box.bottom));
  }
  svg.style.left = -left + "px";
  svg.style.top = -top + "px";
  svg.style.width = `calc(100% + ${left + right}px)`;
  svg.style.height = `calc(100% + ${top + bottom}px)`;
  extendPlane(
    left * diagram.zoom,
    top * diagram.zoom,
    (canvas.offsetWidth + right) * diagram.zoom - viewport.clientWidth,
    bottom * diagram.zoom,
  );
}

let drag = null;
function drawWires() {
  const svg = $("wire-traces");
  svg.replaceChildren();
  if (!selected || !wiring || !diagram || !canvas.offsetWidth) return;
  const links = connections();
  faceConnections(links);
  sizeDrawing(svg);
  const origin = svg.getBoundingClientRect();
  svg.setAttribute("viewBox", `0 0 ${origin.width} ${origin.height}`);
  const route = wireGrid(origin);
  const flowing = powerFlow();
  function wire(start, end, signal, spliceable = true) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", route(endpoint(start, origin), end));
    path.dataset.wire = signal ?? "";
    const known = signals.includes(signal);
    const kind = known ? signal : start.dataset.kind;
    if (signal && kind && signals.includes(kind)) {
      const key = activityKey(kind, known ? assigned(signal) : gpioFor(start));
      if (key) path.dataset.activity = key;
    }
    if (start.dataset.port && powerType(start) === "return") path.dataset.return = "";
    path.setAttribute(
      "class",
      signal ? (signals.includes(signal) ? signalGroup(signal) : "power") + "-wire" : "preview",
    );
    if (spliceable && signal && !choice && !busy && configurable()) {
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.setAttribute("d", path.getAttribute("d"));
      hit.setAttribute("class", "hit");
      hit.setAttribute("tabindex", "0");
      hit.setAttribute("role", "button");
      hit.setAttribute("aria-label", "Splice " + start.getAttribute("aria-label"));
      hit.dataset.splice = signal;
      hit.onclick = (event) => openWireMenu(start, { x: event.clientX, y: event.clientY });
      hit.onkeydown = (event) => {
        if (!["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
        openWireMenu(start, point);
      };
      svg.append(hit);
    }
    svg.append(path);
    if (signal && flowing.has(start)) {
      const pulse = document.createElementNS(svg.namespaceURI, "path");
      pulse.setAttribute("d", path.getAttribute("d"));
      pulse.setAttribute("class", "flow");
      pulse.setAttribute("aria-hidden", "true");
      pulse.dataset.direction = [ground, "return"].includes(powerType(start)) ? "return" : "supply";
      svg.append(pulse);
    }
  }
  for (const [start, end, signal, spliceable] of links) wire(start, endpoint(end, origin), signal, spliceable);
  if (drag?.point) wire(drag.start, drag.point);
  activity.paint();
  // Redrawn paths share the document timeline across polling, zoom and drag.
  for (const animation of svg.getAnimations({ subtree: true })) animation.startTime = 0;
}
function space(part) {
  const grip = part.querySelector(".grip");
  const top = Math.max(0, -grip.offsetTop) + 10;
  return {
    top,
    x: Math.max(1, canvas.clientWidth - part.offsetWidth - 20),
    y: Math.max(1, canvas.clientHeight - part.offsetHeight - top - 10),
  };
}
function positionParts() {
  canvas.classList.toggle("formatted", Boolean(diagram?.grid));
  for (const part of parts) {
    const cell = diagram?.grid?.[part.id];
    part.style.gridArea = cell ?? (diagram?.grid ? "auto" : "");
  }
  for (const part of parts) {
    const point = diagram?.positions[part.id];
    if (!point || !part.offsetWidth) {
      part.style.translate = "";
      continue;
    }
    const area = space(part);
    const dx = 10 + area.x * point.x - part.offsetLeft;
    const dy = area.top + area.y * point.y - part.offsetTop;
    part.style.translate = `${dx}px ${dy}px`;
  }
}
function positionOf(part) {
  const area = space(part);
  return (
    diagram.positions[part.id] ?? {
      x: (part.offsetLeft - 10) / (area.x || 1),
      y: (part.offsetTop - area.top) / (area.y || 1),
    }
  );
}
function movePart(part, origin, dx, dy) {
  const area = space(part);
  diagram.positions[part.id] = { x: origin.x + dx / area.x, y: origin.y + dy / area.y };
  positionParts();
  drawWires();
}
function finishMove(event) {
  if (moving?.id !== event.pointerId || moving.handle !== event.target) return;
  moving.part.classList.remove("moving");
  moving = null;
  saveDiagram();
}
function bindMovement(part) {
  const grip = part.querySelector(".grip");
  grip.title = (grip.popoverTargetElement ? "Click to edit · " : "") + "Drag to move or focus and use the arrow keys";
  grip.addEventListener("keydown", (event) => {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (shared || !delta || busy) return;
    event.preventDefault();
    const step = event.shiftKey ? 1 : 10;
    movePart(part, positionOf(part), delta[0] * step, delta[1] * step);
    saveDiagram();
  });
  let dragged = false;
  grip.addEventListener(
    "click",
    (event) => {
      if (dragged && event.detail) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      dragged = false;
    },
    true,
  );
  part.addEventListener("pointerdown", (event) => {
    dragged = false;
    if (shared) return;
    if (busy || !event.isPrimary || event.button !== 0 || event.target.closest("button:not(.grip),label,select,input"))
      return;
    const box = canvas.getBoundingClientRect();
    moving = {
      part,
      handle: event.target.closest(".grip") ?? part,
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      origin: positionOf(part),
      scale: canvas.offsetWidth / box.width,
    };
    moving.handle.setPointerCapture(event.pointerId);
  });
  part.addEventListener("pointermove", (event) => {
    if (moving?.id !== event.pointerId || moving.part !== part) return;
    if (!dragged) {
      if (event.clientX === moving.x && event.clientY === moving.y) return;
      dragged = true;
      part.classList.add("moving");
      if (grip.popoverTargetElement?.matches(":popover-open")) grip.popoverTargetElement.hidePopover();
    }
    movePart(part, moving.origin, (event.clientX - moving.x) * moving.scale, (event.clientY - moving.y) * moving.scale);
  });
  part.addEventListener("lostpointercapture", finishMove);
}
$("format-layout").onclick = () => {
  if (shared) return;
  closeWireMenu();
  const pico = $("pico-board");
  const visible = parts.filter((part) => part !== pico && part.offsetWidth);
  const inputs = new Map(visible.map((part) => [part, []]));
  for (const [port, source] of connections()) {
    const load = port.closest(".part");
    const supply = source.closest(".part");
    if (load && supply) inputs.get(load).push(source);
  }
  // Each downstream part occupies a column beyond its deepest input.
  const depths = new Map();
  function depth(part) {
    if (depths.has(part)) return depths.get(part);
    depths.set(part, 0);
    const level = Math.max(0, ...inputs.get(part).map((pin) => 1 + depth(pin.closest(".part"))));
    depths.set(part, level);
    return level;
  }
  const right = new Set();
  function collectPowerInputs(part) {
    if (!inputs.has(part) || right.has(part)) return;
    right.add(part);
    for (const pin of inputs.get(part)) collectPowerInputs(pin.closest(".part"));
  }
  const powerInput = pico.querySelector('[data-port="vsys"]');
  collectPowerInputs(powerTarget(powerInput)?.closest(".part"));
  const leftColumns = new Map();
  const rightColumns = new Map();
  for (const part of visible) {
    const columns = right.has(part) ? rightColumns : leftColumns;
    const level = depth(part);
    if (!columns.has(level)) columns.set(level, []);
    columns.get(level).push(part);
  }
  const left = [...leftColumns.keys()].sort((a, b) => a - b).map((level) => leftColumns.get(level));
  const supply = [...rightColumns.keys()].sort((a, b) => b - a).map((level) => rightColumns.get(level));
  const grid = {};
  const order = (part) => {
    const source = inputs.get(part)[0];
    return source ? [...source.parentElement.children].indexOf(source) : 0;
  };
  const columns = [...left, [pico], ...supply];
  const rows = Math.max(...columns.map((column) => column.length));
  columns.forEach((column, index) => {
    if (column[0] === pico) grid[pico.id] = "1 / " + (index + 1) + " / span " + rows;
    else {
      column.sort((a, b) => order(a) - order(b));
      column.forEach((part, i) => (grid[part.id] = i + 1 + " / " + (index + 1)));
    }
  });
  resetPlane();
  diagram.grid = grid;
  diagram.positions = {};
  setZoom(1);
  positionParts();
  const fit = $("board-scroll").clientWidth / canvas.offsetWidth;
  setZoom(zooms.findLast((value) => value <= Math.min(1, fit)) ?? zooms[0]);
  drawWires();
  saveDiagram();
};
$("reset-layout").onclick = () => {
  if (shared) return;
  resetPlane();
  delete diagram.grid;
  diagram.positions = {};
  saveDiagram();
  positionParts();
  drawWires();
};

for (const part of parts) bindMovement(part);
const layout = new ResizeObserver(() => {
  positionParts();
  drawWires();
});
for (const part of [canvas, ...parts]) layout.observe(part);
const connector = (node) =>
  node?.closest("button[data-signal],button[data-gpio],button[data-source],button[data-port]");
canvas.addEventListener("click", (event) => activate(connector(event.target)));
bindPointerDrag(canvas, {
  connector,
  canStart: (start) => !start.disabled && !attached(start) && !choice,
  begin(start) {
    drag = { start };
    choice = start;
    renderDiagram();
  },
  move(event) {
    const box = $("wire-traces").getBoundingClientRect();
    drag.point = { x: event.clientX - box.left, y: event.clientY - box.top };
    drawWires();
  },
  finish(target) {
    drag = null;
    if (pair(choice, target)) activate(target);
    else cancelWire();
    drawWires();
  },
  cancel() {
    drag = null;
    cancelWire();
  },
});

function showConnectionStatus() {
  const board = simulating ? targets.find((item) => item.key === selected.key) : selected;
  if (simulating) {
    setText("selection-status", reachable(board) ? "" : "Disconnected");
    $("selection-status").classList.remove("error", "warning");
    $("retry-inspection").hidden = true;
    return;
  }
  const usbImaging = !wifiReady() && selected.usb?.available && activeRunId;
  setText(
    "selection-status",
    standalone()
      ? ""
      : !reachable(board)
        ? offlineDraft && !unsavedChanges()
          ? "Disconnected · Draft saved in this browser. Reconnect to apply."
          : "Disconnected"
        : inspecting
          ? "Reading installed image and wiring…"
          : usbImaging
            ? "A USB imaging operation is active."
            : inspectionError
              ? `Could not read this Pico: ${inspectionError}`
              : imageChanged
                ? "The Pico image changed while you were editing. Your draft is kept; review its saved connections or discard the draft."
                : !savedWiring()
                  ? "Image this Pico with the current firmware over USB to read and configure its connections."
                  : "",
  );
  $("retry-inspection").hidden = !reachable(board) || !inspectionError;
  $("selection-status").classList.toggle("error", Boolean(reachable(board) && inspectionError));
  $("selection-status").classList.toggle("warning", Boolean(reachable(board) && imageChanged));
}

function render() {
  if (!selected || !wiring) return;
  syncDraft();
  const fan =
    !virtual() && (hasFeature("fan") || typeof selected.wifi?.fanInverted === "boolean") ? selected.wifi : null;
  selectFanControl(fan?.id ?? null, catalog.pollMilliseconds);
  if (!dirty()) imageChanged = false;
  $("configuration").hidden = false;
  showConnectionStatus();
  const liveDebug = !simulating && wifiReady() && savedWiring() && hasWiringFeature();
  $("debug-panel").hidden = $("debug-toggle").hidden = !liveDebug;
  $("debug-toggle").disabled = !liveDebug || !configurable() || pending(wifiConfiguration()) || busy;
  if ($("debug-toggle").disabled) stopDebug();
  $("features-empty").hidden =
    virtual() || !reachable(selected) || features() === null || !savedWiring() || hasWiringFeature();
  $("open-imaging").hidden =
    virtual() ||
    inspecting ||
    Boolean(inspectionError) ||
    Boolean(!wifiReady() && selected.usb?.available && activeRunId) ||
    !selected.usb?.available;
  $("parts-drawer").hidden = !configurable();
  $("wiring-fields").disabled = busy;
  $("share-board").hidden = !owner || !!shared || (!hasBoardWiring() && !virtual());
  $("share-board").disabled = busy || inspecting;
  updateSimulationAction();
  $("save").hidden = simulating || (!dirty() && !busy);
  $("save").title = disconnected()
    ? "Reconnect this Pico to apply the draft"
    : validation() || "Apply settings to this Pico";
  if (dirty() && $("apply-status").textContent === "Saved") setText("apply-status", "");
  $("discard").hidden = simulating || !dirty();
  $("discard").disabled = busy;
  $("save").disabled = !canApply() || busy || !dirty() || Boolean(validation());
  $("save").textContent = busy ? "Saving…" : "Save connections";
  const configuration = !simulating && wifiReady() ? wifiConfiguration() : null;
  setText(
    "temperature-reading",
    configuration?.sensorError ||
      (configuration?.celsius != null ? `${configuration.celsius.toFixed(2)} °C / reported by MCP9808` : ""),
  );
  renderDiagram();
}
$("wiring-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canApply() || busy || !dirty() || validation()) return;
  const useWifi = wifiReady();
  const path = useWifi ? configurationPath(selected.wifi.id) : usbConfigurationPath(selected.usb.id);
  const request = requests.begin("save"),
    targetKey = selected.key;
  requests.cancel("inventory");
  clearTimeout(timer);
  stopDebug();
  choice = null;
  busy = true;
  setText("apply-error", "");
  renderTargets();
  render();
  try {
    const result = await client.request(path, { method: "PUT", body: wiring, signal: request.signal });
    if (!request.isCurrent() || selected?.key !== targetKey) return;
    if (useWifi) {
      selected.wifi = { ...selected.wifi, configuration: result.configuration };
      imageChanged = false;
      updateApplyStatus();
    } else {
      installed = result;
      wiring = structuredClone(result.wiring);
      imageChanged = false;
      setText("apply-status", "Saved");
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
      scheduleRefresh();
    }
    request.finish();
  }
});
$("refresh").addEventListener("click", () => void refresh());
$("logout").addEventListener("click", async () => {
  if (unsavedChanges() && !confirm("Discard unsaved connection changes and sign out?")) return;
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
    owner = session.owner;
    const canEdit = owner || session.scopes.includes("devices");
    const canView = session.scopes.includes("pico");
    const requested = locationUrl.searchParams.get("board");
    if (isPrototype && !canEdit) throw new Error("Ask the owner for Device health access.");
    if (!canEdit && !canView) throw new Error("Ask the owner for Device health or Shared Pico boards access.");
    storageKey = JSON.stringify(["pico", session.username, new URL(location.href).searchParams.get("node")]);
    signedIn = true;
    $("login-section").hidden = true;
    $("workspace").hidden = isPrototype;
    $("logout").hidden = false;
    if (isPrototype) {
      closePrototype?.();
      closePrototype = openPrototype(JSON.stringify(["prototypeBoard", session.username, node]));
      $("prototype").hidden = false;
      notice("");
      return;
    }
    $("prototype-link").hidden = !canEdit || requested !== null;
    shared = null;
    $("workspace").removeAttribute("data-shared");
    if (requested !== null || (!canEdit && canView)) {
      if (!owner && !canView) throw new Error("You do not have access to this shared board.");
      const first = owner ? null : await sharedLinks(client, requested);
      const id = requested ?? first;
      if (!id) {
        notice("No boards have been shared with this account.");
        return;
      }
      const data = await sharedDrawing(client, id);
      if (!data.snapshot.drawing?.wiring) throw new Error("Ask the owner to share a new copy of this board.");
      shared = { id, ...data.snapshot };
      catalog = data.catalog;
      $("workspace").setAttribute("data-shared", "");
      $("refresh").hidden = true;
      openExample();
      return;
    }
    if (!owner && canView) await sharedLinks(client, null);
    showMode();
    $("refresh").hidden = false;
    await refresh();
  } catch (error) {
    endSession();
    fail(error);
  }
}
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    diagramKey = null;
    leaving = simulating = false;
    selected = wiring = installed = null;
    busy = inspecting = false;
    $("configuration").hidden = true;
    void start();
  }
});
window.addEventListener("pagehide", () => {
  stopSimulation();
  stopDebug();
  resetActivity();
  requests.reset();
  clearTimeout(timer);
});
void start();

$("discard").addEventListener("click", () => {
  choice = null;
  wiring = structuredClone(desiredWiring() ?? catalog.defaults);
  imageChanged = false;
  setText("apply-error", "");
  render();
});
$("retry-inspection").addEventListener("click", () => void readBoard({ preserveDraft: dirty() }));
document.addEventListener("click", (event) => {
  const anchor = event.target.closest("a[href]");
  if (!anchor || anchor.target === "_blank" || event.ctrlKey || event.metaKey || event.shiftKey || !unsavedChanges())
    return;
  const destination = new URL(anchor.href, location.href);
  if (destination.pathname === location.pathname && destination.search === location.search) return;
  if (!confirm("Discard unsaved connection changes?")) event.preventDefault();
  else leaving = true;
});
window.addEventListener("beforeunload", (event) => {
  if (unsavedChanges() && !leaving) {
    event.preventDefault();
    event.returnValue = "";
  }
});

let debugging = false;
let debugTimer;
function stopDebug() {
  captureObservation = null;
  debugging = false;
  clearTimeout(debugTimer);
  requests.cancel("debug");
  $("debug-toggle").setAttribute("aria-pressed", "false");
  setText("debug-toggle", "Start debug");
  $("debug-view").hidden = true;
  $("debug-details").open = false;
  for (const id of ["debug-rows", "fan-plot", "sensor-plot"]) $(id).replaceChildren();
  $("sensor-stream").hidden = $("fan-stream").hidden = $("encoder-stream").hidden = $("fan-key").hidden = true;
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
  const confirmedWiring = savedWiring();
  const { sensor, fan, encoder } = confirmedWiring;
  observeCapture(data, confirmedWiring);
  $("sensor-stream").hidden = !hasFeature("mcp9808");
  $("fan-stream").hidden = !hasFeature("fan");
  $("encoder-stream").hidden = !hasFeature("encoder");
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
  setText("debug-sensor-pins", connectionSummary("sensor", savedWiring()));
  setText("debug-fan-pins", connectionSummary("fan", savedWiring()));
  setText("debug-encoder-pins", connectionSummary("encoder", savedWiring()));
  setText("debug-encoder-position", encoder.enabled ? `Position ${last?.encoder?.position ?? "—"}` : "");
  const reading = last?.encoder;
  const sw = reading?.sw === undefined ? "" : ` / SW ${reading.sw} · ${clickCount(reading.clicks)}`;
  setText("debug-encoder-levels", reading ? `CLK ${reading.clk} / DT ${reading.dt}${sw}` : "");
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
          row.encoder?.position,
          row.encoder ? `${row.encoder.clk} / ${row.encoder.dt}` : null,
          row.encoder?.sw,
          row.encoder?.clicks,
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
    const data = await client.request(`${devicesPath}/${encodeURIComponent(selected.wifi.id)}/debug`, {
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
  if (document.hidden) {
    stopDebug();
    resetActivity();
    clearTimeout(timer);
  } else if (signedIn && catalog && !shared) {
    void refresh({ automatic: true });
  }
});

let simulationDrawing;
let simulationTimer;
function updateSimulationAction() {
  $("open-simulator").disabled = !catalog || busy || inspecting;
  setText("open-simulator", simulating ? "Stop simulation" : selected ? "Simulate board" : "Open simulator");
}

function showMode() {
  const sim = virtual();
  $("simulator").hidden = !sim;
  $("simulator").toggleAttribute("data-read-only", !!shared);
  for (const input of $("simulator").querySelectorAll(".sim-actions button,.sim-controls input,.sim-controls select"))
    input.disabled = !!shared;
  $("sim-example").hidden = $("sim-oled-example").hidden = !!shared || !standalone();
  $("apply-status").hidden = $("apply-error").hidden = simulating;
  $("open-simulator").hidden = standalone();
  $("open-simulator").setAttribute("aria-pressed", String(simulating));
  updateSimulationAction();
  setText("configuration-title", shared ? "Shared board" : standalone() ? "Simulator" : "Wiring board");
  setText("simulation-title", simulating ? "Simulating this board" : "Virtual Pico");
}
function stopSimulation() {
  clearMonitor(pins);
  for (const id of ["sim-command", "sim-reading", "sim-fans"]) setText(id, "—");
  clearTimeout(simulationTimer);
  requests.cancel("simulate");
  if (virtual()) resetActivity();
  for (const node of canvas.querySelectorAll(".sim-output")) node.remove();
  showStrip(null);
  for (const part of parts) {
    motorSpeeds.delete(part);
    part.querySelector(".rotor")?.style.removeProperty("--speed");
  }
}
function example(display) {
  const initial = structuredClone(catalog.defaults);
  initial.sensor.enabled = initial.fan.enabled = true;
  const headers = (label) => catalog.header.flatMap((name, i) => (name === label ? [String(i + 1)] : []));
  const [sensorGround, common, oledGround] = headers(ground);
  const id = "part-" + crypto.randomUUID();
  const volts = String(catalog.simulation.exampleFanVolts);
  const drawing = {
    wiring: initial,
    items: [{ kind: "supply", id }],
    settings: { [id]: { volts }, "fan-fields": { volts } },
    power: {
      vdd: headers(sensorSupply)[0],
      "sensor-ground": sensorGround,
      [id + "-common-ground"]: common,
      "fan-power": id + "-out",
      "fan-ground": id + "-return",
    },
  };
  if (display) {
    const add = (kind, settings = {}) => {
      const id = "part-" + crypto.randomUUID();
      drawing.items.push({ kind, id, ...settings });
      return id;
    };
    const oled = add("oled");
    const rail = add("parallel", { rail: sensorSupply });
    drawing.power[rail + "-input"] = drawing.power.vdd;
    drawing.power.vdd = rail + "-out";
    drawing.power[oled + "-vcc"] = rail + "-branch";
    drawing.power[oled + "-ground"] = oledGround;
    for (const signal of ["sda", "scl"]) {
      const junction = add("parallel", { rail: signal, signal });
      drawing.power[oled + "-" + signal] = junction + "-branch";
    }
  }
  return drawing;
}
function simulationControls(controls) {
  const profile = catalog.simulation;
  $("sim-temp").min = profile.minCelsius;
  $("sim-temp").max = profile.maxCelsius;
  $("sim-temp").value = controls?.temperature ?? (profile.idleCelsius + profile.fullCelsius) / 2;
  $("sim-mode").value = controls?.mode === "manual" ? "manual" : "auto";
  $("sim-duty").value = controls?.duty ?? $("sim-duty").defaultValue;
  const inverted = standalone() ? controls?.pwmInverted : (selected?.wifi?.fanInverted ?? profile.pwmInverted);
  $("sim-polarity").value = inverted ? "inverted" : "normal";
}

function physicalConnections(power) {
  const connections = { ...power };
  for (const group of ["strip", "button"]) {
    if (!virtualPart(group)) continue;
    for (const terminal of $(group + "-fields").querySelectorAll("[data-port]"))
      delete connections[terminal.dataset.port];
  }
  return connections;
}

function toggleSimulation() {
  if (busy || inspecting || standalone()) return;
  if (!selected) return openExample();
  if (!diagram) return;
  closeWireMenu();
  choice = drag = null;
  if (simulating) {
    stopSimulation();
    if (virtualDrawing()) {
      wiring = structuredClone(desiredWiring() ?? catalog.defaults);
    } else if (hasBoardWiring()) {
      if (virtualPart("strip")) wiring.strip = structuredClone(desiredWiring().strip);
      if (virtualPart("button")) delete wiring.button;
      if (wiring.encoder.target && !buttonTargets(wiring).includes(wiring.encoder.target)) delete wiring.encoder.target;
      diagram.power = physicalConnections(diagram.power);
    }
    delete diagram.controls?.buttonClicks;
    delete diagram.controls?.encoderClicks;
    simulating = false;
    void refresh({ automatic: true });
  } else {
    stopDebug();
    simulating = true;
    loadDiagram();
    simulationControls(diagram.controls);
  }
  showMode();
  render();
}

function openExample(reset = false, display = false) {
  if (busy || !catalog) return;
  if (reset && !confirm("Replace the saved simulator drawing? Physical wiring stays unchanged.")) return;
  simulationDrawing = shared?.drawing ?? null;
  if (!shared && !reset)
    try {
      simulationDrawing = JSON.parse(localStorage.getItem(JSON.stringify([storageKey, "diagram", "simulator"])));
    } catch {
      simulationDrawing = null;
    }
  if (!simulationDrawing?.wiring) simulationDrawing = example(display);
  closeWireMenu();
  stopDebug();
  stopSimulation();
  requests.reset();
  clearTimeout(timer);
  $("refresh").disabled = false;
  diagramKey = null;
  selected = { key: simulatorKey };
  offlineDraft = null;
  if (!shared) remember(selected.key);
  notice("");
  wiring = structuredClone({ ...catalog.defaults, ...simulationDrawing.wiring });
  installed = {
    features: Object.values(wiringFeatures),
    wiring,
    wifi: { transport: shared?.transport ?? catalog.defaultWifiTransport },
  };
  choice = drag = null;
  inspecting = imageChanged = false;
  inspectionError = "";
  setText("apply-status", "");
  setText("apply-error", "");
  showMode();
  renderTargets();
  simulationControls(simulationDrawing.controls);
  render();
  scheduleRefresh();
  if (display) $("format-layout").click();
  $("simulator").scrollIntoView({ block: "nearest" });
}
function queueSimulation() {
  if (!virtual()) return;
  diagram.controls = {
    ...diagram.controls,
    temperature: $("sim-temp").value,
    mode: $("sim-mode").value,
    duty: $("sim-duty").value,
    pwmInverted: $("sim-polarity").value === "inverted",
  };
  saveDiagram();
  clearTimeout(simulationTimer);
  requests.cancel("simulate");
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
  simulationTimer = setTimeout(runSimulation, profile.inputDelayMilliseconds);
}
function simOutput(part, text) {
  const output = part.querySelector(".sim-output") ?? element("p", "");
  output.className = "sim-output";
  output.textContent = text;
  if (!output.isConnected) part.append(output);
}
function showStrip(state, fault = "") {
  const color = !fault && state?.color;
  if (color) $("strip-fields").style.setProperty("--strip-color", color);
  else $("strip-fields").style.removeProperty("--strip-color");
  setText("strip-reading", fault || (state ? `${state.pixels} pixels · ${state.color}` : ""));
}
function stripPower(board, path = loadPath($("strip-fields"), powerTarget)) {
  if (!path || !hasCommonGround(path, board, powerTarget)) return "Connect strip power and common ground";
  const volts = supplyVoltage(powerTarget($("strip-power")), powerTarget);
  return volts === catalog.strip.supplyVolts ? "" : `Set the strip supply to ${catalog.strip.supplyVolts} V`;
}
function simulationInputs(snapshot = false) {
  const board = boardPower();
  const ready = structuredClone(wiring);
  if (!ready.sensor.enabled || ready.sensor.sda === null || ready.sensor.scl === null)
    ready.sensor = catalog.defaults.sensor;
  if (!ready.fan.enabled || ready.fan.pwm === null) ready.fan = catalog.defaults.fan;
  if (!ready.encoder.enabled || ready.encoder.clk === null || ready.encoder.dt === null)
    ready.encoder = catalog.defaults.encoder;
  if (!ready.strip.enabled || !Number.isInteger(ready.strip.data) || !$("strip-pixels").validity.valid)
    ready.strip = catalog.defaults.strip;
  if (ready.encoder.target && !buttonTargets(ready).includes(ready.encoder.target)) delete ready.encoder.target;
  const targetReady = ready.button && buttonTargets(ready).includes(ready.button.target);
  if (ready.button && (!Number.isInteger(ready.button.gpio) || !targetReady)) delete ready.button;
  const stripFault = !wiring.strip.enabled
    ? ""
    : !ready.strip.enabled
      ? "Connect DIN and set the pixel count"
      : stripPower(board);
  const active = parts.filter((part) => part.dataset.kind === "fan" && !part.hidden);
  const fans = [];
  const driven = [];
  for (const part of active) {
    const main = part === $("fan-fields");
    const pwm = main ? wiring.fan.pwm : gpioFor(part.querySelector('[data-kind="pwm"]'));
    const tach = main ? wiring.fan.tach : gpioFor(part.querySelector('[data-kind="tach"]'));
    if (pwm === null) {
      if (!snapshot) simOutput(part, "Connect PWM to run");
      continue;
    }
    const { supplyVolts, ratedVolts } = fanVoltages(part, powerTarget);
    const fault =
      fanPower(loadPath(part, powerTarget), board, powerTarget) ||
      ((!ratedVolts || !supplyVolts) && "Set the fan and supply voltages");
    if (fault) {
      if (!snapshot) simOutput(part, fault);
      continue;
    }
    driven.push(part);
    fans.push({ pwm, tach, supplyVolts, ratedVolts, override: diagram.outputs.pwm[pwm] ?? null });
  }

  const sensorPowered =
    ready.sensor.enabled &&
    Boolean(
      reachesHeader(canvas.querySelector('[data-port="vdd"]'), powerTarget) &&
      reachesHeader(canvas.querySelector('[data-port="sensor-ground"]'), powerTarget),
    );
  const encoderPowered =
    ready.encoder.enabled &&
    reachesHeader(canvas.querySelector('[data-port="encoder-power"]'), powerTarget) &&
    reachesHeader(canvas.querySelector('[data-port="encoder-ground"]'), powerTarget);
  const encoderSteps = diagram.controls?.encoderSteps ?? 0;
  const switchConnected = encoderPowered && Number.isInteger(ready.encoder.sw);
  const encoderClicks = switchConnected ? (diagram.controls?.encoderClicks ?? 0) : 0;
  const buttonConnected = ready.button && reachesHeader($("button-fields").querySelector("[data-port]"), powerTarget);
  if (!snapshot) {
    $("press-button").disabled = !buttonConnected;
    if (wiring.button && !buttonConnected) {
      const message = !buttonTargets(wiring).includes(wiring.button.target)
        ? "Choose a target"
        : targetReady
          ? "Connect GPIO and ground"
          : "Wire the selected target";
      simOutput($("button-fields"), message);
    }
  }
  if (!snapshot && wiring.encoder.enabled) {
    $("encoder-click").disabled = !switchConnected || encoderClicks >= catalog.simulation.maxEncoderSteps;
    for (const id of ["encoder-left", "encoder-right", "encoder-reset"]) $(id).disabled = !encoderPowered;
    if (!ready.encoder.enabled) simOutput($("encoder-fields"), "Connect CLK and DT");
    else if (!encoderPowered) simOutput($("encoder-fields"), "Connect + to 3V3 and GND to ground");
  }
  const body = {
    wiring: ready,
    transport: boardTransport(),
    fans,
    sensorPowered,
    encoderPowered: Boolean(encoderPowered),
    encoderSteps,
    ...(switchConnected ? { encoderClicks } : {}),
    ...(buttonConnected ? { buttonClicks: diagram.controls?.buttonClicks ?? 0 } : {}),
    temperature: Number($("sim-temp").value),
    automatic: $("sim-mode").value === "auto",
    pwmInverted: $("sim-polarity").value === "inverted",
    percent: Number($("sim-duty").value),
  };
  return { body, active, driven, stripFault };
}

setupSharing(client, () => {
  if (!owner || shared || !diagram || busy || inspecting) throw new Error("Select a board first.");
  if (!virtual()) simulationControls(diagram.controls);
  const { body } = simulationInputs(true);
  const controls = { ...diagram.controls, pwmInverted: body.pwmInverted };
  return { drawing: { ...diagram, wiring, controls }, simulation: body };
});

async function runSimulation() {
  if (!virtual()) return;
  stopSimulation();
  drawWires();
  const { body, active, driven, stripFault } = simulationInputs();
  showStrip(null, stripFault);
  if (body.fans.length > catalog.simulation.maxFans) {
    setText("sim-state", `Connect up to ${catalog.simulation.maxFans} simulated fans.`);
    return;
  }
  const req = requests.begin("simulate");
  try {
    const result = shared
      ? await simulateSharedDrawing(client, shared.id, body, req.signal)
      : await client.request(devicesPath + "/picos/simulate", { method: "POST", body, signal: req.signal });
    if (!req.isCurrent() || !virtual()) return;
    const observed = [];
    if (body.sensorPowered && result.raw != null)
      observed.push(
        ["sda", body.wiring.sensor.sda, "in"],
        ["sda", body.wiring.sensor.sda, "out"],
        ["scl", body.wiring.sensor.scl, "out"],
      );
    for (const fan of result.fans) {
      if (fan.signalPercent > 0 && fan.signalPercent < 100) observed.push(["pwm", fan.pwm, "out"]);
      if (fan.tach?.pulses > 0) observed.push(["tach", fan.tach.gpio, "in"]);
    }
    if (result.encoder && body.encoderSteps)
      observed.push(["clk", body.wiring.encoder.clk, "in"], ["dt", body.wiring.encoder.dt, "in"]);
    if (result.encoder?.clicks) observed.push(["sw", body.wiring.encoder.sw, "in"]);
    if (body.buttonClicks) observed.push(["gpio", body.wiring.button.gpio, "in"]);
    if (result.strip) observed.push(["data", result.strip.gpio, "out"]);
    confirmActivity(observed);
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
      const clicks = result.encoder.clicks;
      const sw = clicks === undefined ? "" : ` · SW ${clickCount(clicks)}`;
      simOutput($("encoder-fields"), `Position ${result.encoder.position}${sw}`);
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
      pinBus,
      rawText,
      run: () => {
        if (!virtual()) return;
        saveDiagram();
        void runSimulation();
      },
    });
    setText("sim-state", shared ? "Shared simulation" : `Ran ${result.firmware}`);
    positionParts();
    drawWires();
  } catch (err) {
    if (req.isCurrent()) {
      if (shared && [401, 403, 404].includes(err.status)) {
        endSession();
        notice(err.message, true);
      } else if ([401, 403].includes(err.status)) fail(err);
      else setText("sim-state", err.message);
    }
  } finally {
    req.finish();
  }
}
$("open-simulator").onclick = toggleSimulation;
$("sim-example").onclick = () => openExample(true);
$("sim-run").onclick = runSimulation;
$("sim-oled-example").onclick = () => openExample(true, true);
$("simulator").querySelector(".sim-controls").oninput = queueSimulation;
$("press-button").onclick = () => {
  if (!virtual() || shared) return;
  const buttonClicks = ((diagram.controls?.buttonClicks ?? 0) % 2) + 1;
  diagram.controls = { ...diagram.controls, buttonClicks };
  queueSimulation();
};
$("encoder-click").onclick = () => {
  if (!virtual() || shared) return;
  diagram.controls = { ...diagram.controls, encoderClicks: (diagram.controls?.encoderClicks ?? 0) + 1 };
  queueSimulation();
};
for (const [id, turn] of [
  ["encoder-left", -1],
  ["encoder-right", 1],
  ["encoder-reset", 0],
]) {
  $(id).onclick = () => {
    if (!virtual() || shared) return;
    const limit = catalog.simulation.maxEncoderSteps;
    const steps = (diagram.controls?.encoderSteps ?? 0) + turn;
    diagram.controls = { ...diagram.controls, encoderSteps: turn ? Math.max(-limit, Math.min(limit, steps)) : 0 };
    if (!turn) delete diagram.controls.encoderClicks;
    queueSimulation();
  };
}
