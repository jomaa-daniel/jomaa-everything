import { requiredImageFeatures } from "/manage/pico-controller.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";

const $ = (id) => document.getElementById(id);
const client = createJsonClient();
const requests = new RequestScope();
const devicesPath = "/api/devices";
const picosPath = "/api/picos";
const configurationPath = (id) => `${devicesPath}/${encodeURIComponent(id)}/configuration`;
const modulesPath = (id) => `${devicesPath}/${encodeURIComponent(id)}/modules`;
const imagePath = (id) => `${devicesPath}/${encodeURIComponent(id)}/image`;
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
let diagramSignature = "";
let signalsSignature = "";
let inspectionError = "";
let imageChanged = false;
let leaving = false;
let imageSubmitting = false;
let imageSelection = new Set();
let imageCatalogSignature = "";
let moduleReport = null;
let moduleCommands = [];
let moduleTimer = null;
let moduleEditing = null;
const moduleInFlight = new Set();
const moduleOperations = new Map();

const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const features = () =>
  selected?.connection === "wifi" ? (selected.configuration?.features ?? null) : (installed?.features ?? null);
const hasFeature = (id) => Boolean(features()?.includes(id));
const savedWiring = () =>
  selected?.connection === "wifi" ? (selected.configuration?.reportedWiring ?? null) : (installed?.wiring ?? null);
const desiredWiring = () =>
  selected?.connection === "wifi" ? (selected.configuration?.wiring ?? null) : (installed?.wiring ?? null);
const dirty = () => Boolean(wiring && desiredWiring() && !equal(wiring, desiredWiring()));
const imageBusy = () =>
  imageSubmitting ||
  (["queued", "downloading", "booting"].includes(selected?.image?.run?.status) &&
    !selected.image.run.manifest.module) ||
  ["downloading", "staged", "booting"].includes(selected?.image?.current?.phase);
const configurable = () =>
  Boolean(
    !inspecting &&
    !imageBusy() &&
    (selected?.connection !== "wifi" || moduleReport !== null) &&
    selected?.available &&
    savedWiring() &&
    (hasFeature("mcp9808") || hasFeature("fan")),
  );
function setText(id, message) {
  if ($(id).textContent !== message) $(id).textContent = message;
}
function notice(message, error = false) {
  setText("notice", message);
  $("notice").className = error ? "error" : "";
}
function endSession() {
  signedIn = false;
  requests.reset();
  clearTimeout(timer);
  clearTimeout(moduleTimer);
  selected = wiring = installed = null;
  targets = [];
  busy = inspecting = false;
  $("configuration").hidden = true;
  $("workspace").hidden = true;
  $("login-section").hidden = false;
  $("logout").hidden = true;
  $("refresh").hidden = true;
  $("pico-select").replaceChildren(element("option", "Select a Pico…"));
}
function fail(error) {
  if ([401, 403].includes(error.status)) endSession();
  notice(error.message, true);
}
function pending(configuration) {
  return (
    configuration &&
    (configuration.hardwareVerified !== true ||
      configuration.appliedRevision !== configuration.revision ||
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
    if (selected) {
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
  const placeholder = element("option", "Select a Pico…");
  placeholder.value = "";
  const groups = ["usb", "wifi"].map((connection) => {
    const group = element("optgroup", "");
    group.label = connection === "usb" ? "USB" : "Wi-Fi";
    group.append(
      ...targets
        .filter((target) => target.connection === connection)
        .map((target) => {
          const option = element(
            "option",
            `${target.name} · ${connection === "usb" ? "USB" : "Wi-Fi"}${target.available ? "" : " · unavailable"}`,
          );
          option.value = target.key;
          return option;
        }),
    );
    return group;
  });
  const options = groups.filter((group) => group.children.length);
  if (selected && !targets.some((target) => target.key === selected.key)) {
    const option = element("option", `${selected.name} · disconnected`);
    option.value = selected.key;
    options.push(option);
  }
  $("pico-select").replaceChildren(placeholder, ...options);
  $("pico-select").value = selected?.key ?? "";
  $("pico-select").disabled = busy || targets.length === 0;
}
async function choose(target) {
  if (busy) return;
  const request = requests.begin("selection");
  requests.cancel("poll");
  clearTimeout(timer);
  selected = target;
  moduleReport = null;
  setText("module-status", "");
  setText("module-error", "");
  moduleEditing = null;
  clearTimeout(moduleTimer);
  requests.cancel("modules");
  imageSelection = new Set();
  imageSubmitting = false;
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
      const [result, image] = await Promise.all([
        client.request(configurationPath(target.id), { signal: request.signal }),
        client.request(imagePath(target.id), { signal: request.signal }),
      ]);
      if (!request.isCurrent()) return;
      selected = { ...target, configuration: result.configuration, image };
      imageSelection = new Set(
        image.run && ["queued", "downloading", "booting"].includes(image.run.status)
          ? image.run.features
          : (result.configuration?.features ?? []),
      );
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
    if (target.connection === "wifi") {
      schedulePoll();
      void pollModules();
    }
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
function options(id, pins, value, none = false) {
  const items = [
    ...(none ? [element("option", "Not connected")] : []),
    ...pins.map((gpio) => {
      const option = element("option", `GP${gpio} / pin ${catalog.header.indexOf(gpio) + 1}`);
      option.value = String(gpio);
      return option;
    }),
  ];
  if (none) items[0].value = "";
  const picker = $(id);
  const signature = JSON.stringify([pins, none]);
  if (picker.dataset.options !== signature) {
    picker.replaceChildren(...items);
    picker.dataset.options = signature;
  }
  const next = value === null ? "" : String(value);
  if (picker.value !== next) picker.value = next;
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
function readForm() {
  wiring = {
    sensor: {
      enabled: hasFeature("mcp9808") && $("sensor-enabled").checked,
      bus: Number($("sensor-bus").value),
      sda: Number($("sensor-sda").value),
      scl: Number($("sensor-scl").value),
      address: Number($("sensor-address").value),
    },
    fan: {
      enabled: hasFeature("fan") && $("fan-enabled").checked,
      pwm: Number($("fan-pwm").value),
      tach: $("fan-tach").value === "" ? null : Number($("fan-tach").value),
    },
  };
}
function validation() {
  const sensor = wiring.sensor,
    fan = wiring.fan,
    pins = availablePins();
  if (sensor.enabled && !hasFeature("mcp9808")) return "MCP9808 is not imaged on this Pico.";
  if (fan.enabled && !hasFeature("fan")) return "PWM control is not imaged on this Pico.";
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
    if (selected.connection === "wifi" && selected.configuration?.hardwareVerified !== true)
      return "Saved · peripheral readback has not been confirmed";
    return `Configured · ${connectionSummary(id, saved)}`;
  }
  if (id === "ota") return selected.image?.supported ? "OTA agent ready" : "OTA agent has not reported";
  if (id === "wifi")
    return installed?.wifi
      ? `Configured · ${installed.wifi.ssid}`
      : selected.connection === "wifi"
        ? `Connected · ${selected.ip}`
        : "Unknown · network unavailable";
  return id === "i2c" ? "Uses imaged I²C bus settings" : "No pin configuration needed";
}
function connectionSummary(id, value) {
  const connection = id === "mcp9808" ? value.sensor : value.fan;
  if (!connection.enabled) return "Not configured";
  return id === "mcp9808"
    ? `I²C${connection.bus} / 0x${connection.address.toString(16)} / SDA GP${connection.sda} / SCL GP${connection.scl}`
    : `PWM GP${connection.pwm}${connection.tach === null ? " / no tach" : ` / tach GP${connection.tach}`}`;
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
  $("feature-status").replaceChildren(
    ...catalog.features.map((feature) => {
      const row = element("tr", ""),
        image = features() === null ? "unknown" : hasFeature(feature.id) ? "imaged" : "missing";
      const name = element("td", feature.label),
        imageCell = element(
          "td",
          image === "unknown" ? "[?] Unknown" : image === "imaged" ? "[x] Imaged" : "[ ] Not imaged",
        );
      const current = element("td", image === "missing" ? "—" : status(feature.id));
      name.dataset.label = "Feature";
      imageCell.dataset.label = "Image";
      current.dataset.label = "Configuration";
      imageCell.className = `status-${image}`;
      if (["mcp9808", "fan"].includes(feature.id))
        for (const draft of [false, true]) {
          const change = connectionChange(feature.id, draft);
          if (change) {
            const line = element("span", change);
            line.className = "warning";
            current.append(line);
          }
        }
      row.append(name, imageCell, current);
      return row;
    }),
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
    $(prefix + "-fields").hidden = inspecting || !hasFeature(id);
    $(prefix + "-fields").disabled = !hasFeature(id) || !configurable();
    $(prefix + "-not-imaged").hidden = hasFeature(id);
    setText(
      prefix + "-not-imaged",
      features() === null
        ? "Read the installed image before configuring this connection."
        : `Image ${id === "mcp9808" ? "MCP9808" : "PWM fan control"} on this Pico to configure its connection.`,
    );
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
function assignments() {
  const uses = new Map();
  const assign = (gpio, kind, label) => uses.set(gpio, [...(uses.get(gpio) ?? []), [kind, label]]);
  if (hasFeature("mcp9808") && wiring.sensor.enabled) {
    assign(wiring.sensor.sda, "sensor", "SDA");
    assign(wiring.sensor.scl, "sensor", "SCL");
  }
  if (hasFeature("fan") && wiring.fan.enabled) {
    assign(wiring.fan.pwm, "fan", "PWM");
    if (wiring.fan.tach !== null) assign(wiring.fan.tach, "fan", "TACH");
  }
  return uses;
}
function renderDiagram() {
  const next = JSON.stringify([selected.key, wiring, $("signal").value, features(), configurable(), busy]);
  if (diagramSignature === next) return;
  diagramSignature = next;
  const signal = $("signal").value,
    uses = assignments(),
    pins = availablePins();
  const selectedPin = ["sda", "scl"].includes(signal) ? wiring.sensor[signal] : wiring.fan[signal];
  for (const [bank, numbers] of [
    ["left-pins", Array.from({ length: 20 }, (_, i) => i + 1)],
    ["right-pins", Array.from({ length: 20 }, (_, i) => 40 - i)],
  ]) {
    $(bank).replaceChildren(
      ...numbers.map((number) => {
        const gpio = catalog.header[number - 1],
          assignments = uses.get(gpio) ?? [],
          free = typeof gpio === "number" && pins.includes(gpio);
        const compatible = ["sda", "scl"].includes(signal)
          ? gpio % 2 === (signal === "sda" ? 0 : 1) && Math.floor(gpio / 2) % 2 === wiring.sensor.bus
          : true;
        const label = typeof gpio === "number" ? `GP${gpio}` : gpio,
          text = assignments.length
            ? assignments.map((item) => item[1]).join(" + ")
            : typeof gpio === "number" && !free
              ? "RADIO"
              : "";
        const button = element("button", "");
        button.type = "button";
        button.append(element("span", `${label}${text ? ` ${text}` : ""}`), element("small", String(number)));
        button.lastChild.className = "pin-number";
        button.dataset.gpio = String(gpio);
        button.dataset.wire = assignments.length > 1 ? "conflict" : (assignments[0]?.[0] ?? "");
        button.setAttribute("aria-label", `Pin ${number}, ${label}${text ? `, ${text}` : ""}`);
        button.setAttribute("aria-pressed", String(typeof gpio === "number" && gpio === selectedPin));
        button.disabled = !free || !compatible || !hasFeature(signalFeatures[signal]) || !configurable() || busy;
        button.dataset.assignable = String(!button.disabled);
        button.addEventListener("click", () => {
          if (["sda", "scl"].includes(signal)) {
            wiring.sensor[signal] = gpio;
            wiring.sensor.enabled = true;
          } else {
            wiring.fan[signal] = gpio;
            wiring.fan.enabled = true;
          }
          render();
          document.querySelector(`#${bank} [data-gpio="${gpio}"]`)?.focus();
        });
        return button;
      }),
    );
  }
  $("wire-traces").replaceChildren();
  for (const [gpio, entries] of uses)
    for (const [kind] of entries) {
      const physical = catalog.header.indexOf(gpio) + 1,
        left = physical <= 20,
        row = left ? physical - 1 : 40 - physical;
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute(
        "d",
        `M${left ? 0 : 100} ${row * 40 + 20} H${kind === "sensor" ? 30 : 70} V${kind === "sensor" ? 300 : 580} H50`,
      );
      path.setAttribute("class", `${kind}-wire`);
      $("wire-traces").append(path);
    }
}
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
  renderFeatureStatus();
  const { sensor, fan } = wiring;
  $("sensor-enabled").checked = sensor.enabled;
  $("fan-enabled").checked = fan.enabled;
  $("sensor-bus").value = String(sensor.bus);
  if (!$("sensor-address").options.length) {
    $("sensor-address").replaceChildren(
      ...Array.from({ length: 8 }, (_, i) => {
        const option = element("option", `0x${(0x18 + i).toString(16)}`);
        option.value = String(0x18 + i);
        return option;
      }),
    );
  }
  $("sensor-address").value = String(sensor.address);
  const pins = availablePins();
  options(
    "sensor-sda",
    pins.filter((p) => p % 2 === 0 && Math.floor(p / 2) % 2 === sensor.bus),
    sensor.sda,
  );
  options(
    "sensor-scl",
    pins.filter((p) => p % 2 === 1 && Math.floor(p / 2) % 2 === sensor.bus),
    sensor.scl,
  );
  options("fan-pwm", pins, fan.pwm);
  options("fan-tach", pins, fan.tach, true);
  const previousSignal = $("signal").value;
  const signals = Object.entries(signalLabels).filter(([id]) => hasFeature(signalFeatures[id]));
  const nextSignals = JSON.stringify(signals);
  if (signalsSignature !== nextSignals) {
    signalsSignature = nextSignals;
    $("signal").replaceChildren(
      ...signals.map(([id, label]) => {
        const option = element("option", label);
        option.value = id;
        return option;
      }),
    );
    if (signals.some(([id]) => id === previousSignal)) $("signal").value = previousSignal;
  }
  $("diagram-cell").hidden = inspecting || (!hasFeature("mcp9808") && !hasFeature("fan"));
  $("wiring-fields").disabled = busy;
  $("signal").disabled = busy || !configurable();
  const issue = inspecting ? "" : validation();
  setText("wiring-error", issue);
  const activePins = [
    ...(wiring.sensor.enabled ? [wiring.sensor.sda, wiring.sensor.scl] : []),
    ...(wiring.fan.enabled ? [wiring.fan.pwm, ...(wiring.fan.tach === null ? [] : [wiring.fan.tach])] : []),
  ];
  for (const [id, value] of [
    ["sensor-bus", null],
    ["sensor-sda", wiring.sensor.sda],
    ["sensor-scl", wiring.sensor.scl],
    ["fan-pwm", wiring.fan.pwm],
    ["fan-tach", wiring.fan.tach],
  ]) {
    const invalid = Boolean(
      issue &&
      (issue.includes("separate GPIO")
        ? value !== null && activePins.filter((pin) => pin === value).length > 1
        : issue.includes("SDA")
          ? id.startsWith("sensor-")
          : issue.includes("PWM")
            ? id.startsWith("fan-")
            : false),
    );
    $(id).setAttribute("aria-invalid", String(invalid));
    $(id).setAttribute("aria-describedby", "wiring-error");
  }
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
        ? "Unsaved connection changes. Saving restarts only the modules whose connections changed."
        : "Configure connections for the installed image. Its features remain unchanged.";
  const configuration = selected.configuration;
  setText(
    "temperature-reading",
    configuration?.sensorError ||
      (configuration?.celsius != null ? `${configuration.celsius.toFixed(2)} °C / reported by MCP9808` : ""),
  );
  renderDiagram();
  renderImage();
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
    const [{ configuration }, image] = await Promise.all([
      client.request(configurationPath(selected.id), { signal: request.signal }),
      client.request(imagePath(selected.id), { signal: request.signal }),
    ]);
    if (!request.isCurrent() || selected?.key !== targetKey) return;
    const replaced = configuration?.installId !== selected.configuration?.installId,
      unsaved = dirty();
    selected = { ...selected, configuration, image };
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
$("pico-select").addEventListener("change", () => {
  if (busy || (dirty() && !confirm("Discard unsaved connection changes?"))) {
    $("pico-select").value = selected?.key ?? "";
    return;
  }
  void choose(targets.find((target) => target.key === $("pico-select").value) ?? null);
});
$("wiring-form").addEventListener("change", (event) => {
  if (!configurable() || busy) return;
  if (event.target.id === "sensor-bus") {
    readForm();
    const pins = availablePins();
    wiring.sensor.sda = pins.find((p) => p % 2 === 0 && Math.floor(p / 2) % 2 === wiring.sensor.bus);
    wiring.sensor.scl = pins.find((p) => p % 2 === 1 && Math.floor(p / 2) % 2 === wiring.sensor.bus);
  } else if (event.target.id !== "signal") readForm();
  render();
});
$("wiring-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || !configurable() || !dirty() || validation() || (selected.connection === "usb" && activeRunId)) return;
  const request = requests.begin("save"),
    targetKey = selected.key;
  requests.cancel("poll");
  clearTimeout(timer);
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
window.addEventListener("pagehide", () => {
  requests.reset();
  clearTimeout(timer);
});
void start();

$("discard").addEventListener("click", () => {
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

function renderImage() {
  renderModules();
  $("image-update").hidden = selected?.connection !== "wifi";
  if (selected?.connection !== "wifi") return;
  const signature = JSON.stringify(catalog.features);
  if (signature !== imageCatalogSignature) {
    imageCatalogSignature = signature;
    $("image-features").replaceChildren(
      ...catalog.features
        .filter((feature) => !requiredImageFeatures.includes(feature.id))
        .map((feature) => {
          const label = element("label", ""),
            checkbox = element("input", ""),
            text = element("span", "");
          label.className = "image-feature";
          checkbox.type = "checkbox";
          checkbox.value = feature.id;
          text.append(element("strong", feature.label), element("small", feature.description ?? ""));
          label.append(checkbox, text);
          checkbox.addEventListener("change", () => {
            const visit = (id, checked) => {
              if (checked) {
                imageSelection.add(id);
                for (const required of catalog.features.find((item) => item.id === id)?.requires ?? [])
                  visit(required, true);
              } else {
                imageSelection.delete(id);
                for (const dependent of catalog.features)
                  if (dependent.requires.includes(id) && imageSelection.has(dependent.id)) visit(dependent.id, false);
              }
            };
            visit(feature.id, checkbox.checked);
            renderImage();
          });
          return label;
        }),
    );
  }
  for (const required of requiredImageFeatures) imageSelection.add(required);
  for (const checkbox of $("image-features").querySelectorAll("input")) {
    checkbox.checked = imageSelection.has(checkbox.value);
    checkbox.disabled = requiredImageFeatures.includes(checkbox.value);
  }
  const supported =
    selected.image?.supported &&
    selected.image.current?.phase === "ready" &&
    moduleReport?.modules.some((module) => module.id === "ota" && module.enabled && module.ready);
  $("image-options").disabled = imageBusy() || !supported || !selected.available;
  $("image-start").disabled = imageBusy() || !supported || !selected.available || dirty();
  $("image-start").textContent = imageSubmitting ? "Preparing image…" : "Update over Wi-Fi";
  const otaReady = moduleReport?.modules.some((module) => module.id === "ota" && module.enabled && module.ready);
  setText(
    "image-support",
    !moduleReport
      ? "USB image the modular runtime once. Future application and module updates use Wi-Fi."
      : !selected.image?.supported
        ? hasFeature("ota")
          ? "Waiting for the OTA agent to report its current boot."
          : "Re-image this Pico over USB once to install OTA support. It is included automatically in every new image."
        : !otaReady
          ? `Full application imaging is off. ${!moduleReport.modules.some((module) => module.id === "ota") ? "Install" : moduleReport.modules.find((module) => module.id === "ota").enabled ? "Check or restart" : "Start"} the OTA module above; individual module updates remain available.`
          : dirty()
            ? "Save or discard connection edits before updating the image."
            : imageBusy()
              ? "The Pico is applying or confirming its image. Connection changes are paused."
              : "Full images include Wi-Fi, health and OTA automatically. Manage individual modules above.",
  );
  const run = selected.image?.run;
  setText(
    "image-status",
    run
      ? `${run.status === "verified" ? "Image verified" : run.status === "failed" ? "Image update failed" : "Image update in progress"} · ${run.message}${run.downloadedBytes ? ` · ${run.downloadedBytes}/${run.manifest.totalBytes} bytes` : ""}`
      : selected.image?.supported && otaReady
        ? "OTA agent ready."
        : "",
  );
  $("image-status").className = run?.status === "failed" ? "error" : run?.status === "verified" ? "status-imaged" : "";
}
$("image-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (selected?.connection !== "wifi" || imageBusy() || !selected.image?.supported || dirty()) return;
  const chosen = catalog.features.filter((feature) => imageSelection.has(feature.id)).map((feature) => feature.id);
  if (
    !confirm(
      `Update ${selected.name} with ${chosen.map((id) => catalog.features.find((feature) => feature.id === id)?.label).join(", ")}? The Pico will restart after downloading the image.`,
    )
  )
    return;
  const operation = requests.begin("image-update"),
    key = selected.key;
  imageSubmitting = true;
  setText("image-error", "");
  render();
  try {
    const { run } = await client.request(imagePath(selected.id), {
      method: "POST",
      body: { features: chosen },
      signal: operation.signal,
    });
    if (!operation.isCurrent() || selected?.key !== key) return;
    selected = { ...selected, image: { ...selected.image, run } };
  } catch (error) {
    if (operation.isCurrent()) {
      setText("image-error", error.message);
      if ([401, 403].includes(error.status)) fail(error);
    }
  } finally {
    if (operation.isCurrent()) {
      imageSubmitting = false;
      render();
      schedulePoll();
    }
    operation.finish();
  }
});

const moduleFields = {
  health: ["intervalSeconds", "lowHeapBytes"],
  wifi: ["retrySeconds", "retryMaxSeconds", "joinTimeoutMilliseconds", "socketTimeoutSeconds", "ntpHost"],
  temperature: ["sampleMilliseconds", "referenceVolts", "referenceCelsius", "referenceSensorVolts", "voltsPerCelsius"],
  i2c: ["sampleMilliseconds", "scanMilliseconds", "uploadMilliseconds", "readBytes", "frequencyHz", "timeoutUs"],
  fan: ["frequencyHz", "startupPercent", "pollMilliseconds", "pulsesPerRevolution"],
  mcp9808: ["sampleMilliseconds", "frequencyHz", "timeoutUs"],
  ota: ["pollMilliseconds", "downloadSeconds"],
};
const fieldLabels = {
  intervalSeconds: "Report interval (seconds)",
  lowHeapBytes: "Low memory threshold (bytes)",
  retrySeconds: "Initial backoff (seconds)",
  retryMaxSeconds: "Maximum backoff (seconds)",
  joinTimeoutMilliseconds: "Wi-Fi join deadline (milliseconds)",
  socketTimeoutSeconds: "Connection deadline (seconds)",
  ntpHost: "Clock server",
  sampleMilliseconds: "Sample interval (milliseconds)",
  scanMilliseconds: "Scan interval (milliseconds)",
  uploadMilliseconds: "Upload interval (milliseconds)",
  readBytes: "Bytes per read",
  frequencyHz: "Frequency (Hz)",
  timeoutUs: "I²C deadline (microseconds)",
  enabled: "Use connected hardware",
  startupPercent: "Startup duty (%)",
  pollMilliseconds: "Poll interval (milliseconds)",
  pulsesPerRevolution: "Tach pulses per revolution",
  downloadSeconds: "Download deadline (seconds)",
  referenceVolts: "Reference voltage",
  referenceCelsius: "Reference temperature (°C)",
  referenceSensorVolts: "Reference sensor voltage",
  voltsPerCelsius: "Voltage change per °C",
};
async function pollModules() {
  if (!signedIn || selected?.connection !== "wifi") return;
  const read = requests.begin("modules"),
    key = selected.key;
  try {
    const result = await client.request(modulesPath(selected.id), { signal: read.signal });
    if (!read.isCurrent() || selected?.key !== key) return;
    moduleReport = result.report;
    moduleCommands = result.commands;
    render();
    if ($("module-error").textContent.startsWith("Could not read module status:")) setText("module-error", "");
    renderModules();
  } catch (error) {
    if (read.isCurrent()) {
      if ([401, 403].includes(error.status)) fail(error);
      else setText("module-error", `Could not read module status: ${error.message}`);
    }
  } finally {
    read.finish();
    clearTimeout(moduleTimer);
    if (signedIn && selected?.key === key) moduleTimer = setTimeout(() => void pollModules(), catalog.pollMilliseconds);
  }
}
async function moduleAction(id, action, config) {
  if (selected?.connection !== "wifi") return;
  const key = selected.key,
    operationKey = `${key}:${id}`;
  if (moduleInFlight.has(operationKey)) return;
  const label = catalog.features.find((item) => item.id === id)?.label ?? id;
  if (
    action === "remove" ||
    (action === "stop" && ["wifi", "ota"].includes(id)) ||
    (moduleEditing === id && action !== "configure")
  ) {
    const warning =
      id === "wifi"
        ? "This disconnects the Pico. USB imaging is required to restore Wi-Fi."
        : id === "ota"
          ? "Full application imaging is disabled; individual module updates remain available."
          : "Other modules keep running.";
    if (
      !confirm(
        `${action[0].toUpperCase() + action.slice(1)} ${label}? ${warning}${moduleEditing === id ? " Unsaved module settings will be discarded." : ""}`,
      )
    )
      return;
  }
  const request = requests.begin(`module-command:${operationKey}`);
  moduleInFlight.add(operationKey);
  moduleOperations.set(operationKey, { key, id, action, label, phase: "sending" });
  renderModules();
  try {
    const result = await client.request(`${modulesPath(selected.id)}/${encodeURIComponent(id)}`, {
      method: "POST",
      body: { action, ...(config ? { config } : {}) },
      signal: request.signal,
    });
    if (!request.isCurrent()) {
      moduleOperations.set(operationKey, {
        key,
        id,
        action,
        label,
        phase: "done",
        error: "Result unknown; check module state.",
      });
      return;
    }
    if (selected?.key === key) {
      if (moduleEditing === id) moduleEditing = null;
      $("module-list").querySelector(`[data-module="${id}"] .module-form`)?.remove();
    }
    moduleOperations.set(operationKey, {
      key,
      id,
      action,
      label,
      phase: "queued",
      revision: result.command?.revision,
      runId: result.run?.id,
    });
    if (selected?.key !== key) return;
    await pollModules();
    schedulePoll();
  } catch (error) {
    if (request.isCurrent()) {
      moduleOperations.set(operationKey, { key, id, action, label, phase: "done", error: error.message });
      if ([401, 403].includes(error.status)) fail(error);
    }
  } finally {
    request.finish();
    moduleInFlight.delete(operationKey);
    if (selected?.key === key) {
      renderModules();
      const selector = `.module-card[data-module="${id}"] button[data-action="${action === "configure" ? "configure" : action}"]`;
      if (
        !document.activeElement ||
        document.activeElement === document.body ||
        document.activeElement.closest(".module-form")
      )
        $("module-list").querySelector(selector)?.focus();
    }
  }
}
function moduleForm(module, label) {
  const form = element("form", "");
  form.className = "module-form";
  form.setAttribute("aria-label", `${label} configuration`);
  const draft = structuredClone(module.config);
  const pins = desiredWiring();
  if (module.id === "fan" && pins) Object.assign(draft, pins.fan);
  if (module.id === "mcp9808" && pins) Object.assign(draft, pins.sensor);
  const add = (key, title, value, change) => {
    const field = element("label", title),
      input = element("input", "");
    input.type = typeof value === "boolean" ? "checkbox" : typeof value === "number" ? "number" : "text";
    if (input.type === "checkbox") input.checked = value;
    else {
      input.value = String(value);
      if (input.type === "number") input.step = Number.isInteger(value) ? "1" : "any";
    }
    if (input.type !== "checkbox") input.required = true;
    if (
      input.type === "number" &&
      (/(Seconds|Milliseconds|Bytes|Hz)$/.test(key) || key === "timeoutUs" || key === "pulsesPerRevolution")
    )
      input.min = "1";
    if (key === "startupPercent") {
      input.min = "0";
      input.max = "100";
    }
    if (input.type === "checkbox") field.className = "module-checkbox";
    input.addEventListener("input", () =>
      change(input.type === "checkbox" ? input.checked : input.type === "number" ? Number(input.value) : input.value),
    );
    field.append(input);
    form.append(field);
  };
  for (const key of new Set([
    ...(moduleFields[module.id] ?? Object.keys(draft).filter((key) => typeof draft[key] !== "object")),
    "retrySeconds",
    "retryMaxSeconds",
  ]))
    add(key, fieldLabels[key] ?? key, draft[key], (value) => {
      draft[key] = value;
    });
  if (module.id === "i2c")
    for (const bus of draft.buses)
      for (const key of ["sda", "scl"]) {
        const field = element("label", `I²C${bus.id} ${key.toUpperCase()}`),
          select = element("select", "");
        for (const gpio of availablePins().filter(
          (pin) => (key === "sda" ? pin % 2 === 0 : pin % 2 === 1) && Math.floor(pin / 2) % 2 === bus.id,
        )) {
          const option = element("option", `GP${gpio}`);
          option.value = String(gpio);
          select.append(option);
        }
        select.value = String(bus[key]);
        select.addEventListener("change", () => {
          bus[key] = Number(select.value);
        });
        field.append(select);
        form.append(field);
      }
  if (["fan", "mcp9808"].includes(module.id)) form.append(element("p", "Choose pin connections in the diagram above."));
  const save = element("button", "Save module configuration");
  save.type = "submit";
  save.className = "primary";
  save.setAttribute("aria-label", `Save ${label} configuration`);
  const cancel = element("button", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    if (moduleEditing === module.id) moduleEditing = null;
    form.remove();
    renderModules();
    $("module-list").querySelector(`[data-module="${module.id}"] button[data-action="configure"]`)?.focus();
  });
  form.append(save, cancel);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (["fan", "mcp9808"].includes(module.id)) {
      if (dirty()) {
        setText("module-error", "Save or discard pin connection edits before saving module settings.");
        return;
      }
      const pins = desiredWiring();
      if (!pins) {
        setText("module-error", "Wait for Pico configuration before saving module settings.");
        return;
      }
      Object.assign(draft, module.id === "fan" ? pins.fan : pins.sensor);
      if (
        $("module-error").textContent.startsWith("Save or discard pin") ||
        $("module-error").textContent.startsWith("Wait for Pico configuration")
      )
        setText("module-error", "");
    }
    void moduleAction(module.id, "configure", draft);
  });
  return form;
}
function renderModules() {
  $("module-panel").hidden = selected?.connection !== "wifi";
  if (selected?.connection !== "wifi") return;
  if (!moduleReport) {
    $("module-list").replaceChildren(element("p", "Image the module runtime to manage individual modules."));
    return;
  }
  $("module-list")
    .querySelectorAll(":scope > p")
    .forEach((node) => node.remove());
  const fullBusy = imageBusy();
  for (const feature of catalog.features) {
    let card = $("module-list").querySelector(`[data-module="${feature.id}"]`);
    if (!card) {
      card = element("article", "");
      card.className = "module-card";
      card.dataset.module = feature.id;
      card.setAttribute("aria-label", feature.label);
      const title = element("h4", feature.label),
        state = element("p", ""),
        version = element("small", ""),
        error = element("p", ""),
        queued = element("p", ""),
        controls = element("div", "");
      state.className = "module-state";
      version.className = "module-version muted";
      error.className = "module-fault error";
      queued.className = "module-queued";
      controls.className = "module-actions";
      const progress = element("p", "");
      progress.className = "module-progress";
      progress.setAttribute("role", "status");
      progress.setAttribute("aria-live", "polite");
      error.setAttribute("role", "alert");
      card.append(title, state, version, error, queued, progress, controls);
      $("module-list").append(card);
    }
    const module = moduleReport.modules.find((item) => item.id === feature.id),
      command = moduleCommands.find((item) => item.module === feature.id);
    const state = card.querySelector(".module-state");
    state.textContent = module
      ? `${module.state === "running" ? "[x]" : "[ ]"} ${module.state}${module.enabled ? "" : " · disabled"}`
      : "[ ] Not imaged";
    state.className = `module-state ${module?.state === "running" ? "status-imaged" : module?.state === "backoff" ? "error" : "muted"}`;
    card.querySelector(".module-version").textContent = module
      ? `Code version ${module.version.slice(0, 8)} · configuration ${module.revision}`
      : "";
    card.querySelector(".module-fault").textContent = module?.error || moduleReport.commandErrors[feature.id] || "";
    card.querySelector(".module-queued").textContent = command
      ? `${command.action[0].toUpperCase() + command.action.slice(1)} queued · waiting for the Pico.`
      : "";
    const operationKey = `${selected.key}:${feature.id}`,
      operation = moduleOperations.get(operationKey);
    if (operation?.phase === "queued" && !moduleInFlight.has(operationKey)) {
      if (operation.runId) {
        const update = moduleReport.lastUpdate;
        if (update?.id === operation.runId && ["verified", "failed"].includes(update.status)) {
          operation.phase = "done";
          operation.error = update.error || (update.status === "failed" ? "Update failed" : undefined);
        }
      } else if (!command) {
        operation.phase = "done";
        operation.error = moduleReport.commandErrors[feature.id];
      }
    }
    const progress = card.querySelector(".module-progress");
    progress.textContent = operation
      ? `${operation.action[0].toUpperCase() + operation.action.slice(1)} ${operation.phase === "sending" ? "sending…" : operation.phase === "queued" ? "queued · waiting for the Pico." : operation.error ? `failed: ${operation.error}` : "complete."}`
      : "";
    progress.className = `module-progress ${operation?.error ? "error" : ""}`;
    const controls = card.querySelector(".module-actions"),
      actions = module ? [module.enabled ? "stop" : "start", "restart", "configure", "update", "remove"] : ["install"];
    const activeAction = document.activeElement?.closest("button")?.dataset.action;
    const ownedFocus = controls.contains(document.activeElement);
    if (controls.dataset.actions !== actions.join()) {
      controls.dataset.actions = actions.join();
      controls.replaceChildren();
      for (const action of actions) {
        const text = action[0].toUpperCase() + action.slice(1),
          button = element("button", text);
        button.type = "button";
        button.dataset.action = action;
        button.setAttribute("aria-label", `${text} ${feature.label}`);
        if (action === "remove") button.className = "module-remove danger";
        button.addEventListener("click", () => {
          if (action === "configure") {
            if (["fan", "mcp9808"].includes(feature.id) && !desiredWiring()) {
              setText("module-error", "Wait for Pico configuration before editing module settings.");
              return;
            }
            if (moduleEditing === feature.id) return;
            if (moduleEditing !== null) {
              if (!confirm("Discard unsaved module configuration?")) return;
              $("module-list")
                .querySelectorAll(".module-form")
                .forEach((form) => form.remove());
            }
            const current = moduleReport.modules.find((item) => item.id === feature.id);
            const form = moduleForm(current, feature.label);
            if ($("module-error").textContent.startsWith("Wait for Pico configuration")) setText("module-error", "");
            moduleEditing = feature.id;
            card.append(form);
            form.querySelector("input, select")?.focus();
          } else void moduleAction(feature.id, action);
        });
        if (action === "remove") {
          const group = element("div", "");
          group.className = "module-danger-actions";
          group.append(button);
          controls.append(group);
        } else controls.append(button);
      }
      if (ownedFocus)
        (controls.querySelector(`[data-action="${activeAction}"]`) ?? controls.querySelector("button"))?.focus();
    }
    const packageBusy =
      ["queued", "downloading", "booting"].includes(selected.image?.run?.status) &&
      selected.image.run.manifest.module?.id === feature.id;
    for (const button of controls.querySelectorAll("button"))
      button.disabled =
        Boolean(command) ||
        fullBusy ||
        packageBusy ||
        !selected.available ||
        moduleInFlight.has(`${selected.key}:${feature.id}`);
  }
}
