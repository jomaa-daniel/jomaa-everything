import { Radio } from "../../../dist/pico-pins.js";
import { ImageStatus } from "../../../dist/images/types.js";
import { $, element } from "../dom.js";
import { Panel, BootMode, canFlash, canEdit, missingFeatureChoice, usesWifi } from "./selection.js";

const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const progress = "Imaging in progress";
const descriptions = {
  [ImageStatus.Queued]: { status: "Queued", summary: progress },
  [ImageStatus.Running]: { status: "Imaging", summary: progress },
  [ImageStatus.Passed]: { status: "Installed", summary: "Image installed", style: "success" },
  [ImageStatus.Failed]: { status: "Failed", summary: "Imaging failed", style: "pico-error" },
};

const radios = new Map([
  [Radio.Esp8285, "External ESP8285"],
  [Radio.Native, "Native Pico W"],
]);

function showStatus(panel) {
  const { message, phase, pollError } = panel;
  if (pollError) return pollError + ". Retrying status…";
  if (phase === Panel.loading) return "Reading installed settings…";
  if (phase !== Panel.ready || message) return message;
  const feature = missingFeatureChoice(panel);
  return feature ? `Select an output for ${feature.label}.` : "";
}

function history(panel) {
  const rows = panel?.target.history ?? [];
  const run = panel?.run;
  const name = (id) => panel.features.find((item) => item.id === id)?.label ?? id;
  $("pico-history-table").hidden = rows.length === 0;
  $("pico-history-empty").hidden = rows.length > 0;
  const entries = rows.map((entry) => {
    const { id, status, features, createdAt } = entry;
    const date = new Date(createdAt);
    const code = Object.assign(element("code", id.split("-")[0]), { title: id });
    const time = Object.assign(element("time", timestamp.format(date)), { dateTime: date.toISOString() });
    const row = element("tr");
    row.insertCell().append(code);
    row.insertCell().append(time);
    row.insertCell().textContent = features.map(name).join(", ");
    const display = descriptions[status];
    row.append(element("td", display.status, display.style));
    return row;
  });
  $("pico-history-rows").replaceChildren(...entries);
  $("pico-results").hidden = !run;
  const description = run && descriptions[run.status];
  Object.assign($("pico-run-status"), {
    className: description?.style ?? "",
    textContent: run ? `${description.summary} · ${run.message}` : "",
  });
  const checks = (run?.checks ?? []).map(({ feature, status, message }) => {
    const item = element("li", undefined, "pico-check " + status);
    const result = status === ImageStatus.Passed ? "installed" : status;
    item.append(element("strong", `${name(feature)} · ${result}`));
    if (status === ImageStatus.Failed && message !== run.message) item.append(element("span", message));
    return item;
  });
  $("pico-checks").replaceChildren(...checks);
}

function wifi(panel) {
  const { savedWifi: saved, reuseWifi, ssid, transport } = panel;
  const required = usesWifi(panel);
  const reuse = !!saved && reuseWifi;
  $("pico-saved-wifi").hidden = !saved;
  $("pico-saved-summary").textContent = saved ? `${saved.ssid} · ${radios.get(saved.transport)}` : "";
  $("pico-wifi").hidden = !required;
  $("pico-radio").value = transport;
  $("pico-use-saved").checked = reuse;
  Object.assign($("pico-wifi-fields"), { hidden: reuse, disabled: reuse });
  const input = $("pico-ssid");
  input.required = required && !reuse;
  if (input.value !== ssid) input.value = ssid;
}

function featureOption(controller, { id, label, description }) {
  const title = Object.assign(element("strong", label), { id: "pico-feature-name-" + id });
  const detail = Object.assign(element("span", description, "muted"), { id: "pico-feature-description-" + id });
  const copy = element("span");
  copy.append(title, detail);
  const field = Object.assign(element("input"), { type: "checkbox", value: id });
  field.setAttribute("aria-labelledby", title.id);
  field.setAttribute("aria-describedby", detail.id);
  field.onchange = () => controller.select(id, field.checked);
  const control = element("label", undefined, "pico-feature");
  control.append(field, copy);
  return control;
}

export class ImagingView {
  constructor(controller, open) {
    this.controller = controller;
    this.open = open;
    $("pico-radio").replaceChildren(...Array.from(radios, ([value, name]) => new Option(name, value)));
  }
  focus({ id }) {
    $("pico-targets")
      .querySelector('[data-target-id="' + CSS.escape(id) + '"]')
      ?.focus();
  }
  #inventory({ targets, signedIn, loading, inventoryError, panel }, previous) {
    $("usb-picos").hidden = !signedIn;
    $("pico-refresh").disabled = loading;
    $("pico-inventory-loading").hidden = !loading || !!targets.length;
    let summary = targets.length
      ? targets.length + " connected"
      : "No USB Picos connected. Connect a Pico to the hub server and refresh.";
    if (loading) summary = "Checking USB connections…";
    else if (inventoryError) summary = inventoryError + ". Use Refresh USB to retry.";
    $("pico-inventory-status").textContent = summary;
    const list = $("pico-targets");
    while (list.childElementCount > targets.length) list.lastChild.remove();
    targets.forEach(({ id, mode, name }, index) => {
      const prior = previous[index];
      let button = list.children[index];
      if (prior?.id !== id) {
        const node = Object.assign(element("button", undefined, "pico-target"), {
          type: "button",
          onclick: () => this.open(id),
        });
        node.dataset.targetId = id;
        node.append(element("strong"), element("span", undefined, "muted"));
        if (button) button.replaceWith(node);
        else list.append(node);
        button = node;
      }
      button.firstElementChild.textContent = name;
      button.lastElementChild.textContent = mode === BootMode.runtime ? "USB · MicroPython" : "USB · BOOTSEL";
      button.ariaPressed = String(panel?.target.id === id);
    });
  }
  render(state, previous) {
    this.#inventory(state, previous.targets);
    const { panel } = state;
    const before = previous.panel;
    const loading = panel?.phase === Panel.loading;
    $("pico-panel").hidden = !panel;
    $("pico-panel-loading").hidden = !loading;
    $("pico-history").hidden = loading;
    if (!panel) {
      if (before) {
        for (const input of [$("pico-ssid"), $("pico-password")]) input.value = "";
        $("pico-saved-summary").textContent = "";
        history(null);
      }
      return;
    }
    const { target, features, phase, selected } = panel;
    const { name, uniqueId } = target;
    $("pico-panel-title").textContent = "Image " + name;
    $("pico-description").textContent = target.description;
    Object.assign($("pico-identity"), { textContent: uniqueId ?? "", hidden: !uniqueId || name.includes(uniqueId) });
    $("pico-retry").hidden = phase !== Panel.error;
    $("pico-panel-status").textContent = showStatus(panel);
    if (!before) $("pico-panel-title").focus();
    const options = $("pico-features");
    if (before?.features !== features)
      options.replaceChildren(...features.map((item) => featureOption(this.controller, item)));
    if (before?.features !== features || before?.run !== panel.run || before?.target.history !== target.history)
      history(panel);
    $("pico-form").hidden = phase !== Panel.ready || !features.length;
    $("pico-options").disabled = $("pico-wifi").disabled = !features.length || !canEdit(state);
    features.forEach(({ id }, index) => {
      options.children[index].querySelector("input").checked = selected.has(id);
    });
    wifi(panel);
    $("pico-flash").disabled = !canFlash(state);
  }
}
