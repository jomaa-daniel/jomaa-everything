import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";

const $ = (id) => document.getElementById(id);
const client = createJsonClient();
const requests = new RequestScope();
const devicesPath = "/api/devices";
const picosPath = "/api/picos";
const configurationPath = (id) => `${devicesPath}/${encodeURIComponent(id)}/configuration`;
const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
let catalog;
let targets = [];
let selected = null;
let wiring = null;
let installed = null;
let busy = false;
let inspecting = false;
let timer = null;
let runId = null;
let activeRunId = null;
let signedIn = false;

function notice(message, error = false) {
  $("notice").textContent = message;
  $("notice").className = error ? "error" : "";
}
function endSession() {
  signedIn = false;
  requests.reset();
  clearTimeout(timer);
  selected = wiring = installed = null;
  targets = [];
  $("wifi-password").value = "";
  $("ssid").value = "";
  $("configuration").hidden = true;
  $("workspace").hidden = true;
  $("login-section").hidden = false;
  $("logout").hidden = true;
  $("refresh").hidden = true;
}
function fail(error) {
  if (error.status === 401 || error.status === 403) endSession();
  notice(error.message, true);
}
function pending(configuration) {
  return (
    configuration &&
    (configuration.appliedRevision !== configuration.revision ||
      JSON.stringify(configuration.reportedWiring) !== JSON.stringify(configuration.wiring))
  );
}
async function refresh() {
  const request = requests.begin("inventory");
  $("refresh").disabled = true;
  try {
    const [network, usb] = await Promise.allSettled([
      client.request(`${devicesPath}/picos`, { signal: request.signal }),
      client.request(picosPath, { signal: request.signal }),
    ]);
    if (!request.isCurrent()) return;
    if (network.status === "rejected") throw network.reason;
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
    if (usb.status === "rejected" && [401, 403].includes(usb.reason.status)) throw usb.reason;
    renderTargets();
    if (selected) {
      const current = targets.find((target) => target.key === selected.key);
      if (current) selected = current;
      else selected = { ...selected, available: false };
      render();
    }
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
  $("device-list").replaceChildren(
    ...targets.map((target) => {
      const button = element("button", "");
      button.type = "button";
      button.disabled = busy;
      button.setAttribute("aria-pressed", String(target.key === selected?.key));
      button.append(
        element("strong", target.name),
        element(
          "span",
          `${target.connection === "usb" ? "USB" : "Wi-Fi"} / ${target.connection === "usb" ? target.mode : target.status}`,
        ),
        element("small", target.ip || target.uniqueId || target.id),
      );
      button.addEventListener("click", () => void choose(target));
      return button;
    }),
  );
}
async function choose(target) {
  if (busy) return;
  const request = requests.begin("selection");
  requests.cancel("poll");
  clearTimeout(timer);
  runId = null;
  selected = target;
  installed = null;
  wiring = structuredClone(catalog.defaults);
  inspecting = true;
  $("wifi-password").value = "";
  $("ssid").value = "";
  $("apply-status").textContent = "";
  renderTargets();
  render();
  try {
    if (target.connection === "wifi") {
      const result = await client.request(configurationPath(target.id), { signal: request.signal });
      if (!request.isCurrent()) return;
      selected = { ...target, configuration: result.configuration };
      if (result.configuration) {
        wiring = structuredClone(result.configuration.wiring);
        $("radio").value = result.configuration.transport;
      }
    } else if (target.mode === "runtime" && target.available && !activeRunId) {
      const state = await client.request(`${picosPath}/${encodeURIComponent(target.id)}/state`, {
        signal: request.signal,
      });
      if (!request.isCurrent()) return;
      installed = state;
      if (installed.wiring) wiring = structuredClone(installed.wiring);
      else {
        wiring.sensor.enabled = installed.features.includes("mcp9808");
        wiring.fan.enabled = installed.features.includes("fan");
      }
      $("wifi-enabled").checked = installed.features.includes("wifi");
      $("reuse-wifi").checked = Boolean(installed.wifi);
      $("ssid").value = installed.wifi?.ssid ?? "";
      $("radio").value = installed.wifi?.transport ?? catalog.defaultWifiTransport;
    } else {
      $("wifi-enabled").checked = true;
      $("reuse-wifi").checked = false;
      $("radio").value = catalog.defaultWifiTransport;
    }
    inspecting = false;
    render();
    if (target.connection === "wifi" && selected.configuration) schedulePoll();
  } catch (error) {
    if (request.isCurrent()) {
      inspecting = false;
      selected = { ...target, available: false };
      render();
      fail(error);
    }
  } finally {
    request.finish();
  }
}
function options(id, pins, value, none = false) {
  const picker = $(id);
  const items = [
    ...(none ? [element("option", "Not connected")] : []),
    ...pins.map((gpio) => {
      const option = element("option", `GP${gpio} / pin ${catalog.header.indexOf(gpio) + 1}`);
      option.value = String(gpio);
      return option;
    }),
  ];
  if (none) items[0].value = "";
  picker.replaceChildren(...items);
  picker.value = value === null ? "" : String(value);
}
function transport() {
  return selected.connection === "wifi"
    ? selected.configuration?.transport
    : $("reuse-wifi").checked && installed?.wifi
      ? installed.wifi.transport
      : $("radio").value;
}
function availablePins() {
  return catalog.header.filter(
    (gpio) => typeof gpio === "number" && (transport() !== "esp8285" || !catalog.reserved.includes(gpio)),
  );
}
function readForm() {
  wiring = {
    sensor: {
      enabled: $("sensor-enabled").checked,
      bus: Number($("sensor-bus").value),
      sda: Number($("sensor-sda").value),
      scl: Number($("sensor-scl").value),
      address: Number($("sensor-address").value),
    },
    fan: {
      enabled: $("fan-enabled").checked,
      pwm: Number($("fan-pwm").value),
      tach: $("fan-tach").value === "" ? null : Number($("fan-tach").value),
    },
  };
  if (wiring.fan.enabled && selected.connection === "usb") $("wifi-enabled").checked = true;
}
function validation() {
  const sensor = wiring.sensor,
    fan = wiring.fan;
  const pins = availablePins();
  if (
    sensor.enabled &&
    (![sensor.sda, sensor.scl].every((p) => pins.includes(p)) ||
      sensor.sda % 2 !== 0 ||
      sensor.scl % 2 !== 1 ||
      [sensor.sda, sensor.scl].some((p) => Math.floor(p / 2) % 2 !== sensor.bus))
  )
    return "Choose SDA and SCL pins on the selected I²C bus.";
  if (fan.enabled && (!pins.includes(fan.pwm) || (fan.tach !== null && !pins.includes(fan.tach))))
    return "Choose PWM and tach pins that are available on this board.";
  const used = [
    ...(sensor.enabled ? [sensor.sda, sensor.scl] : []),
    ...(fan.enabled ? [fan.pwm, ...(fan.tach === null ? [] : [fan.tach])] : []),
  ];
  if (new Set(used).size !== used.length) return "Each connection needs a separate GPIO.";
  return "";
}
function assignments() {
  const result = new Map();
  if (wiring.sensor.enabled) {
    result.set(wiring.sensor.sda, ["sensor", "SDA"]);
    result.set(wiring.sensor.scl, ["sensor", "SCL"]);
  }
  if (wiring.fan.enabled) {
    result.set(wiring.fan.pwm, ["fan", "PWM"]);
    if (wiring.fan.tach !== null) result.set(wiring.fan.tach, ["fan", "TACH"]);
  }
  return result;
}
function compatible(gpio) {
  const signal = $("signal").value;
  if (signal === "sda" || signal === "scl")
    return gpio % 2 === (signal === "sda" ? 0 : 1) && Math.floor(gpio / 2) % 2 === wiring.sensor.bus;
  return true;
}
function renderDiagram() {
  const used = assignments(),
    pins = availablePins(),
    signal = $("signal").value;
  const selectedPin = ["sda", "scl"].includes(signal) ? wiring.sensor[signal] : wiring.fan[signal];
  for (const [bank, numbers] of [
    ["left-pins", Array.from({ length: 20 }, (_, i) => i + 1)],
    ["right-pins", Array.from({ length: 20 }, (_, i) => 40 - i)],
  ]) {
    $(bank).replaceChildren(
      ...numbers.map((number) => {
        const gpio = catalog.header[number - 1],
          assignment = used.get(gpio),
          free = typeof gpio === "number" && pins.includes(gpio);
        const button = element("button", "");
        button.type = "button";
        const label = typeof gpio === "number" ? `GP${gpio}` : gpio;
        const text = assignment?.[1] ?? (typeof gpio === "number" && !free ? "RADIO" : "");
        button.append(element("span", `${label}${text ? ` ${text}` : ""}`), element("small", String(number)));
        button.lastChild.className = "pin-number";
        button.dataset.gpio = String(gpio);
        button.dataset.wire = assignment?.[0] ?? "";
        button.setAttribute("aria-label", `Pin ${number}, ${label}${text ? `, ${text}` : ""}`);
        button.setAttribute("aria-pressed", String(typeof gpio === "number" && gpio === selectedPin));
        button.disabled = !free || !compatible(gpio) || busy || inspecting;
        button.addEventListener("click", () => {
          if (["sda", "scl"].includes(signal)) {
            wiring.sensor[signal] = gpio;
            wiring.sensor.enabled = true;
          } else {
            wiring.fan[signal] = gpio;
            wiring.fan.enabled = true;
            if (selected.connection === "usb") $("wifi-enabled").checked = true;
          }
          render();
          document.querySelector(`#${bank} [data-gpio="${gpio}"]`)?.focus();
        });
        return button;
      }),
    );
  }
  const svg = $("wire-traces");
  svg.replaceChildren();
  for (const [gpio, [kind]] of used) {
    const physical = catalog.header.indexOf(gpio) + 1,
      left = physical <= 20,
      row = left ? physical - 1 : 40 - physical;
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute(
      "d",
      `M${left ? 0 : 100} ${row * 40 + 20} H${kind === "sensor" ? 30 : 70} V${kind === "sensor" ? 300 : 580} H50`,
    );
    path.setAttribute("class", `${kind}-wire`);
    svg.append(path);
  }
}
function render() {
  if (!selected || !wiring) return;
  $("configuration").hidden = false;
  $("selected-device").textContent = `${selected.name} / ${selected.ip || selected.uniqueId || selected.id}`;
  $("connection-kind").textContent = selected.connection === "usb" ? "USB" : "Wi-Fi";
  $("selection-status").textContent = inspecting
    ? "Reading installed settings…"
    : !selected.available
      ? "This Pico is unavailable. Refresh after it reconnects."
      : selected.connection === "wifi" && !selected.configuration
        ? "Install the current imaging firmware over USB to enable Wi-Fi configuration."
        : "";
  const { sensor, fan } = wiring;
  $("sensor-enabled").checked = sensor.enabled;
  $("fan-enabled").checked = fan.enabled;
  $("sensor-bus").value = String(sensor.bus);
  $("sensor-address").replaceChildren(
    ...Array.from({ length: 8 }, (_, i) => {
      const option = element("option", `0x${(0x18 + i).toString(16)}`);
      option.value = String(0x18 + i);
      return option;
    }),
  );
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
  $("usb-network").hidden = selected.connection !== "usb";
  $("saved-wifi-label").hidden = !installed?.wifi;
  $("network-fields").hidden = !$("wifi-enabled").checked || ($("reuse-wifi").checked && Boolean(installed?.wifi));
  $("ssid").required = selected.connection === "usb" && !$("network-fields").hidden;
  $("wiring-error").textContent = validation();
  $("wiring-fields").disabled =
    busy || inspecting || !selected.available || (selected.connection === "wifi" && !selected.configuration);
  $("save").disabled = Boolean(validation()) || (selected.connection === "usb" && Boolean(activeRunId));
  $("save").textContent = busy ? "Saving…" : selected.connection === "usb" ? "Flash configuration" : "Apply wiring";
  $("save-description").textContent =
    selected.connection === "usb"
      ? activeRunId
        ? "Another USB imaging run is active. Wait for it to finish."
        : "Flash the selected USB Pico with these connections. This erases its files."
      : "Send these connections to the Pico. It saves them and restarts on its next configuration poll.";
  const configuration = selected.configuration;
  $("temperature-reading").textContent =
    configuration?.sensorError ||
    (configuration?.celsius != null ? `${configuration.celsius.toFixed(2)} °C / reported by MCP9808` : "");
  renderDiagram();
}
function schedulePoll() {
  clearTimeout(timer);
  timer = setTimeout(() => void poll(), catalog.pollMilliseconds);
}
async function poll() {
  if (!signedIn || !selected) return;
  const request = requests.begin("poll"),
    targetKey = selected.key;
  try {
    if (runId) {
      const { run } = await client.request(`${picosPath}/runs/${encodeURIComponent(runId)}`, {
        signal: request.signal,
      });
      if (!request.isCurrent() || targetKey !== selected?.key) return;
      $("apply-status").textContent =
        `${run.status === "passed" ? "Image verified" : run.status === "failed" ? "Imaging failed" : "Imaging in progress"}: ${run.message}`;
      if (["passed", "failed"].includes(run.status)) {
        runId = null;
        activeRunId = null;
        busy = false;
        renderTargets();
        render();
        await refresh();
        return;
      }
    } else if (selected.connection === "wifi") {
      const { configuration } = await client.request(configurationPath(selected.id), { signal: request.signal });
      if (!request.isCurrent() || targetKey !== selected?.key) return;
      selected = { ...selected, configuration };
      $("apply-status").textContent = pending(configuration)
        ? `Revision ${configuration.revision} queued / waiting for the Pico to restart and report its wiring.`
        : configuration
          ? `Revision ${configuration.revision} applied / wiring reported by the Pico.`
          : "";
      render();
    }
    schedulePoll();
  } catch (error) {
    if (request.isCurrent()) {
      if ([401, 403].includes(error.status)) fail(error);
      else {
        $("apply-status").textContent = `${error.message}. Retrying…`;
        schedulePoll();
      }
    }
  } finally {
    request.finish();
  }
}
$("wiring-form").addEventListener("change", (event) => {
  if (!wiring || busy || inspecting) return;
  if (event.target.id === "sensor-bus") {
    wiring.sensor.bus = Number($("sensor-bus").value);
    const pins = availablePins();
    wiring.sensor.sda = pins.find((p) => p % 2 === 0 && Math.floor(p / 2) % 2 === wiring.sensor.bus);
    wiring.sensor.scl = pins.find((p) => p % 2 === 1 && Math.floor(p / 2) % 2 === wiring.sensor.bus);
  } else if (["radio", "reuse-wifi", "wifi-enabled", "signal"].includes(event.target.id)) {
    /* These controls do not change wiring. */
  } else readForm();
  render();
});
$("wiring-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || inspecting || !selected?.available || validation()) return;
  if (
    selected.connection === "usb" &&
    !confirm(`Flash ${selected.name} with these connections? This erases every file on this Pico.`)
  )
    return;
  const request = requests.begin("save");
  const targetKey = selected.key;
  busy = true;
  renderTargets();
  render();
  try {
    if (selected.connection === "wifi") {
      const result = await client.request(configurationPath(selected.id), {
        method: "PUT",
        body: wiring,
        signal: request.signal,
      });
      if (!request.isCurrent() || targetKey !== selected?.key) return;
      selected = { ...selected, configuration: result.configuration };
      $("apply-status").textContent = `Revision ${result.configuration.revision} queued / waiting for the Pico.`;
    } else {
      let features = (installed?.features ?? []).filter(
        (id) => !["mcp9808", "fan", "wifi", "health", "i2c"].includes(id),
      );
      if (wiring.sensor.enabled) features.push("mcp9808");
      if (wiring.fan.enabled) features.push("fan");
      let wifi = null;
      if ($("wifi-enabled").checked) {
        features.push("wifi", "health");
        wifi =
          $("reuse-wifi").checked && installed?.wifi
            ? { ...installed.wifi, password: null }
            : { ssid: $("ssid").value, password: $("wifi-password").value, transport: $("radio").value };
      }
      features = [...new Set(features)];
      const { run } = await client.request(`${picosPath}/${encodeURIComponent(selected.id)}/flash`, {
        method: "POST",
        body: { features, wifi, wiring },
        signal: request.signal,
      });
      if (!request.isCurrent() || targetKey !== selected?.key) return;
      runId = run.id;
      activeRunId = run.id;
      $("apply-status").textContent = `Imaging in progress: ${run.message}`;
    }
    schedulePoll();
  } catch (error) {
    if (request.isCurrent()) {
      $("apply-status").textContent = error.message;
      if ([401, 403].includes(error.status)) fail(error);
    }
  } finally {
    $("wifi-password").value = "";
    if (request.isCurrent()) {
      busy = Boolean(runId);
      renderTargets();
      render();
    }
    request.finish();
  }
});
$("refresh").addEventListener("click", () => void refresh());
$("logout").addEventListener("click", async () => {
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
      body: { username: $("username").value, password: $("password").value },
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
