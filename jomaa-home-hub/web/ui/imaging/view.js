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

function historyRow(run, label) {
  const row = element("tr");
  const { status, style } = descriptions[run.status];
  const code = element("code", run.id.split("-", 1)[0]);
  code.title = run.id;
  const created = new Date(run.createdAt);
  const time = element("time", timestamp.format(created));
  time.dateTime = created.toISOString();
  for (const cell of [code, time, run.features.map(label).join(", ")]) row.insertCell().append(cell);
  row.append(element("td", status, style));
  return row;
}

function showHistory(entries, label) {
  $("pico-history-empty").hidden = !!entries.length;
  $("pico-history-table").hidden = !entries.length;
  $("pico-history-rows").replaceChildren(...entries.map((entry) => historyRow(entry, label)));
}

function showRun(run, label) {
  const results = $("pico-results");
  results.hidden = !run;
  const message = $("pico-run-status");
  const checks = $("pico-checks");
  if (!run) {
    checks.replaceChildren();
    message.textContent = "";
    return;
  }
  const { style, summary } = descriptions[run.status];
  message.className = style ?? "";
  message.textContent = summary + " · " + run.message;
  const items = [];
  for (const check of run.checks) {
    const row = element("li", undefined, "pico-check " + check.status);
    const outcome = check.status === ImageStatus.Passed ? "installed" : check.status;
    row.append(element("strong", label(check.feature) + " · " + outcome));
    if (check.status === ImageStatus.Failed && check.message !== run.message)
      row.append(element("span", check.message));
    items.push(row);
  }
  checks.replaceChildren(...items);
}

function inventoryMessage({ loading, inventoryError, targets }) {
  if (loading) return "Checking USB connections…";
  if (inventoryError) return inventoryError + ". Use Refresh USB to retry.";
  if (targets.length) return targets.length + " connected";
  return "No USB Picos connected. Connect a Pico to the hub server and refresh.";
}

function panelMessage(panel) {
  if (panel.pollError) return panel.pollError + ". Retrying status…";
  if (panel.phase === Panel.loading) return "Reading installed settings…";
  if (panel.message || panel.phase !== Panel.ready) return panel.message;
  const missing = missingFeatureChoice(panel);
  return missing ? "Select an output for " + missing.label + "." : "";
}

function boardButton({ name, mode, id }, open) {
  const text = mode === BootMode.runtime ? "USB · MicroPython" : "USB · BOOTSEL";
  const button = element("button", undefined, "pico-target");
  button.type = "button";
  button.dataset.targetId = id;
  button.append(element("strong", name), element("span", text, "muted"));
  button.onclick = () => open(id);
  return button;
}

function featureOption({ id, label, description }, controller) {
  const input = Object.assign(element("input"), { value: id, type: "checkbox" });
  input.onchange = () => controller.select(id, input.checked);
  const row = element("label", undefined, "pico-feature");
  const text = element("span");
  const name = element("strong", label);
  const note = element("span", description, "muted");
  name.id = "pico-feature-name-" + id;
  note.id = "pico-feature-description-" + id;
  input.setAttribute("aria-labelledby", name.id);
  input.setAttribute("aria-describedby", note.id);
  text.append(name, note);
  row.append(input, text);
  return row;
}
function renderWifi(panel) {
  const saved = panel.savedWifi;
  const required = usesWifi(panel);
  const reuse = saved && panel.reuseWifi;
  const choice = $("pico-radio");
  const ssid = $("pico-ssid");
  $("pico-wifi").hidden = !required;
  $("pico-use-saved").checked = panel.reuseWifi;
  if (panel.ssid !== ssid.value) ssid.value = panel.ssid;
  choice.value = panel.transport;
  $("pico-saved-wifi").hidden = !saved;
  const transport = saved && Array.from(choice.options).find((option) => option.value === saved.transport);
  $("pico-saved-summary").textContent = saved ? saved.ssid + " · " + transport?.textContent : "";
  $("pico-wifi-fields").hidden = $("pico-wifi-fields").disabled = !!reuse;
  ssid.required = required && !reuse;
}
function showIdentity(target) {
  const { uniqueId, name } = target;
  const identity = $("pico-identity");
  identity.hidden = !uniqueId || name.includes(uniqueId);
  identity.textContent = uniqueId ?? "";
  $("pico-panel-title").textContent = "Image " + name;
  $("pico-description").textContent = target.description;
}

export class ImagingView {
  #buttons = new Map();
  #controller;
  #open;
  #labels = new Map();
  constructor(controller, open) {
    this.#controller = controller;
    this.#open = open;
    $("pico-radio").replaceChildren(
      new Option("External ESP8285", Radio.Esp8285),
      new Option("Native Pico W", Radio.Native),
    );
  }
  focus({ id }) {
    this.#buttons.get(id)?.focus();
  }
  #inventory(state, prior) {
    const { targets, loading, panel } = state;
    $("pico-refresh").disabled = loading;
    $("usb-picos").hidden = !state.signedIn;
    $("pico-inventory-status").textContent = inventoryMessage(state);
    $("pico-inventory-loading").hidden = !loading || !!targets.length;
    const changed =
      targets.length !== prior.length ||
      targets.some(({ name, mode, id }, index) => {
        const old = prior[index];
        return name !== old.name || mode !== old.mode || id !== old.id;
      });
    if (changed) {
      this.#buttons = new Map(targets.map((target) => [target.id, boardButton(target, this.#open)]));
      $("pico-targets").replaceChildren(...this.#buttons.values());
    }
    for (const [id, button] of this.#buttons) button.setAttribute("aria-pressed", String(id === panel?.target.id));
  }
  render(state, previous) {
    this.#inventory(state, previous.targets);
    const { panel } = state,
      old = previous.panel;
    $("pico-panel").hidden = !panel;
    const loading = panel?.phase === Panel.loading;
    $("pico-history").hidden = loading;
    $("pico-panel-loading").hidden = !loading;
    const label = (id) => this.#labels.get(id) || id;
    if (!panel) {
      if (old) {
        $("pico-ssid").value = $("pico-password").value = "";
        $("pico-saved-summary").textContent = "";
        showRun(null, label);
        showHistory([], label);
      }
      return;
    }
    showIdentity(panel.target);
    $("pico-panel-status").textContent = panelMessage(panel);
    $("pico-retry").hidden = panel.phase !== Panel.error;
    if (!old) $("pico-panel-title").focus();
    const changed = panel.features !== old?.features;
    if (changed) {
      this.#labels = new Map(panel.features.map((feature) => [feature.id, feature.label]));
      $("pico-features").replaceChildren(...panel.features.map((feature) => featureOption(feature, this.#controller)));
    }
    if (changed || old?.run !== panel.run) showRun(panel.run, label);
    if (changed || old?.target.history !== panel.target.history) showHistory(panel.target.history, label);
    const editable = canEdit(state) && !!panel.features.length;
    $("pico-form").hidden = !panel.features.length || panel.phase !== Panel.ready;
    $("pico-wifi").disabled = $("pico-options").disabled = !editable;
    for (const field of $("pico-features").querySelectorAll("input")) field.checked = panel.selected.has(field.value);
    renderWifi(panel);
    $("pico-flash").disabled = !canFlash(state);
  }
}
