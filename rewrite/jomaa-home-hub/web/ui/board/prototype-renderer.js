import { $, element, button } from "./prototype-dom.js";
import {
  top,
  bottom,
  footprintBody,
  footprintSize,
  onBoard,
  terminalAt,
  pin,
  hole,
  contact,
  pointKey,
} from "/debug/prototype-model.js";
export function boardRenderer(editor, inspector) {
  const { model, geometry, state } = editor;
  const { library, nets } = model;
  const { columns, rows, contactsPerEdge, pitchMillimeters, heightMillimeters, widthMillimeters } = model.config.grid;
  const {
    gridPosition,
    displayPart,
    boardSize,
    partName,
    columnName,
    holeName,
    contactName,
    contactPosition,
    coordinates,
    x0,
    y0,
    name,
  } = geometry;
  const { drawWires, renderWires } = inspector;
  const board = $("board");
  const plate = $("plate");
  const traces = $("traces");
  const pads = $("pads");
  const graphics = $("graphics");
  const handles = $("handles");
  const palette = $("parts");
  const axes = ["x", "y"];
  let focusedPad = null;
  const placementPreview = element("div");
  placementPreview.className = "prototype-placement-preview";
  placementPreview.hidden = true;
  function place(node, point) {
    node.style.left = `${(point.x * 100) / boardSize.width}%`;
    node.style.top = `${(point.y * 100) / geometry.planeHeight}%`;
    return node;
  }
  function arrangeParts() {
    geometry.arrangeParts();

    board.style.setProperty("--board-height", geometry.planeHeight);
    plate.style.height = `${(heightMillimeters * 100) / (pitchMillimeters * geometry.planeHeight)}%`;
    plate.style.top = `${((boardSize.height - heightMillimeters / pitchMillimeters) * 50) / geometry.planeHeight}%`;
    traces.setAttribute("viewBox", `0 0 ${boardSize.width} ${geometry.planeHeight}`);
  }
  function placeBody(body, { x, y, width, height }) {
    place(body, gridPosition({ x, y }));
    body.style.width = `${(width * 100) / boardSize.width}%`;
    body.style.height = `${(height * 100) / geometry.planeHeight}%`;
    return body;
  }

  function shape(part) {
    const bounds = footprintBody(displayPart(part), library, pitchMillimeters);
    const body = placeBody(element("div"), bounds);
    body.className = "prototype-part";
    body.dataset.type = part.type;
    body.dataset.turns = part.turns ?? 0;
    body.toggleAttribute("data-external", !onBoard(part));
    body.toggleAttribute("data-selected", state.selected === part.id);
    const title = place(
      library[part.type].mountable ? button("") : element("span"),
      gridPosition({
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height + (onBoard(part) ? -bounds.height / 2 : 0.58),
      }),
    );
    title.textContent = onBoard(part) ? (library[part.type].mark ?? partName(part)) : partName(part);
    title.className = "prototype-part-title";
    title.dataset.type = part.type;
    title.dataset.turns = part.turns ?? 0;
    title.toggleAttribute("data-external", !onBoard(part));
    if (onBoard(part)) title.style.maxWidth = `${(Math.max(bounds.width - 1.2, 0.9) * 100) / boardSize.width}%`;
    if (library[part.type].mountable) {
      body.dataset.movePart = part.id;
      title.dataset.movePart = part.id;
      title.title = "Drag to move " + partName(part);
      title.setAttribute("aria-label", "Select " + partName(part));
      title.onclick = () => {
        state.selected = part.id;
        editor.cancel();
        palette.querySelector(`[data-part="${CSS.escape(part.id)}"]`)?.focus();
      };
    }
    return { body, title };
  }

  function render() {
    const hadFocus = pads.contains(document.activeElement);
    arrangeParts();

    const next = [];
    const pad = (point, position, center) => {
      const identity = pointKey(point);
      const node = place(button(""), center);
      node.className = "prototype-pad";
      node.tabIndex = -1;
      node.dataset.pad = identity;
      if (position) node.dataset.coordinate = holeName(position);
      else if ("edge" in point) node.dataset.coordinate = contactName(point);
      else node.dataset.external = "";
      node.title = name(point);
      node.setAttribute("aria-label", node.title);
      if (position) for (const axis of axes) node.dataset[axis] = position[axis];
      else if ("edge" in point) node.dataset.edge = point.edge;
      if ("part" in point) node.dataset.terminal = name(point, true);
      const signal = model.signalAt(point);
      if (signal) {
        node.dataset.signal = signal;
        node.style.setProperty("--signal", nets[signal].color);
      }
      const chosen = state.start && identity === pointKey(state.start);
      const fromSignal = state.start && model.signalAt(state.start);
      if (state.start) {
        node.setAttribute("aria-pressed", String(chosen));
        node.classList.toggle("eligible", !chosen && (!fromSignal || !signal || signal === fromSignal));
      }
      node.onclick = () => editor.choose(point, position);
      node.onfocus = () => {
        for (const active of pads.querySelectorAll('[tabindex="0"]')) active.tabIndex = -1;
        node.tabIndex = 0;
        focusedPad = identity;
      };
      next.push(node);
      return node;
    };
    const partShapes = model.drawing.parts.map(shape);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const position = hole(x, y);
        const installed = terminalAt(position, model.drawing, library);
        const underPart = model.drawing.parts.find((part) => {
          const { width, height } = footprintSize(part, library);
          return onBoard(part) && x >= part.x && y >= part.y && x < part.x + width && y < part.y + height;
        });
        const point = installed ? pin(installed.part.id, installed.terminal.id) : position;
        const node = pad(point, position, gridPosition(position));
        if (underPart && !installed) node.dataset.underPart = underPart.id;
      }
    }
    const edgeLabels = [];
    for (const edge of [top, bottom]) {
      for (let number = 1; number <= contactsPerEdge; number++) {
        const point = contact(edge, number);
        const control = pad(point, null, contactPosition(point));
        control.textContent = number;
        if (control.dataset.signal) edgeLabels.push(element("p", control.title));
      }
    }
    for (const part of model.drawing.parts.filter((part) => !onBoard(part))) {
      for (const [index, terminal] of library[part.type].pins.entries()) {
        const point = pin(part.id, terminal.id);
        const control = pad(point, null, coordinates(point));
        if (library[part.type].pins.length <= columns) {
          const caption = element("small", String(index + 1));
          caption.setAttribute("aria-hidden", "true");
          control.append(caption);
        }
      }
    }
    $("contact-map").replaceChildren(...(edgeLabels.length ? edgeLabels : [element("p", "No edge contacts wired.")]));
    pads.replaceChildren(...next);
    const focus = next.find((node) => node.dataset.pad === focusedPad) ?? next[0];
    focus.tabIndex = 0;
    if (hadFocus) focus.focus({ preventScroll: true });

    const scales = [];
    for (let x = 0; x < columns; x++) scales.push(place(element("span", columnName(x)), { x: x0 + x, y: 2 }));
    for (let y = 0; y < rows; y++) scales.push(place(element("span", String(y + 1)), { x: 0.53, y: y0 + y }));
    const offBoardHeading = place(element("span", "Off board"), { x: boardSize.width / 2, y: boardSize.height + 1 });
    offBoardHeading.id = "prototype-off-board";
    offBoardHeading.className = "prototype-offboard-heading";
    graphics.replaceChildren(...partShapes.map(({ body }) => body), ...scales, offBoardHeading);
    handles.replaceChildren(placementPreview, ...partShapes.map(({ title }) => title));
    drawWires();
    renderWires();
    for (const control of palette.querySelectorAll("button"))
      control.setAttribute("aria-pressed", String(control.dataset.part === state.selected));
    const activePart = model.part(state.selected);
    for (const id of ["rotate", "move"]) $(id).disabled = !activePart || !onBoard(activePart);
    $("remove").disabled = !activePart;
    $("mount").hidden = !activePart || !library[activePart.type].mountable;
    $("mount").textContent = activePart && !onBoard(activePart) ? "Place on board" : "Move off board";
    $("cancel").hidden = !state.start && !state.moving;
    $("signal").textContent = `Jumper type · ${nets[state.selectedSignal].label}`;
    for (const control of $("signals").children)
      control.setAttribute("aria-pressed", String(control.dataset.signal === state.selectedSignal));
    $("instruction").textContent = state.moving
      ? "Pick the upper-left hole for this part."
      : state.start
        ? `${name(state.start, true)} → choose a highlighted pad.`
        : "Connect pads to add jumpers. Drag parts to move them.";
    board.classList.toggle("placing", state.moving);
  }

  function renderParts() {
    arrangeParts();
    palette.replaceChildren(
      ...model.drawing.parts.map((part) => {
        const item = button(partName(part));
        item.dataset.part = part.id;
        const position = element("small", onBoard(part) ? holeName(part) : "Off board");
        item.append(position);
        item.onclick = () => {
          state.selected = part.id;
          editor.cancel();
        };
        return item;
      }),
    );
    render();
  }

  board.style.setProperty("--board-width", boardSize.width);
  plate.style.width = `${(widthMillimeters * 100) / (pitchMillimeters * boardSize.width)}%`;
  $("dimensions").textContent =
    `${widthMillimeters} × ${heightMillimeters} mm · ${columns} × ${rows} through-holes · ${contactsPerEdge} contacts per edge · ${pitchMillimeters} mm pitch`;
  return { render, renderParts, placementPreview, placeBody };
}
