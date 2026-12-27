import { $, element as node } from "../dom.js";
import { Panel, BootMode, canFlash, missingFeatureChoice, usesWifi } from "./selection.js";
const historyResults = { queued: "Queued", running: "Imaging", passed: "Installed", failed: "Failed" };
const historyDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const featureLabel = (features, id) => features.find((feature) => feature.id === id)?.label || id;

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

function renderRun(run, features) {
  $("pico-results").hidden = !run;
  if (!run) return;
  $("pico-run-status").textContent =
    `${run.status === "passed" ? "Image installed" : run.status === "failed" ? "Imaging failed" : "Imaging in progress"} · ${run.message}`;
  $("pico-run-status").className = run.status === "passed" ? "success" : run.status === "failed" ? "pico-error" : "";
  $("pico-checks").replaceChildren(
    ...run.checks.map((check) => {
      const row = node("li", undefined, `pico-check ${check.status}`);
      const status = check.status === "passed" ? "installed" : check.status;
      row.append(node("strong", `${featureLabel(features, check.feature)} · ${status}`));
      if (check.status === "failed" && check.message !== run.message) row.append(node("span", check.message));
      return row;
    }),
  );
}

export class ImagingView {
  #controller;
  #open;
  constructor(controller, open) {
    this.#controller = controller;
    this.#open = open;
  }
  render(state, previous) {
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
            node("span", target.mode === BootMode.runtime ? "USB · MicroPython" : "USB · BOOTSEL", "muted"),
          );
          button.addEventListener("click", () => this.#open(target.id));
          return button;
        }),
      );
    }
    for (const button of $("pico-targets").querySelectorAll(".pico-target"))
      button.setAttribute("aria-pressed", String(button.dataset.targetId === panel?.target.id));

    $("pico-panel").hidden = !panel;
    $("pico-panel-loading").hidden = panel?.phase !== Panel.loading;
    $("pico-history").hidden = panel?.phase === Panel.loading;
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
    const missing = panel.phase === Panel.ready && missingFeatureChoice(panel);
    $("pico-panel-status").textContent = panel.pollError
      ? `${panel.pollError}. Retrying status…`
      : panel.phase === Panel.loading
        ? "Reading installed settings…"
        : panel.message || (missing ? `Select an output for ${missing.label}.` : "");
    $("pico-retry").hidden = panel.phase !== Panel.error;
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
    const ready = panel.phase === Panel.ready && panel.features.length > 0;
    const busy = state.submitting || state.activeRunId !== null;
    $("pico-form").hidden = !ready;
    for (const input of $("pico-features").querySelectorAll("input")) input.checked = panel.selected.has(input.value);
    $("pico-options").disabled = !ready || busy;
    $("pico-wifi").disabled = !ready || busy;
    $("pico-wifi").hidden = !usesWifi(panel);
    $("pico-use-saved").checked = panel.reuseWifi;
    if ($("pico-ssid").value !== panel.ssid) $("pico-ssid").value = panel.ssid;
    if ($("pico-radio").value !== panel.transport) $("pico-radio").value = panel.transport;
    const useSaved = panel.savedWifi && panel.reuseWifi;
    $("pico-saved-wifi").hidden = !panel.savedWifi;
    $("pico-saved-summary").textContent = panel.savedWifi
      ? `${panel.savedWifi.ssid} · ${Array.from($("pico-radio").options).find((option) => option.value === panel.savedWifi.transport)?.textContent}`
      : "";
    $("pico-wifi-fields").hidden = !!useSaved;
    $("pico-wifi-fields").disabled = !!useSaved;
    $("pico-ssid").required = usesWifi(panel) && !useSaved;
    $("pico-flash").disabled = !canFlash(state);
  }
}
