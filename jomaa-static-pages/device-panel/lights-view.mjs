import { renderDevices } from "./device-status.mjs";
import {
  PALETTE,
  CustomSwatches,
  colors,
  temperatureGradient,
  temperatureWord,
} from "./palette.mjs";
import {
  Access,
  describeSelection,
  summarize,
  roomTabs,
} from "/lights/controller.mjs";

const $ = (id) => document.getElementById(id);
function announce(text) {
  $("announcer").textContent = text;
}
function track(node, gradient) {
  node.style.setProperty("--track", gradient);
}

class Rooms {
  #records = [];
  #inventory;
  constructor(controller) {
    this.select = (ids) => controller.select(ids);
  }
  #tab(tab) {
    const button = document.createElement("button");
    button.className = "room-btn";
    button.textContent = tab.name;
    button.dataset.tab = tab.key;
    button.onclick = () => this.select(tab.ids);
    return { tab, button };
  }
  render({ targets, selected, authentication }) {
    if (targets !== this.#inventory) {
      this.#inventory = targets;
      const tabs = roomTabs(targets);
      const unchanged =
        tabs.length === this.#records.length &&
        tabs.every(({ key, name }, i) => {
          const old = this.#records[i].tab;
          return old.key === key && old.name === name;
        });
      if (!unchanged) {
        this.#records = tabs.map((tab) => this.#tab(tab));
        $("tab-list").replaceChildren(
          ...this.#records.map((entry) => entry.button),
        );
      }
    }
    $("tabs").hidden =
      authentication !== Access.signedIn || this.#records.length < 2;
    let current;
    for (const { tab, button } of this.#records) {
      if (
        selected.length === tab.ids.length &&
        selected.every((id) => tab.ids.includes(id))
      ) {
        button.setAttribute("aria-current", "true");
        current = tab;
      } else button.removeAttribute("aria-current");
    }
    return current;
  }
}

class Swatches {
  #colors = new CustomSwatches();
  #buttons = Array.from(document.querySelectorAll(".swatch"));
  #dialog = $("color-dialog");
  #editing = null;
  #choices = new Map();
  constructor(controller) {
    this.choose = (swatch) =>
      controller.command(
        { on: true, color: this.#colors.color(swatch) },
        { swatch },
      );
    const bySlot = new Map();
    for (const button of this.#buttons) {
      this.#paint(button);
      button.onclick = () => this.choose(button);
      if (button.dataset.custom) bySlot.set(button.dataset.custom, button);
    }
    for (const button of document.querySelectorAll("[data-edit]")) {
      const swatch = bySlot.get(button.dataset.edit);
      button.onclick = () => this.#edit(swatch);
    }
    for (const color of PALETTE) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.pick = color;
      button.className = "pick";
      button.style.setProperty("--swatch", color);
      button.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-label", color);
      button.onclick = () => this.#save(color);
      this.#choices.set(color, button);
    }
    $("color-grid").replaceChildren(...this.#choices.values());
    $("cancel-color").onclick = () => this.dismiss();
  }
  get open() {
    return this.#dialog.open;
  }
  #paint(button) {
    button.style.setProperty("--swatch", this.#colors.color(button));
  }
  dismiss() {
    this.#editing = null;
    this.#dialog.close();
  }
  #save(color) {
    const swatch = this.#editing;
    if (!swatch || !this.open) return;
    this.#colors.set(swatch, color, announce);
    this.#paint(swatch);
    this.dismiss();
    this.choose(swatch);
  }
  #edit(swatch) {
    this.#editing = swatch;
    $("custom-title").textContent = swatch.getAttribute("aria-label");
    const current = this.#colors.color(swatch);
    for (const [color, button] of this.#choices)
      button.setAttribute("aria-pressed", String(color === current));
    this.#dialog.showModal();
    const focus =
      this.#choices.get(current) ?? this.#choices.values().next().value;
    focus.focus();
  }
  render({ color, swatch }, chosen) {
    let name;
    for (const button of this.#buttons) {
      const selected =
        swatch !== null
          ? button === swatch
          : this.#colors.color(button) === color;
      if (selected) name ??= button.getAttribute("aria-label");
      button.setAttribute("aria-pressed", String(selected));
    }
    $("color-value").textContent = name ?? color ?? (chosen ? "White" : "");
  }
}

class Slider {
  constructor(input, wrap, output, fallback, describe, commit) {
    this.input = input;
    this.wrap = wrap;
    this.output = output;
    this.fallback = fallback;
    this.describe = describe;
    input.oninput = () => this.paint(input.valueAsNumber);
    input.onchange = () => commit(input.valueAsNumber);
  }
  paint(value, mixed = false, caption) {
    this.wrap.style.setProperty("--pct", (value ?? this.fallback) + "%");
    const text = value === null ? "" : this.describe(value, mixed);
    this.output.textContent = caption ?? text;
    this.input.setAttribute("aria-valuetext", text || "Unknown");
  }
  render(available, { value, mixed }, override) {
    this.input.value = value ?? this.fallback;
    this.input.disabled = !available || value === null;
    this.paint(value, mixed, override);
  }
}

class Settings {
  #brightness;
  #temperature;
  #buttons = document.querySelectorAll("#controls button");
  #colored = false;
  constructor(controller, labels) {
    this.#brightness = new Slider(
      $("brightness"),
      $("brightness-wrap"),
      $("brightness-value"),
      100,
      (value, mixed) => (mixed ? labels.mixed : value + "%"),
      (brightness) => controller.command({ on: true, brightness }),
    );
    this.#temperature = new Slider(
      $("temperature"),
      $("temperature-wrap"),
      $("temperature-value"),
      50,
      temperatureWord,
      (colorTemperaturePct) =>
        controller.command({ on: true, colorTemperaturePct }),
    );
    track(this.#temperature.wrap, temperatureGradient);
    this.#temperature.input.addEventListener("input", () => {
      $("temperature-setting").classList.remove("inactive");
      if (!this.#colored)
        track(
          this.#brightness.wrap,
          colors(null, this.#temperature.input.valueAsNumber).gradient,
        );
    });
  }
  render(app, chosen, summary, glow) {
    const enabled = !!chosen;
    const available = chosen ? [chosen] : Array.from(app.targets.values());
    const controls = $("controls");
    controls.classList.toggle("off", !!summary.total && !summary.on);
    controls.classList.toggle("disabled", !enabled);
    for (const control of this.#buttons) control.disabled = !enabled;
    $("color-setting").hidden = !available.some((t) => t.features.color);
    $("brightness-setting").hidden = !available.some(
      (t) => t.features.brightness,
    );
    $("temperature-setting").hidden = !available.some(
      (t) => t.features.colorTemperature,
    );
    this.#colored = app.color !== null;
    $("temperature-setting").classList.toggle("inactive", this.#colored);
    this.#brightness.render(enabled, summary.brightness);
    this.#temperature.render(
      enabled,
      summary.temperature,
      this.#colored ? "Color set" : undefined,
    );
    track(this.#brightness.wrap, glow.gradient);
  }
}

function powerNote(app, selection, summary) {
  if (!app.targetsLoaded || (!app.devices && app.loading)) return "Loading…";
  if (!app.targets.size) return "No lights yet";
  if (!selection) return "No room selected";
  const { total, on } = summary;
  if (total === 0) return "Not responding";
  return [
    on > 0 && on < selection.deviceCount
      ? on + " of " + selection.deviceCount + " on"
      : "",
    app.stale ? "last known" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function renderPower(state, selection, summary, tab, glow) {
  const count = selection?.deviceCount;
  $("target-title").textContent = tab?.name ?? selection?.name ?? "Lights";
  $("target-description").textContent = selection
    ? count + (count === 1 ? " device" : " devices")
    : "";
  $("power-state").textContent = powerNote(state, selection, summary);
  const control = $("power-toggle");
  const active = summary.on > 0;
  const opacity = active && summary.on < count ? 0.5 : 1;
  const filled = (summary.brightness.value ?? 100) / 100;
  control.classList.toggle("on", active);
  control.classList.toggle("busy", state.busy || state.loading);
  control.setAttribute("aria-checked", String(active));
  control.style.setProperty("--glow", glow.glow);
  control.style.setProperty("--glow-ink", glow.ink);
  control.style.setProperty(
    "--level",
    String(opacity * (0.35 + 0.65 * filled)),
  );
}

function renderSession({ authentication, loginMessage, reconnect }) {
  const checking = authentication === Access.checking,
    signedIn = authentication === Access.signedIn;
  $("connecting").hidden = !checking;
  $("login-section").hidden = checking || signedIn;
  $("node-picker").hidden = $("controller").hidden = !signedIn;
  const notice = $("login-message");
  notice.hidden = !loginMessage.text;
  notice.classList.toggle("error", loginMessage.error);
  notice.textContent = loginMessage.text;
  $("reconnect").hidden = !reconnect;
  $("login-form").querySelector("button[type=submit]").disabled =
    authentication === Access.signingIn;
  return signedIn;
}

export function lightsView(controller, labels) {
  let state = controller.state;
  let expanded = false;
  const rooms = new Rooms(controller);
  const swatches = new Swatches(controller);
  const settings = new Settings(controller, labels);
  const password = $("password");
  function render(next) {
    const previous = state;
    state = next;
    const changed = state.session !== previous.session;
    if (changed) {
      $("node-picker").replaceChildren();
      swatches.dismiss();
      expanded = false;
    }
    if (previous.announcement !== next.announcement)
      announce(next.announcement);
    const tab = rooms.render(state);
    if (!renderSession(state)) {
      if (
        changed &&
        state.authentication === Access.signedOut &&
        (state.loginMessage.error ||
          previous.authentication === Access.signedIn)
      )
        password.focus();
      return;
    }
    if (previous.authentication === Access.signingIn) password.value = "";
    const selection = describeSelection(state),
      summary = summarize(state);
    const glow = colors(state.color, summary.temperature.value ?? 50);
    renderPower(state, selection, summary, tab, glow);
    renderDevices(state, expanded, labels.devices);
    settings.render(state, selection, summary, glow);
    swatches.render(state, selection);
  }
  const power = $("power-toggle");
  $("login-form").onsubmit = async (event) => {
    event.preventDefault();
    const credentials = { password: password.value };
    const name = $("username").value.trim();
    if (name) credentials.username = name;
    const ok = await controller.signIn(credentials);
    (ok ? power : password).focus();
  };
  $("reconnect").onclick = () => controller.refresh();
  power.onclick = () => controller.togglePower();
  $("status-toggle").onclick = () => {
    expanded = !expanded;
    renderDevices(state, expanded, labels.devices);
  };
  controller.subscribe(render);
  return {
    canRefreshQuietly() {
      return (
        !document.hidden &&
        state.authentication === Access.signedIn &&
        !state.loading &&
        !state.busy &&
        !state.pending.size &&
        !swatches.open
      );
    },
  };
}
