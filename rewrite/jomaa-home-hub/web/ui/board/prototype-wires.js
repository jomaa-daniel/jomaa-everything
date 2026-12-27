import { $, button, element } from "./prototype-dom.js";
import { hasWireVoltage } from "/debug/prototype-model.js";

export function wireInspector(editor, on) {
  const { model, state, geometry } = editor;
  const { coordinates, wireRoute, colorFor, requiresMeasurement, endpoints } = geometry;
  const { nets } = model;
  const traces = $("traces");
  const svgNamespace = "http://www.w3.org/2000/svg";
  const wireList = $("wires");
  const wireEditor = $("wire-editor");
  const wireLabel = $("wire-label");
  const wireColor = $("wire-color");
  const wireVoltage = $("wire-voltage");
  function drawWires() {
    const apart = $("isolate").checked;
    traces.replaceChildren(
      ...model.drawing.wires.flatMap((wire, index) => {
        if (apart && wire.signal !== state.selectedSignal) return [];
        const path = document.createElementNS(svgNamespace, "path");
        path.setAttribute(
          "d",
          wireRoute(wire, index)
            .map(({ x, y }, step) => `${step ? "L" : "M"}${x} ${y}`)
            .join(" "),
        );
        path.style.setProperty("--signal", colorFor(wire));
        path.classList.toggle("selected", wire.signal === state.selectedSignal);
        path.classList.toggle("highlight", wire.id === state.hoveredWire || wire.id === state.editingWire);
        path.classList.toggle("prototype-lead", [wire.from, wire.to].some(requiresMeasurement));
        path.dataset.signal = wire.signal;
        return [path];
      }),
    );
    if (state.start && state.dragPoint) {
      const from = coordinates(state.start);
      const path = document.createElementNS(svgNamespace, "path");
      path.setAttribute("d", `M${from.x} ${from.y} L${state.dragPoint.x} ${state.dragPoint.y}`);
      path.style.setProperty("--signal", nets[state.selectedSignal].color);
      path.classList.add("selected", "prototype-preview");
      traces.append(path);
    }
  }

  function renderWires() {
    wireList.replaceChildren();
    const active = model.drawing.wires.filter(({ signal }) => signal === state.selectedSignal);
    if (!active.some(({ id }) => id === state.editingWire)) {
      state.editingWire = null;
      wireEditor.hidden = true;
    }
    if (!active.length) wireList.append(element("p", "No jumpers on this signal."));
    for (const wire of active) {
      const description = endpoints(wire);
      const control = button("×");
      control.setAttribute("aria-label", "Remove jumper " + description);
      control.title = control.getAttribute("aria-label");
      control.onclick = () => {
        state.hoveredWire = null;
        editor.change(() => model.removeWire(wire.id));
      };
      const details = [wire.label, wire.voltage === undefined ? "" : `${wire.voltage} V`].filter(Boolean).join(" · ");
      const edit = button("");
      edit.className = "prototype-wire-edit";
      edit.dataset.wire = wire.id;
      edit.setAttribute("aria-label", "Edit jumper " + description);
      edit.title = "Edit jumper";
      edit.setAttribute("aria-expanded", String(state.editingWire === wire.id));
      edit.setAttribute("aria-controls", wireEditor.id);
      edit.style.setProperty("--signal", colorFor(wire));
      const caption = element("span", details || description);
      if (details) caption.append(element("small", description));
      edit.append(caption);
      edit.onclick = () => editWire(wire);
      const item = element("div");
      item.className = "prototype-jumper";
      item.append(edit, control);
      const highlight = (on) => {
        state.hoveredWire = on ? wire.id : null;
        drawWires();
      };
      item.onpointerenter = () => highlight(true);
      item.onpointerleave = () => highlight(false);
      edit.onfocus = () => highlight(true);
      edit.onblur = () => highlight(false);
      control.onfocus = () => highlight(true);
      control.onblur = () => highlight(false);
      wireList.append(item);
    }
  }

  function editWire(wire) {
    state.editingWire = wire.id;
    $("wire-endpoints").textContent = endpoints(wire);
    wireLabel.value = wire.label ?? "";
    wireLabel.placeholder = nets[wire.signal].label;
    wireColor.value = colorFor(wire);
    const showVoltage = hasWireVoltage(wire.signal);
    $("wire-voltage-field").hidden = !showVoltage;
    wireVoltage.disabled = !showVoltage;
    wireVoltage.value = wire.voltage ?? "";
    wireEditor.hidden = false;
    renderWires();
    drawWires();
    wireLabel.focus();
  }

  function finishWireEdit(wireId) {
    state.editingWire = null;
    wireEditor.hidden = true;
    renderWires();
    drawWires();
    wireList.querySelector(`[data-wire="${CSS.escape(wireId)}"]`)?.focus();
  }

  on($("isolate"), "change", drawWires);
  on($("cancel"), "click", editor.cancel);
  on($("cancel-wire"), "click", () => finishWireEdit(state.editingWire));

  on(wireEditor, "submit", (event) => {
    event.preventDefault();
    const id = state.editingWire;
    if (!id) return;
    const changes = {
      label: wireLabel.value,
      color: wireColor.value,
      voltage: wireVoltage.disabled || wireVoltage.value === "" ? undefined : wireVoltage.valueAsNumber,
    };
    if (editor.change(() => model.editWire(id, changes))) finishWireEdit(id);
  });
  return { drawWires, renderWires };
}
