import { $, button, element } from "./prototype-dom.js";
import { hasWireVoltage } from "/debug/prototype-model.js";

function trace(points, color) {
  const svg = $("traces");
  const path = document.createElementNS(svg.namespaceURI, "path");
  const coordinates = points.map(({ x, y }) => x + " " + y);
  path.setAttribute("d", "M" + coordinates.join(" L"));
  path.style.setProperty("--signal", color);
  return path;
}

class WireProperties {
  form = $("wire-editor");
  label = $("wire-label");
  voltage = $("wire-voltage");
  color = $("wire-color");
  open(wire, editor) {
    const { state, model, geometry } = editor;
    state.editingWire = wire.id;
    Object.assign(this.label, { value: wire.label ?? "", placeholder: model.nets[wire.signal].label });
    this.color.value = geometry.colorFor(wire);
    $("wire-endpoints").textContent = geometry.endpoints(wire);
    this.voltage.value = wire.voltage ?? "";
    this.voltage.disabled = !hasWireVoltage(wire.signal);
    $("wire-voltage-field").hidden = this.voltage.disabled;
    this.form.hidden = false;
  }
  change() {
    const edit = { label: this.label.value, color: this.color.value };
    if (!this.voltage.disabled && this.voltage.value) edit.voltage = this.voltage.valueAsNumber;
    return edit;
  }
}

function caption(wire, description) {
  const lines = [];
  if (wire.label) lines.push(wire.label);
  if (wire.voltage !== undefined) lines.push(wire.voltage + " V");
  if (!lines.length) return element("span", description);
  const label = element("span", lines.join(" · "));
  label.append(element("small", description));
  return label;
}

export function wireInspector(editor, on) {
  const { state, model, geometry } = editor;
  const wires = $("wires"),
    svg = $("traces"),
    isolate = $("isolate");
  const properties = new WireProperties();
  const active = (wire) => wire.signal === state.selectedSignal;
  function drawWires() {
    const paths = [];
    for (const [index, wire] of model.drawing.wires.entries()) {
      const selected = active(wire);
      if (isolate.checked && !selected) continue;
      const path = trace(geometry.wireRoute(wire, index), geometry.colorFor(wire));
      if (selected) path.classList.add("selected");
      if (wire.id === state.editingWire || wire.id === state.hoveredWire) path.classList.add("highlight");
      if (geometry.requiresMeasurement(wire.from) || geometry.requiresMeasurement(wire.to))
        path.classList.add("prototype-lead");
      path.dataset.signal = wire.signal;
      paths.push(path);
    }
    if (state.dragPoint && state.start) {
      const segment = [geometry.coordinates(state.start), state.dragPoint];
      const cursor = trace(segment, model.nets[state.selectedSignal].color);
      cursor.classList.add("selected", "prototype-preview");
      paths.push(cursor);
    }
    svg.replaceChildren(...paths);
  }
  function highlight(id) {
    state.hoveredWire = id;
    drawWires();
  }
  const editors = new Map();
  function jumper(wire) {
    const id = wire.id;
    const row = Object.assign(element("div"), { className: "prototype-jumper" });
    const description = geometry.endpoints(wire);
    const edit = Object.assign(button(""), { title: "Edit jumper", className: "prototype-wire-edit" });
    const remove = Object.assign(button("×"), { title: "Remove jumper " + description });
    editors.set(id, edit);
    remove.setAttribute("aria-label", remove.title);
    remove.onclick = () => {
      state.hoveredWire = null;
      editor.change(() => model.removeWire(id));
    };
    edit.style.setProperty("--signal", geometry.colorFor(wire));
    edit.setAttribute("aria-controls", properties.form.id);
    edit.dataset.wire = id;
    edit.ariaExpanded = String(state.editingWire === id);
    edit.setAttribute("aria-label", edit.title + " " + description);
    edit.append(caption(wire, description));
    edit.onclick = () => {
      properties.open(wire, editor);
      refresh();
      properties.label.focus();
    };
    row.onpointerenter = () => highlight(id);
    row.addEventListener("focusin", row.onpointerenter);
    row.onpointerleave = () => highlight(null);
    row.addEventListener("focusout", row.onpointerleave);
    row.append(edit, remove);
    return row;
  }
  function renderWires() {
    editors.clear();
    const entries = model.drawing.wires.filter(active).map(jumper);
    if (!editors.has(state.editingWire)) {
      properties.form.hidden = true;
      state.editingWire = null;
    }
    if (!entries.length) entries.push(element("p", "No jumpers on this signal."));
    wires.replaceChildren(...entries);
  }
  function refresh() {
    renderWires();
    drawWires();
  }
  function dismiss() {
    const id = state.editingWire;
    state.editingWire = null;
    refresh();
    editors.get(id)?.focus();
  }
  on(properties.form, "submit", (event) => {
    event.preventDefault();
    const id = state.editingWire;
    if (!editors.has(id)) return;
    const change = properties.change();
    if (editor.change(() => model.editWire(id, change))) dismiss();
  });
  on($("cancel-wire"), "click", dismiss);
  on(isolate, "change", drawWires);
  on($("cancel"), "click", editor.cancel);
  return { drawWires, renderWires };
}
