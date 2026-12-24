import { createJsonClient } from "/home/json-client.js";
import { RequestScope } from "/home/request-scope.js";
import { canFlash, PicoController, selectedFeatures } from "/manage/pico-controller.js";

const $ = (id) => document.getElementById(id);
const node = (tag, text, className) => {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
};

const picoPath = "/api/picos";
const targetPath = (id) => `${picoPath}/${encodeURIComponent(id)}`;
const historyResults = { queued: "Queued", running: "Imaging", passed: "Verified", failed: "Failed" };
const historyDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const featureLabel = (features, id) => features.find((feature) => feature.id === id)?.label || id;

function createPicoGateway(client) {
  return {
    inventory: (signal) => client.request(picoPath, { signal }),
    catalog: (signal) => client.request(`${picoPath}/catalog`, { signal }),
    inspect: (id, signal) => client.request(`${targetPath(id)}/state`, { signal }),
    flash: async (id, body, signal) =>
      (await client.request(`${targetPath(id)}/flash`, { method: "POST", body, signal })).run,
    run: async (id, signal) => (await client.request(`${picoPath}/runs/${encodeURIComponent(id)}`, { signal })).run,
  };
}

function sameTargetList(targets, previous) {
  return (
    targets.length === previous.length &&
    targets.every(
      ({ id, name, mode }, index) =>
        id === previous[index].id && name === previous[index].name && mode === previous[index].mode,
    )
  );
}

function renderHistory(history, features) {
  $("pico-history-table").hidden = !history.length;
  $("pico-history-empty").hidden = !!history.length;
  $("pico-history-rows").replaceChildren(
    ...history.map((run) => {
      const row = node("tr");
      const image = node("code", run.id.split("-")[0]);
      image.title = run.id;
      const imageCell = node("td");
      imageCell.append(image);
      const date = new Date(run.createdAt);
      const time = node("time", historyDate.format(date));
      time.dateTime = date.toISOString();
      const dateCell = node("td");
      dateCell.append(time);
      row.append(imageCell, dateCell, node("td", run.features.map((id) => featureLabel(features, id)).join(", ")));
      const result = node("td", historyResults[run.status]);
      result.classList.toggle("success", run.status === "passed");
      result.classList.toggle("pico-error", run.status === "failed");
      row.append(result);
      return row;
    }),
  );
}

const evidenceDetails = {
  ws2815: ({ gpio, pixels, color }) => `GP${gpio} · ${pixels} pixels · ${color}`,
  encoder: (evidence) => `Position ${evidence.position} · CLK ${evidence.clk} / DT ${evidence.dt}`,
  mcp9808: (evidence) => `${evidence.celsius.toFixed(1)} °C · MCP9808`,
  temperature: (evidence) => `${evidence.celsius.toFixed(1)} °C`,
  wifi: (evidence) => `${evidence.transport === "esp8285" ? "ESP8285" : "Native Pico W"} · ${evidence.ip}`,
  health: (evidence) => `${evidence.reports} new heartbeats · ${evidence.deviceId}`,
  fan: (evidence) =>
    `GP${evidence.gpio} · ${evidence.frequencyHz} Hz · ${evidence.percentCurrent}% PWM · revision ${evidence.appliedRevision}`,
  i2c: (evidence) => `${evidence.bytes} bytes received · ${evidence.dropped} capture errors`,
};

function renderRun(run, features) {
  $("pico-results").hidden = !run;
  if (!run) return;
  $("pico-run-status").textContent =
    `${run.status === "passed" ? "Image verified" : run.status === "failed" ? "Imaging failed" : "Imaging in progress"} · ${run.message}`;
  $("pico-run-status").className = run.status === "passed" ? "success" : run.status === "failed" ? "pico-error" : "";
  $("pico-checks").replaceChildren(
    ...run.checks.map((check) => {
      const row = node("li", undefined, `pico-check ${check.status}`);
      row.append(
        node("strong", `${featureLabel(features, check.feature)} · ${check.status}`),
        node("span", check.message),
      );
      if (check.evidence && Object.hasOwn(evidenceDetails, check.feature))
        row.append(node("span", evidenceDetails[check.feature](check.evidence), "device-id"));
      return row;
    }),
  );
}

export class PicoPanel {
  #controller;

  constructor(denied) {
    this.#controller = new PicoController({
      gateway: createPicoGateway(createJsonClient()),
      requests: new RequestScope(),
      schedule: (callback, milliseconds) => {
        const timer = setTimeout(callback, milliseconds);
        return () => clearTimeout(timer);
      },
      publish: (state, previous) => this.#render(state, previous),
      denied,
    });
    for (const [id, event] of [
      ["pico-use-saved", "change"],
      ["pico-ssid", "input"],
      ["pico-radio", "change"],
    ]) {
      $(id).addEventListener(event, () => this.#readWifi());
    }
    $("pico-refresh").addEventListener("click", () => void this.#controller.refresh());
    $("pico-close").addEventListener("click", () => this.#close());
    $("pico-panel").addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      this.#close();
    });
    $("pico-retry").addEventListener("click", () => this.#open(this.#controller.state.panel?.target.id));
    $("pico-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const state = this.#controller.state;
      if (!canFlash(state)) return;
      const { target } = state.panel;
      const features = selectedFeatures(state.panel)
        .map((feature) => feature.label)
        .join(", ");
      if (
        !confirm(
          `Flash ${target.name} (${target.uniqueId || target.mode}) with ${features}? This erases every file on this Pico.`,
        )
      )
        return;
      this.#readWifi();
      const password = $("pico-password").value;
      $("pico-password").value = "";
      void this.#controller.flash(password);
    });
  }

  session(value) {
    this.#controller.session(value);
  }

  #open(id) {
    $("pico-password").value = "";
    void this.#controller.open(id);
  }

  #close() {
    const targetId = this.#controller.state.panel?.target.id;
    this.#controller.close();
    for (const button of $("pico-targets").querySelectorAll(".pico-target")) {
      if (button.dataset.targetId === targetId) button.focus();
    }
  }

  #readWifi() {
    this.#controller.setWifi({
      reuseWifi: $("pico-use-saved").checked,
      ssid: $("pico-ssid").value,
      transport: $("pico-radio").value,
    });
  }

  #render(state, previous) {
    const { panel } = state;
    $("usb-picos").hidden = !state.signedIn;
    $("pico-refresh").disabled = state.loading;
    $("pico-inventory-loading").hidden = !state.loading || state.targets.length > 0;
    $("pico-inventory-status").textContent = state.loading
      ? "Checking USB connections…"
      : state.inventoryError
        ? `${state.inventoryError}. Use Refresh USB to retry.`
        : state.targets.length
          ? `${state.targets.length} connected`
          : "No USB Picos connected. Connect a Pico to the hub server and refresh.";
    if (!sameTargetList(state.targets, previous.targets)) {
      $("pico-targets").replaceChildren(
        ...state.targets.map((target) => {
          const button = node("button", undefined, "pico-target");
          button.type = "button";
          button.dataset.targetId = target.id;
          button.append(
            node("strong", target.name),
            node("span", target.mode === "runtime" ? "USB · MicroPython" : "USB · BOOTSEL", "muted"),
          );
          button.addEventListener("click", () => this.#open(target.id));
          return button;
        }),
      );
    }
    for (const button of $("pico-targets").querySelectorAll(".pico-target"))
      button.setAttribute("aria-pressed", String(button.dataset.targetId === panel?.target.id));

    $("pico-panel").hidden = !panel;
    $("pico-panel-loading").hidden = panel?.phase !== "loading";
    $("pico-history").hidden = panel?.phase === "loading";
    if (!panel) {
      if (previous.panel) {
        $("pico-password").value = "";
        $("pico-ssid").value = "";
        $("pico-saved-summary").textContent = "";
        renderHistory([], []);
        renderRun(null, []);
      }
      return;
    }
    const { name, uniqueId, description } = panel.target;
    $("pico-panel-title").textContent = `Image ${name}`;
    $("pico-identity").hidden = !uniqueId || name.includes(uniqueId);
    $("pico-identity").textContent = uniqueId ?? "";
    $("pico-description").textContent = description;
    $("pico-panel-status").textContent = panel.pollError
      ? `${panel.pollError}. Retrying status…`
      : panel.phase === "loading"
        ? "Reading installed settings…"
        : panel.message;
    $("pico-retry").hidden = panel.phase !== "error";
    if (!previous.panel) $("pico-panel-title").focus();
    if (panel.features !== previous.panel?.features) this.#renderFeatures(panel.features);
    if (panel.run !== previous.panel?.run || panel.features !== previous.panel?.features)
      renderRun(panel.run, panel.features);
    if (panel.target.history !== previous.panel?.target.history || panel.features !== previous.panel?.features)
      renderHistory(panel.target.history, panel.features);
    this.#renderForm(state);
  }

  #renderFeatures(features) {
    $("pico-features").replaceChildren(
      ...features.map((feature) => {
        const label = node("label", undefined, "pico-feature");
        const input = node("input");
        input.type = "checkbox";
        input.value = feature.id;
        input.addEventListener("change", () => this.#controller.select(feature.id, input.checked));
        const text = node("span");
        const name = node("strong", feature.label);
        name.id = "pico-feature-name-" + feature.id;
        const description = node("span", feature.description, "muted");
        description.id = "pico-feature-description-" + feature.id;
        input.setAttribute("aria-labelledby", name.id);
        input.setAttribute("aria-describedby", description.id);
        text.append(name, description);
        label.append(input, text);
        return label;
      }),
    );
  }

  #renderForm(state) {
    const { panel } = state;
    const ready = panel.phase === "ready" && panel.features.length > 0;
    const busy = state.submitting || state.activeRunId !== null;
    $("pico-form").hidden = !ready;
    for (const input of $("pico-features").querySelectorAll("input")) input.checked = panel.selected.has(input.value);
    $("pico-options").disabled = !ready || busy;
    $("pico-wifi").disabled = !ready || busy;
    $("pico-wifi").hidden = !panel.selected.has("wifi");
    $("pico-use-saved").checked = panel.reuseWifi;
    if ($("pico-ssid").value !== panel.ssid) $("pico-ssid").value = panel.ssid;
    if ($("pico-radio").value !== panel.transport) $("pico-radio").value = panel.transport;
    const useSaved = panel.savedWifi && panel.reuseWifi;
    $("pico-saved-wifi").hidden = !panel.savedWifi;
    $("pico-saved-summary").textContent = panel.savedWifi
      ? `${panel.savedWifi.ssid} · ${panel.savedWifi.transport === "esp8285" ? "External ESP8285" : "Native Pico W"}`
      : "";
    $("pico-wifi-fields").hidden = !!useSaved;
    $("pico-wifi-fields").disabled = !!useSaved;
    $("pico-ssid").required = panel.selected.has("wifi") && !useSaved;
    $("pico-flash").disabled = !canFlash(state);
  }
}
