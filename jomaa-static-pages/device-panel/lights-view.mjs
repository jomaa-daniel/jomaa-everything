import { renderDevices } from "./device-status.mjs";
const $ = (id) => document.getElementById(id);

import {
  TEMPERATURE_STOPS,
  PALETTE,
  loadCustomColors,
  persistColors,
  brightnessGradient,
  hexChannels,
  isLight,
  temperatureWord,
  interpolate,
  rgb,
} from "./palette.mjs";
import {
  Access,
  describeSelection,
  summarize,
  roomTabs,
} from "/lights/controller.mjs";

export function lightsView(controller, labels) {
  let app = controller.state;
  const view = {
    tabs: [],
    statusOpen: false,
    customColors: loadCustomColors(),
    editing: null,
  };

  function announce(text) {
    $("announcer").textContent = text;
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
    const tabs = roomTabs(app.targets);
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
    const signedIn = app.authentication === Access.signedIn;
    $("connecting").hidden = app.authentication !== Access.checking;
    $("node-picker").hidden = !signedIn;
    $("login-section").hidden =
      signedIn || app.authentication === Access.checking;
    $("controller").hidden = !signedIn;
    $("tabs").hidden = !signedIn || view.tabs.length < 2;
    renderLogin();
    if (!signedIn) return;
    const chosen = describeSelection(app);
    const summary = summarize(app);
    renderTabs();
    renderPower(chosen, summary);
    renderDevices(app, view.statusOpen, labels.devices);
    renderSettings(chosen, summary);
  }

  function renderLogin() {
    $("login-message").textContent = app.loginMessage.text;
    $("login-message").hidden = !app.loginMessage.text;
    $("login-message").classList.toggle("error", app.loginMessage.error);
    $("reconnect").hidden = !app.reconnect;
    $("login-form").querySelector("button[type=submit]").disabled =
      app.authentication === Access.signingIn;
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
    if (summary.on && summary.on < chosen.deviceCount)
      notes.push(`${summary.on} of ${chosen.deviceCount} on`);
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
    const partial = on && summary.on < chosen.deviceCount;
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

  function renderSettings(chosen, summary) {
    $("controls").classList.toggle("disabled", !chosen);
    $("controls").classList.toggle("off", summary.total > 0 && !summary.on);
    document
      .querySelectorAll("#controls button")
      .forEach((button) => (button.disabled = !chosen));
    const capabilities = chosen
      ? [chosen.features]
      : [...app.targets.values()].map((target) => target.features);
    $("brightness-setting").hidden = !capabilities.some((f) => f.brightness);
    $("temperature-setting").hidden = !capabilities.some(
      (f) => f.colorTemperature,
    );
    $("color-setting").hidden = !capabilities.some((f) => f.color);

    const brightness = summary.brightness;
    const brightnessSlider = $("brightness");
    brightnessSlider.disabled = !chosen || brightness.value === null;
    brightnessSlider.value = String(brightness.value ?? 100);
    $("brightness-value").textContent =
      brightness.value === null
        ? ""
        : brightness.mixed
          ? labels.mixed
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

    document.querySelectorAll(".swatch").forEach((button) => {
      button.setAttribute(
        "aria-pressed",
        String(
          app.swatch !== null
            ? app.swatch === button
            : app.color === swatchColor(button),
        ),
      );
    });
    const selectedSwatch = [...document.querySelectorAll(".swatch")].find(
      (button) =>
        app.swatch !== null
          ? app.swatch === button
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
      value === null ? "Unknown" : mixed ? labels.mixed : `${value}%`,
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

  $("power-toggle").addEventListener("click", () => controller.togglePower());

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
      const swatch = button;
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
    persistColors(view.customColors, announce);
    paintSwatches();
    $("color-dialog").close();
    controller.command(
      { on: true, color },
      { swatch: document.querySelector(`[data-custom="${id}"]`) },
    );
  });

  $("color-dialog").addEventListener("close", () => {
    view.editing = null;
  });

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
      previous.authentication === Access.signingIn &&
      app.authentication === Access.signedIn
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
      app.authentication === Access.signedOut &&
      app.session !== previous.session &&
      (previous.authentication === Access.signedIn || app.loginMessage.error)
    )
      $("password").focus();
  });
  render();
  const canRefreshQuietly = () =>
    document.visibilityState === "visible" &&
    app.authentication === Access.signedIn &&
    !app.busy &&
    !app.loading &&
    !app.pending.size &&
    !$("color-dialog").open;

  return { canRefreshQuietly };
}
