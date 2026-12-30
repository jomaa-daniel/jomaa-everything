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

function roomPicker(controller) {
  const list = $("tab-list");
  let buttons = new Map();
  return ({ targets, selected, authentication }) => {
    const next = new Map();
    for (const { key, ids, name } of roomTabs(targets)) {
      let button = buttons.get(key);
      if (!button) {
        button = document.createElement("button");
        button.className = "room-btn";
        button.dataset.tab = key;
        button.onclick = () => controller.select(ids);
      }
      if (name !== button.textContent) button.textContent = name;
      if (selected.length === 1 && selected[0] === key)
        button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      if (list.children[next.size] !== button)
        list.insertBefore(button, list.children[next.size] ?? null);
      next.set(key, button);
    }
    for (const [key, button] of buttons) if (!next.has(key)) button.remove();
    buttons = next;
    $("tabs").hidden = authentication !== Access.signedIn || buttons.size < 2;
  };
}

function bindSwatches(controller) {
  const palette = new CustomSwatches();
  const dialog = $("color-dialog");
  const swatches = document.querySelectorAll(".swatch");
  let editing;
  function paint(button) {
    button.style.setProperty("--swatch", palette.color(button));
  }
  function choose(swatch) {
    return controller.command(
      { on: true, color: palette.color(swatch) },
      { swatch },
    );
  }
  function dismiss() {
    editing = undefined;
    dialog.close();
  }
  const choices = PALETTE.map((color) => {
    const button = Object.assign(document.createElement("button"), {
      type: "button",
      className: "pick",
    });
    button.dataset.pick = color;
    button.style.setProperty("--swatch", color);
    button.setAttribute("aria-label", color);
    button.setAttribute("aria-pressed", "false");
    button.onclick = () => {
      if (!dialog.open || !editing) return;
      const swatch = editing;
      palette.set(swatch, color, announce);
      paint(swatch);
      dismiss();
      choose(swatch);
    };
    return button;
  });
  $("color-grid").replaceChildren(...choices);
  $("cancel-color").onclick = dismiss;
  for (const swatch of swatches) {
    paint(swatch);
    swatch.onclick = () => choose(swatch);
    const edit = swatch.closest(".swatch-cell").querySelector("[data-edit]");
    if (!edit) continue;
    edit.onclick = () => {
      editing = swatch;
      $("custom-title").textContent = swatch.getAttribute("aria-label");
      const index = PALETTE.indexOf(palette.color(swatch));
      choices.forEach((button, i) =>
        button.setAttribute("aria-pressed", String(i === index)),
      );
      dialog.showModal();
      (choices[index] ?? choices[0]).focus();
    };
  }
  function render({ color, swatch }, selection) {
    let name;
    for (const button of swatches) {
      const pressed = swatch
        ? swatch === button
        : palette.color(button) === color;
      button.setAttribute("aria-pressed", String(pressed));
      if (pressed) name ??= button.getAttribute("aria-label");
    }
    $("color-value").textContent = name ?? color ?? (selection ? "White" : "");
  }
  return { render, dismiss };
}

function slider(input, describe, commit) {
  const wrap = $(input.id + "-wrap"),
    label = $(input.id + "-value");
  function paint({ value, mixed }, caption) {
    const text = value === null ? "" : describe(value, mixed);
    wrap.style.setProperty("--pct", (value ?? input.defaultValue) + "%");
    label.textContent = caption ?? text;
    input.setAttribute("aria-valuetext", text || "Unknown");
  }
  input.oninput = () => paint({ value: input.valueAsNumber });
  input.onchange = () => commit(input.valueAsNumber);
  return (enabled, setting, caption) => {
    input.value = setting.value ?? input.defaultValue;
    input.disabled = !enabled || setting.value === null;
    paint(setting, caption);
  };
}

function bindSettings(controller, mixed) {
  const brightness = slider(
    $("brightness"),
    (value, partial) => (partial ? mixed : value + "%"),
    (value) => controller.command({ on: true, brightness: value }),
  );
  const warmth = slider($("temperature"), temperatureWord, (value) =>
    controller.command({ on: true, colorTemperaturePct: value }),
  );
  const controls = $("controls"),
    buttons = controls.querySelectorAll("button");
  track($("temperature-wrap"), temperatureGradient);
  $("temperature").addEventListener("input", (event) => {
    $("temperature-setting").classList.remove("inactive");
    if (controller.state.color === null)
      track(
        $("brightness-wrap"),
        colors(null, event.target.valueAsNumber).gradient,
      );
  });
  return (state, selection, summary, glow) => {
    const available = selection
      ? [selection]
      : Array.from(state.targets.values());
    const enabled = !!selection;
    const colored = state.color !== null;
    controls.classList.toggle("off", summary.total > 0 && !summary.on);
    controls.classList.toggle("disabled", !enabled);
    for (const button of buttons) button.disabled = !enabled;
    $("color-setting").hidden = !available.some((item) => item.features.color);
    $("brightness-setting").hidden = !available.some(
      (item) => item.features.brightness,
    );
    $("temperature-setting").hidden = !available.some(
      (item) => item.features.colorTemperature,
    );
    $("temperature-setting").classList.toggle("inactive", colored);
    brightness(enabled, summary.brightness);
    warmth(enabled, summary.temperature, colored ? "Color set" : undefined);
    track($("brightness-wrap"), glow.gradient);
  };
}

function powerNote(state, selection, { total, on }) {
  if (!state.targetsLoaded || (!state.devices && state.loading))
    return "Loading…";
  if (!state.targets.size) return "No lights yet";
  if (!selection) return "No room selected";
  if (!total) return "Not responding";
  const notes = [];
  if (on > 0 && on < selection.deviceCount)
    notes.push(`${on} of ${selection.deviceCount} on`);
  if (state.stale) notes.push("last known");
  return notes.join(" · ");
}

function renderPower(state, selection, summary, { glow, ink }) {
  const count = selection?.deviceCount;
  const power = $("power-toggle");
  const active = summary.on > 0;
  const partial = active && summary.on < count;
  const level = 0.35 + 0.65 * ((summary.brightness.value ?? 100) / 100);
  power.style.setProperty("--level", String(partial ? level / 2 : level));
  power.style.setProperty("--glow", glow);
  power.style.setProperty("--glow-ink", ink);
  power.setAttribute("aria-checked", String(active));
  power.classList.toggle("busy", state.busy || state.loading);
  power.classList.toggle("on", active);
  $("target-title").textContent = selection?.name ?? "Lights";
  $("target-description").textContent = selection
    ? `${count} device${count === 1 ? "" : "s"}`
    : "";
  $("power-state").textContent = powerNote(state, selection, summary);
}

function renderSession(state) {
  const { authentication, loginMessage } = state;
  const ready = authentication === Access.signedIn;
  $("controller").hidden = $("node-picker").hidden = !ready;
  $("connecting").hidden = authentication !== Access.checking;
  $("login-section").hidden = ready || authentication === Access.checking;
  $("reconnect").hidden = !state.reconnect;
  $("login-form").querySelector("button[type=submit]").disabled =
    authentication === Access.signingIn;
  const notice = $("login-message");
  Object.assign(notice, {
    textContent: loginMessage.text,
    hidden: !loginMessage.text,
  });
  notice.classList.toggle("error", loginMessage.error);
  return ready;
}

export function lightsView(controller, labels) {
  const rooms = roomPicker(controller),
    swatches = bindSwatches(controller),
    settings = bindSettings(controller, labels.mixed);
  const password = $("password"),
    power = $("power-toggle");
  let previous = controller.state;
  let expanded = false;
  $("login-form").onsubmit = async (event) => {
    event.preventDefault();
    const username = $("username").value.trim();
    const credentials = { password: password.value };
    if (username) credentials.username = username;
    const ok = await controller.signIn(credentials);
    (ok ? power : password).focus();
  };
  $("reconnect").onclick = () => controller.refresh();
  power.onclick = () => controller.togglePower();
  $("status-toggle").onclick = () => {
    expanded = !expanded;
    renderDevices(controller.state, expanded, labels.devices);
  };
  controller.subscribe((state) => {
    const last = previous;
    previous = state;
    const changed = last.session !== state.session;
    if (changed) {
      $("node-picker").replaceChildren();
      expanded = false;
      swatches.dismiss();
    }
    if (last.announcement !== state.announcement) announce(state.announcement);
    rooms(state);
    if (!renderSession(state)) {
      if (
        changed &&
        state.authentication === Access.signedOut &&
        (state.loginMessage.error || last.authentication === Access.signedIn)
      )
        password.focus();
      return;
    }
    if (last.authentication === Access.signingIn) password.value = "";
    const selection = describeSelection(state);
    const summary = summarize(state);
    const glow = colors(state.color, summary.temperature.value ?? 50);
    renderPower(state, selection, summary, glow);
    renderDevices(state, expanded, labels.devices);
    settings(state, selection, summary, glow);
    swatches.render(state, selection);
  });
  return {
    canRefreshQuietly() {
      return (
        !document.hidden &&
        previous.authentication === Access.signedIn &&
        !previous.loading &&
        !previous.busy &&
        !$("color-dialog").open
      );
    },
  };
}
