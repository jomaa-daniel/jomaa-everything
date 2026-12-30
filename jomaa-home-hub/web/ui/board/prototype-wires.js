import { $, button, element } from "./prototype-dom.js";
import { hasWireVoltage } from "/debug/prototype-model.js";

function caption({ label, voltage }, description) {
  const details = [label, voltage === undefined ? null : voltage + " V"].filter(Boolean);
  if (!details.length) return element("span", description);
  const text = element("span", details.join(" · "));
  text.append(element("small", description));
  return text;
}

export function wireInspector(editor, on) {
  const { model, state, geometry } = editor;
  const list = $("wires"),
    svg = $("traces"),
    isolate = $("isolate");
  const form = $("wire-editor"),
    label = $("wire-label"),
    color = $("wire-color"),
    voltage = $("wire-voltage");
  const selected = (wire) => wire.signal === state.selectedSignal;
  function path(points, stroke) {
    const line = document.createElementNS(svg.namespaceURI, "path");
    line.setAttribute("d", "M" + points.map(({ x, y }) => `${x} ${y}`).join(" L"));
    line.style.setProperty("--signal", stroke);
    return line;
  }
  function drawWires() {
    const fragment = document.createDocumentFragment();
    model.drawing.wires.forEach((wire, index) => {
      if (isolate.checked && !selected(wire)) return;
      const line = path(geometry.wireRoute(wire, index), geometry.colorFor(wire));
      line.dataset.signal = wire.signal;
      line.classList.toggle("highlight", state.hoveredWire === wire || state.editingWire === wire);
      line.classList.toggle("selected", selected(wire));
      line.classList.toggle("prototype-lead", geometry.requiresMeasurement(wire));
      fragment.append(line);
    });
    if (state.start && state.dragPoint) {
      const line = path([geometry.coordinates(state.start), state.dragPoint], model.nets[state.selectedSignal].color);
      line.classList.add("selected", "prototype-preview");
      fragment.append(line);
    }
    svg.replaceChildren(fragment);
  }
  function open(wire) {
    state.editingWire = wire;
    label.value = wire.label ?? "";
    label.placeholder = model.nets[wire.signal].label;
    color.value = geometry.colorFor(wire);
    voltage.value = wire.voltage ?? "";
    voltage.disabled = $("wire-voltage-field").hidden = !hasWireVoltage(wire.signal);
    $("wire-endpoints").textContent = geometry.endpoints(wire);
    refresh();
    label.focus();
  }
  function row(wire) {
    const title = geometry.endpoints(wire);
    const edit = Object.assign(button(""), {
      className: "prototype-wire-edit",
      title: "Edit jumper",
      ariaLabel: "Edit jumper " + title,
      ariaExpanded: String(wire === state.editingWire),
      onclick: () => open(wire),
    });
    edit.dataset.wire = wire.id;
    edit.style.setProperty("--signal", geometry.colorFor(wire));
    edit.setAttribute("aria-controls", form.id);
    edit.append(caption(wire, title));
    const remove = button("×");
    remove.title = remove.ariaLabel = "Remove jumper " + title;
    remove.onclick = () => editor.change(() => model.removeWire(wire.id));
    const item = element("div", undefined, "prototype-jumper");
    const highlight = (active) => () => {
      state.hoveredWire = active ? wire : null;
      drawWires();
    };
    for (const event of ["focusin", "pointerenter"]) item.addEventListener(event, highlight(true));
    for (const event of ["focusout", "pointerleave"]) item.addEventListener(event, highlight(false));
    item.append(edit, remove);
    return item;
  }
  function refresh() {
    const group = model.drawing.wires.filter(selected);
    if (!group.includes(state.editingWire)) state.editingWire = null;
    form.hidden = !state.editingWire;
    list.replaceChildren(...(group.length ? group.map(row) : [element("p", "No jumpers on this signal.")]));
    drawWires();
  }
  function dismiss(wire) {
    state.editingWire = null;
    refresh();
    if (wire) list.querySelector('[data-wire="' + CSS.escape(wire.id) + '"]')?.focus();
  }
  on(form, "submit", (event) => {
    event.preventDefault();
    const wire = state.editingWire;
    if (!wire || !model.drawing.wires.includes(wire)) return;
    const change = { label: label.value, color: color.value };
    if (!voltage.disabled && voltage.value) change.voltage = voltage.valueAsNumber;
    if (editor.change(() => model.editWire(wire.id, change))) dismiss(wire);
  });
  on($("cancel-wire"), "click", () => dismiss(state.editingWire));
  on($("cancel"), "click", editor.cancel);
  on(isolate, "change", drawWires);
  return { refresh, drawWires };
}
