import { nodeURL, refreshNodePicker } from "/home/nodes.js";
import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import config from "/lights/config.mjs";
import {
  describeSelection,
  deviceStatus,
  HUB_TIMEOUT,
  HUB_UNREACHABLE,
  LightsController,
  powerCommand,
  selectedDevices,
  summarize,
} from "/lights/controller.mjs";
import { createLightsGateway } from "/lights/hub-gateway.mjs";

const $ = (id) => document.getElementById(id);

const TEMPERATURE_STOPS = [
  [0, [255, 150, 70]],
  [50, [255, 222, 186]],
  [100, [222, 234, 255]],
];
const CUSTOM_COLORS_KEY = "device-panel.custom-colors";
const DEFAULT_CUSTOM_COLORS = { "custom-1": "#007aff", "custom-2": "#af52de" };
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
/** Length of the vibration a button press gives where vibration is supported. */
const HAPTIC_MS = 10;

/** Colors offered for the custom swatches: vivid hues, then softer tints. */
const PALETTE = [
  "#ff0000",
  "#ff6b2c",
  "#ff8000",
  "#ffcc00",
  "#c7e600",
  "#34c759",
  "#00c7a3",
  "#32ade6",
  "#007aff",
  "#5856d6",
  "#af52de",
  "#ff2d92",
  "#ff8a80",
  "#ffab80",
  "#ffc680",
  "#ffe680",
  "#e3f280",
  "#8fe0a4",
  "#80e3d1",
  "#99d6f2",
  "#80bcff",
  "#aaa9eb",
  "#d7a8ee",
  "#ff96c8",
];

const controller = new LightsController({
  gateway: createLightsGateway({
    client: createJsonClient({ route: nodeURL }),
    requestTimeoutSeconds: config.requestTimeoutSeconds,
    refreshPicker: (options) => refreshNodePicker(["lights"], options),
  }),
  requests: new RequestScope(),
});

let app = controller.state;
const view = {
  tabs: [],
  statusOpen: false,
  customColors: loadCustomColors(),
  editing: null,
};

const nameOf = (id) => app.targets.get(id)?.name ?? id;

function reasonText(reason) {
  if (/HTTP (401|403)/.test(reason)) return "access refused";
  if (/HTTP 429/.test(reason)) return "too many requests, try again shortly";
  if (reason === HUB_TIMEOUT) return "the hub took too long";
  if (reason === HUB_UNREACHABLE) return "can't reach the hub";
  return "not responding";
}
function announce(text) {
  $("announcer").textContent = text;
}
// Colors

function interpolate(value) {
  const index = value >= 50 ? 1 : 0;
  const [start, from] = TEMPERATURE_STOPS[index];
  const [end, to] = TEMPERATURE_STOPS[index + 1];
  const t = (value - start) / (end - start);
  return from.map((channel, i) => Math.round(channel + (to[i] - channel) * t));
}

const rgb = (channels) => `rgb(${channels.join(" ")})`;

/** A dim-to-bright gradient in one hue, for the brightness track. */
function brightnessGradient(channels) {
  const dim = channels.map((channel) => Math.round(channel * 0.25));
  const bright = channels.map((channel) =>
    Math.round(channel + (255 - channel) * 0.75),
  );
  return `linear-gradient(to right, ${rgb(dim)}, ${rgb(channels)} 55%, ${rgb(bright)})`;
}

const hexChannels = (hex) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** True when dark text reads better than white on the color. */
function isLight(channels) {
  const [r, g, b] = channels.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18;
}

function temperatureWord(value) {
  if (value < 35) return "Warm";
  if (value > 65) return "Cool";
  return "Neutral";
}

function loadCustomColors() {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(CUSTOM_COLORS_KEY) ?? "null");
  } catch {
    stored = null;
  }
  return Object.fromEntries(
    Object.entries(DEFAULT_CUSTOM_COLORS).map(([id, color]) => [
      id,
      stored !== null &&
      typeof stored[id] === "string" &&
      HEX_COLOR.test(stored[id])
        ? stored[id]
        : color,
    ]),
  );
}

function saveCustomColors() {
  try {
    localStorage.setItem(CUSTOM_COLORS_KEY, JSON.stringify(view.customColors));
  } catch {
    announce("This browser couldn't save the custom color.");
  }
}

const swatchColor = (button) =>
  button.dataset.color ?? view.customColors[button.dataset.custom];

function paintSwatches() {
  document.querySelectorAll(".swatch").forEach((button) => {
    button.style.setProperty("--swatch", swatchColor(button));
  });
}
// Rendering

/** Builds the room selector: one entry per room, or one per device without rooms. */
function buildTabs() {
  const targets = [...app.targets.values()];
  const rooms = targets.filter((target) => target.kind === "room");
  const tabs = (rooms.length ? rooms : targets).map((target) => ({
    key: target.id,
    name: target.name,
    ids: [target.id],
  }));
  if (JSON.stringify(tabs) === JSON.stringify(view.tabs)) return;
  view.tabs = tabs;
  $("tab-list").replaceChildren(
    ...tabs.map((tab) => {
      const button = document.createElement("button");
      button.className = "room-btn";
      button.dataset.tab = tab.key;
      button.textContent = tab.name;
      return button;
    }),
  );
}

const sameIds = (a, b) =>
  a.length === b.length && a.every((id) => b.includes(id));

function render() {
  const signedIn = app.authentication === "signedIn";
  $("connecting").hidden = app.authentication !== "checking";
  $("node-picker").hidden = !signedIn;
  $("login-section").hidden = signedIn || app.authentication === "checking";
  $("controller").hidden = !signedIn;
  $("tabs").hidden = !signedIn || view.tabs.length < 2;
  renderLogin();
  if (!signedIn) return;
  const chosen = describeSelection(app);
  const summary = summarize(app);
  renderTabs();
  renderPower(chosen, summary);
  renderDevices();
  renderSettings(chosen, summary);
}

function renderLogin() {
  $("login-message").textContent = app.loginMessage.text;
  $("login-message").hidden = !app.loginMessage.text;
  $("login-message").classList.toggle("error", app.loginMessage.error);
  $("reconnect").hidden = !app.reconnect;
  $("login-form").querySelector("button[type=submit]").disabled =
    app.authentication === "signingIn";
}

function renderTabs() {
  $("tab-list")
    .querySelectorAll(".room-btn")
    .forEach((button) => {
      const tab = view.tabs.find((item) => item.key === button.dataset.tab);
      if (tab && sameIds(tab.ids, app.selected))
        button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    });
}

/** Text for what the controls can't show on their own, or "". */
function powerState(chosen, summary) {
  if (!app.targetsLoaded || (app.loading && app.devices === null))
    return "Loading…";
  if (!app.targets.size) return "No lights yet";
  if (!chosen) return "No room selected";
  if (!summary.total) return "Not responding";
  const notes = [];
  if (summary.on && summary.on < summary.total)
    notes.push(`${summary.on} of ${summary.total} on`);
  if (app.stale) notes.push("last known");
  return notes.join(" · ");
}

function renderPower(chosen, summary) {
  const power = $("power-toggle");
  const tab = view.tabs.find((item) => sameIds(item.ids, app.selected));
  $("target-title").textContent = chosen
    ? (tab?.name ?? chosen.name)
    : "Lights";
  $("target-description").textContent = !chosen
    ? ""
    : `${chosen.deviceCount} ${chosen.deviceCount === 1 ? "device" : "devices"}`;
  $("power-state").textContent = powerState(chosen, summary);

  const on = summary.on > 0;
  const partial = on && summary.on < summary.total;
  power.setAttribute("aria-checked", String(on));
  power.classList.toggle("on", on);
  power.classList.toggle("busy", app.busy || app.loading);

  const glow = app.color
    ? hexChannels(app.color)
    : interpolate(summary.temperature.value ?? 50);
  const brightness = summary.brightness.value ?? 100;
  power.style.setProperty("--glow", rgb(glow));
  power.style.setProperty("--glow-ink", isLight(glow) ? "#1d1405" : "#fff");
  // The brightness track is a dim-to-bright scale of the light's own color.
  $("brightness-wrap").style.setProperty("--track", brightnessGradient(glow));
  power.style.setProperty(
    "--level",
    String((0.35 + 0.65 * (brightness / 100)) * (partial ? 0.5 : 1)),
  );
}

const STATUS_TEXT = {
  on: "on",
  off: "off",
  offline: "not answering",
  pending: "updating",
  unknown: "unknown",
};

function renderDevices() {
  const ids = selectedDevices(app);
  const dots = $("device-dots");
  dots.replaceChildren(
    ...ids.map((id) => {
      const status = deviceStatus(app, id);
      const dot = document.createElement("span");
      dot.className = `dot ${status}`;
      dot.title = `${nameOf(id)}: ${app.failed[id] ?? STATUS_TEXT[status]}`;
      return dot;
    }),
  );
  dots.setAttribute(
    "aria-label",
    ids
      .map((id) => `${nameOf(id)} ${STATUS_TEXT[deviceStatus(app, id)]}`)
      .join(", "),
  );
  dots.hidden = !ids.length;

  const toggle = $("status-toggle");
  const open = view.statusOpen && ids.length > 0;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.disabled = !ids.length;
  $("controller").classList.toggle("status-open", open);
  const offline = ids.filter((id) => deviceStatus(app, id) === "offline");
  const problems = $("device-problems");
  problems.replaceChildren(
    ...(offline.length
      ? offline
          .sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
          .map((id) => {
            const item = document.createElement("li");
            item.title = app.failed[id];
            const dot = document.createElement("span");
            dot.className = "dot offline";
            const name = document.createElement("span");
            name.className = "problem-name";
            name.textContent = nameOf(id);
            const reason = document.createElement("span");
            reason.className = "problem-reason";
            reason.textContent = reasonText(app.failed[id]);
            item.append(dot, name, reason);
            return item;
          })
      : [
          Object.assign(document.createElement("li"), {
            className: "problem-none",
            textContent:
              ids.length === 1
                ? "The device is answering."
                : `All ${ids.length} devices are answering.`,
          }),
        ]),
  );
  problems.hidden = !open;
}

function renderSettings(chosen, summary) {
  $("controls").classList.toggle("disabled", !chosen);
  $("controls").classList.toggle("off", summary.total > 0 && !summary.on);
  document
    .querySelectorAll("#controls button")
    .forEach((button) => (button.disabled = !chosen));
  for (const [id, feature] of [
    ["brightness-setting", "brightness"],
    ["temperature-setting", "colorTemperature"],
    ["color-setting", "color"],
  ]) {
    $(id).hidden = chosen
      ? !chosen.features[feature]
      : ![...app.targets.values()].some((target) => target.features[feature]);
  }

  const brightness = summary.brightness;
  const brightnessSlider = $("brightness");
  brightnessSlider.disabled = !chosen || brightness.value === null;
  brightnessSlider.value = String(brightness.value ?? 100);
  $("brightness-value").textContent =
    brightness.value === null
      ? ""
      : brightness.mixed
        ? "Mixed"
        : `${brightness.value}%`;
  showBrightness(brightness.value, brightness.mixed);

  const temperature = summary.temperature;
  const slider = $("temperature");
  slider.disabled = !chosen || temperature.value === null;
  slider.value = String(temperature.value ?? 50);
  $("temperature-setting").classList.toggle("inactive", app.color !== null);
  $("temperature-value").textContent =
    app.color !== null
      ? "Color set"
      : temperature.value === null
        ? ""
        : temperatureWord(temperature.value);
  showTemperature(temperature.value);

  const swatchKey = (button) =>
    button.dataset.custom
      ? `custom:${button.dataset.custom}`
      : `color:${button.dataset.color}`;
  document.querySelectorAll(".swatch").forEach((button) => {
    button.setAttribute(
      "aria-pressed",
      String(
        app.swatch !== null
          ? app.swatch === swatchKey(button)
          : app.color === swatchColor(button),
      ),
    );
  });
  const selectedSwatch = [...document.querySelectorAll(".swatch")].find(
    (button) =>
      app.swatch !== null
        ? app.swatch === swatchKey(button)
        : app.color === swatchColor(button),
  );
  $("color-value").textContent = selectedSwatch
    ? (selectedSwatch.getAttribute("aria-label") ?? "")
    : app.color
      ? app.color
      : chosen
        ? "White"
        : "";
}

function showBrightness(value, mixed = false) {
  $("brightness-wrap").style.setProperty("--pct", `${value ?? 100}%`);
  $("brightness").setAttribute(
    "aria-valuetext",
    value === null ? "Unknown" : mixed ? "Mixed" : `${value}%`,
  );
}

function showTemperature(value) {
  $("temperature-wrap").style.setProperty("--pct", `${value ?? 50}%`);
  $("temperature").setAttribute(
    "aria-valuetext",
    value === null ? "Unknown" : temperatureWord(value),
  );
}

function editCustom(id) {
  view.editing = id;
  $("custom-title").textContent = document
    .querySelector(`[data-custom="${id}"]`)
    .getAttribute("aria-label");
  $("color-grid")
    .querySelectorAll("[data-pick]")
    .forEach((button) => {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.pick === view.customColors[id]),
      );
    });
  $("color-dialog").showModal();
  (
    $("color-grid").querySelector('[aria-pressed="true"]') ??
    $("color-grid").querySelector("[data-pick]")
  ).focus();
}

function buildColorGrid() {
  $("color-grid").replaceChildren(
    ...PALETTE.map((color) => {
      const button = document.createElement("button");
      button.className = "pick";
      button.dataset.pick = color;
      button.setAttribute("aria-label", color);
      button.setAttribute("aria-pressed", "false");
      button.style.setProperty("--swatch", color);
      return button;
    }),
  );
}

// Events

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = $("username").value.trim();
  const signedIn = await controller.signIn({
    password: $("password").value,
    ...(username ? { username } : {}),
  });
  if (signedIn) {
    $("power-toggle").focus();
  } else {
    $("password").focus();
  }
});

$("reconnect").addEventListener("click", () => controller.refresh());

$("tab-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-tab]");
  const tab = view.tabs.find((item) => item.key === button?.dataset.tab);
  if (tab && !sameIds(tab.ids, app.selected)) controller.select(tab.ids);
});

/**
 * A light tap of haptic feedback. Browsers with the Vibration API vibrate
 * briefly. Safari on iOS ticks when a switch control toggles, so a hidden
 * switch is created, toggled and removed on every tap.
 */
function haptic() {
  if (typeof navigator.vibrate === "function") navigator.vibrate(HAPTIC_MS);
  const label = document.createElement("label");
  label.setAttribute("aria-hidden", "true");
  label.style.display = "none";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("switch", "");
  label.append(input);
  document.head.append(label);
  label.click();
  label.remove();
}

document.addEventListener("click", (event) => {
  const button =
    event.target instanceof Element ? event.target.closest("button") : null;
  if (button && !button.disabled) haptic();
});

$("power-toggle").addEventListener("click", () =>
  controller.command(powerCommand(app)),
);

$("status-toggle").addEventListener("click", () => {
  view.statusOpen = !view.statusOpen;
  render();
});

$("brightness").addEventListener("input", () => {
  showBrightness(Number($("brightness").value));
  $("brightness-value").textContent = `${$("brightness").value}%`;
});
$("brightness").addEventListener("change", () =>
  controller.command({ on: true, brightness: Number($("brightness").value) }),
);

$("temperature").addEventListener("input", () => {
  $("temperature-setting").classList.remove("inactive");
  $("temperature-value").textContent = temperatureWord(
    Number($("temperature").value),
  );
  showTemperature(Number($("temperature").value));
  if (app.color === null)
    $("brightness-wrap").style.setProperty(
      "--track",
      brightnessGradient(interpolate(Number($("temperature").value))),
    );
});
$("temperature").addEventListener("change", () =>
  controller.command({
    on: true,
    colorTemperaturePct: Number($("temperature").value),
  }),
);

document.querySelectorAll(".swatch").forEach((button) => {
  button.addEventListener("click", () => {
    const swatch = button.dataset.custom
      ? `custom:${button.dataset.custom}`
      : `color:${button.dataset.color}`;
    controller.command({ on: true, color: swatchColor(button) }, { swatch });
  });
});

document.querySelectorAll("[data-edit]").forEach((button) => {
  button.addEventListener("click", () => editCustom(button.dataset.edit));
});

$("cancel-color").addEventListener("click", () => $("color-dialog").close());

$("color-grid").addEventListener("click", (event) => {
  const button = event.target.closest("[data-pick]");
  const id = view.editing;
  if (!button || id === null) return;
  const color = button.dataset.pick;
  view.customColors = { ...view.customColors, [id]: color };
  saveCustomColors();
  paintSwatches();
  $("color-dialog").close();
  controller.command({ on: true, color }, { swatch: `custom:${id}` });
});

$("color-dialog").addEventListener("close", () => {
  view.editing = null;
});

const canRefreshQuietly = () =>
  document.visibilityState === "visible" &&
  app.authentication === "signedIn" &&
  !app.busy &&
  !app.loading &&
  !app.pending.size &&
  !$("color-dialog").open;

document.addEventListener("visibilitychange", () => {
  if (canRefreshQuietly()) controller.refresh(true);
});
setInterval(() => {
  if (canRefreshQuietly()) controller.refresh(true);
}, config.refreshSeconds * 1000);

$("temperature-wrap").style.setProperty(
  "--track",
  `linear-gradient(to right, ${TEMPERATURE_STOPS.map(([stop, channels]) => `${rgb(channels)} ${stop}%`).join(", ")})`,
);
buildColorGrid();
paintSwatches();
controller.subscribe((snapshot) => {
  const previous = app;
  app = snapshot;
  if (
    previous.authentication === "signingIn" &&
    app.authentication === "signedIn"
  )
    $("password").value = "";
  if (app.session !== previous.session) {
    $("node-picker").replaceChildren();
    $("color-dialog").close();
    view.statusOpen = false;
  }
  if (app.targets !== previous.targets) buildTabs();
  if (app.announcement !== previous.announcement) announce(app.announcement);
  render();
  if (
    app.authentication === "signedOut" &&
    app.session !== previous.session &&
    (previous.authentication === "signedIn" || app.loginMessage.error)
  )
    $("password").focus();
});
render();
controller.refresh();
