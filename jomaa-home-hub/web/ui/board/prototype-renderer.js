import { $, element, button } from "./prototype-dom.js";
import { top, bottom, footprintBody, onBoard, pin, hole, contact, pointKey } from "/debug/prototype-model.js";

// Each rendered button keeps its actual pad and board position for clicks, drags and keyboard traversal.
class Pads {
  #byNode = new WeakMap();
  #grid = [];
  #edges = new Map();
  #external = [];
  #current;
  root = $("pads");
  constructor(editor, place) {
    this.editor = editor;
    this.place = place;
  }
  choose(node) {
    const target = this.#byNode.get(node);
    if (target) this.editor.choose(target.point, target.position);
  }
  move(node, dx, dy) {
    const pad = this.#byNode.get(node);
    if (!pad) return;
    const { point, position, index } = pad;
    const { geometry } = this.editor;
    const edge = (side, n) => this.#edges.get(side)?.[n - 1];
    const grid = (x, y) => this.#grid[y]?.[x];
    if (index !== undefined) {
      (this.#external[index + dx + dy] ?? edge(bottom, 1))?.focus();
      return;
    }
    if (position) {
      const x = position.x + dx,
        y = position.y + dy;
      if (y < 0 || y >= this.#grid.length) {
        edge(y < 0 ? top : bottom, Math.round(x - geometry.inset) + 1)?.focus();
      } else grid(x, y)?.focus();
      return;
    }
    if (dx) {
      edge(point.edge, point.number + dx)?.focus();
      return;
    }
    const above = point.edge === top;
    if (above && dy < 0) return;
    if (!above && dy > 0) {
      this.#external[0]?.focus();
      return;
    }
    const x = Math.round(geometry.contactPosition(point).x - geometry.x0);
    grid(x, above ? 0 : this.#grid.length - 1)?.focus();
  }
  #activate(node) {
    if (this.#current) this.#current.tabIndex = -1;
    this.#current = node;
    node.tabIndex = 0;
  }
  #control(point, center, position = null, index) {
    const { model, state, geometry } = this.editor;
    const node = this.place(button(""), center);
    this.#byNode.set(node, { point, position, index });
    const label = geometry.name(point);
    Object.assign(node, { className: "prototype-pad", tabIndex: -1, title: label });
    node.setAttribute("aria-label", label);
    node.dataset.pad = pointKey(point);
    if ("part" in point) node.dataset.terminal = geometry.name(point, true);
    const signal = model.signalAt(point);
    if (signal) {
      node.dataset.signal = signal;
      node.style.setProperty("--signal", model.nets[signal].color);
    }
    if (state.start) {
      const pressed = node.dataset.pad === pointKey(state.start);
      const from = model.signalAt(state.start);
      node.ariaPressed = String(pressed);
      if (!pressed && (!from || !signal || from === signal)) node.classList.add("eligible");
    }
    node.onclick = () => this.choose(node);
    node.onfocus = () => this.#activate(node);
    return node;
  }
  #at(x, y) {
    const position = hole(x, y);
    const { geometry, model } = this.editor;
    const { part, terminal } = model.atHole(position) ?? {};
    const address = terminal ? pin(part.id, terminal.id) : position;
    const node = this.#control(address, geometry.gridPosition(position), position);
    Object.assign(node.dataset, { x, y, coordinate: geometry.holeName(position) });
    if (part && !terminal) node.dataset.underPart = part.id;
    return node;
  }
  #contact(side, n, labels) {
    const address = contact(side, n);
    const { geometry } = this.editor;
    const node = this.#control(address, geometry.contactPosition(address));
    Object.assign(node.dataset, { edge: side, coordinate: geometry.contactName(address) });
    node.textContent = n;
    if (node.dataset.signal) labels.push(element("p", node.title));
    return node;
  }
  #appendExternal(part) {
    const { model, geometry } = this.editor;
    const terminals = model.library[part.type].pins;
    terminals.forEach(({ id }, i) => {
      const address = pin(part.id, id);
      const pinButton = this.#control(address, geometry.coordinates(address), null, this.#external.length);
      pinButton.dataset.external = "";
      if (terminals.length <= model.config.grid.columns) {
        const number = element("small", i + 1);
        number.setAttribute("aria-hidden", "true");
        pinButton.append(number);
      }
      this.#external.push(pinButton);
    });
  }
  refresh() {
    const { config, drawing } = this.editor.model;
    const { columns, rows, contactsPerEdge } = config.grid;
    const previous = this.#current?.dataset.pad;
    const restore = this.root.contains(document.activeElement);
    this.#grid = Array.from({ length: rows }, (_, y) => Array.from({ length: columns }, (_, x) => this.#at(x, y)));
    const labels = [];
    for (const side of [top, bottom])
      this.#edges.set(
        side,
        Array.from({ length: contactsPerEdge }, (_, i) => this.#contact(side, i + 1, labels)),
      );
    this.#external = [];
    for (const part of drawing.parts) if (!onBoard(part)) this.#appendExternal(part);
    if (!labels.length) labels.push(element("p", "No edge contacts wired."));
    $("contact-map").replaceChildren(...labels);
    const all = [...this.#grid.flat(), ...this.#edges.get(top), ...this.#edges.get(bottom), ...this.#external];
    this.root.replaceChildren(...all);
    this.#activate(all.find((node) => node.dataset.pad === previous) ?? all[0]);
    if (restore) this.#current.focus({ preventScroll: true });
  }
}

const percent = (value, total) => (value * 100) / total + "%";

export function boardRenderer(editor, inspector) {
  const { model, state, geometry } = editor;
  const { columns, rows, contactsPerEdge, pitchMillimeters, heightMillimeters, widthMillimeters } = model.config.grid;
  const { boardSize, partName } = geometry;
  const board = $("board"),
    plate = $("plate"),
    palette = $("parts");
  const placementPreview = Object.assign(element("div"), { className: "prototype-placement-preview", hidden: true });
  const place = (node, { x, y }) => {
    Object.assign(node.style, { left: percent(x, boardSize.width), top: percent(y, geometry.planeHeight) });
    return node;
  };
  const pads = new Pads(editor, place);
  function placeBody(node, bounds) {
    node.style.width = percent(bounds.width, boardSize.width);
    node.style.height = percent(bounds.height, geometry.planeHeight);
    return place(node, geometry.gridPosition(bounds));
  }
  function select(part) {
    state.selected = part.id;
    editor.cancel();
  }
  function drawPart(part, bodies, titles) {
    const spec = model.library[part.type];
    const installed = onBoard(part);
    const bounds = footprintBody(geometry.displayPart(part), model.library, pitchMillimeters);
    const body = placeBody(element("div"), bounds);
    const caption = partName(part);
    const title = spec.mountable ? button("") : element("span");
    title.textContent = installed ? (spec.mark ?? caption) : caption;
    body.className = "prototype-part";
    body.toggleAttribute("data-selected", state.selected === part.id);
    title.className = "prototype-part-title";
    for (const control of [body, title]) {
      Object.assign(control.dataset, { type: part.type, turns: part.turns ?? 0 });
      control.toggleAttribute("data-external", !installed);
      if (spec.mountable) control.dataset.movePart = part.id;
    }
    if (installed) title.style.maxWidth = percent(Math.max(0.9, bounds.width - 1.2), boardSize.width);
    if (spec.mountable) {
      title.title = "Drag to move " + caption;
      title.setAttribute("aria-label", "Select " + caption);
      title.onclick = () => {
        select(part);
        palette.querySelector('[data-part="' + CSS.escape(part.id) + '"]')?.focus();
      };
    }
    const point = hole(bounds.x + bounds.width / 2, bounds.y + (installed ? bounds.height / 2 : bounds.height + 0.58));
    titles.push(place(title, geometry.gridPosition(point)));
    bodies.push(body);
  }

  function drawPlane() {
    board.style.setProperty("--board-height", geometry.planeHeight);
    const height = heightMillimeters / pitchMillimeters;
    Object.assign(plate.style, {
      height: percent(height, geometry.planeHeight),
      top: percent((boardSize.height - height) / 2, geometry.planeHeight),
    });
    $("traces").setAttribute("viewBox", [0, 0, boardSize.width, geometry.planeHeight].join(" "));
    const bodies = [],
      titles = [placementPreview];
    for (const part of model.drawing.parts) drawPart(part, bodies, titles);
    const scale = (label, x, y) => bodies.push(place(element("span", label), hole(x, y)));
    for (let col = 0; col < columns; col++) scale(geometry.columnName(col), geometry.x0 + col, 2);
    for (let row = 0; row < rows; row++) scale(row + 1, 0.53, geometry.y0 + row);
    const heading = Object.assign(element("span", "Off board"), {
      id: "prototype-off-board",
      className: "prototype-offboard-heading",
    });
    bodies.push(place(heading, hole(boardSize.width / 2, boardSize.height + 1)));
    $("graphics").replaceChildren(...bodies);
    $("handles").replaceChildren(...titles);
  }

  function controls() {
    const chosen = model.part(state.selected);
    const mounted = chosen && onBoard(chosen);
    $("move").disabled = $("rotate").disabled = !mounted;
    $("remove").disabled = !chosen;
    const mount = $("mount");
    mount.hidden = !chosen || !model.library[chosen.type].mountable;
    mount.textContent = chosen && !mounted ? "Place on board" : "Move off board";
    $("cancel").hidden = !(state.moving || state.start);
    $("signal").textContent = "Jumper type · " + model.nets[state.selectedSignal].label;
    for (const entry of palette.querySelectorAll("button"))
      entry.ariaPressed = String(entry.dataset.part === state.selected);
    for (const entry of $("signals").children)
      entry.ariaPressed = String(entry.dataset.signal === state.selectedSignal);
    let hint = "Connect pads to add jumpers. Drag parts to move them.";
    if (state.moving) hint = "Pick the upper-left hole for this part.";
    else if (state.start) hint = geometry.name(state.start, true) + " → choose a highlighted pad.";
    $("instruction").textContent = hint;
    board.classList.toggle("placing", state.moving);
  }

  function partItem(part) {
    const entry = button(partName(part));
    entry.dataset.part = part.id;
    entry.append(element("small", onBoard(part) ? geometry.holeName(part) : "Off board"));
    entry.onclick = () => select(part);
    return entry;
  }
  function paint(refreshList) {
    geometry.arrangeParts();
    if (refreshList) palette.replaceChildren(...model.drawing.parts.map(partItem));
    drawPlane();
    pads.refresh();
    inspector.drawWires();
    inspector.renderWires();
    controls();
  }

  board.style.setProperty("--board-width", boardSize.width);
  plate.style.width = percent(widthMillimeters / pitchMillimeters, boardSize.width);
  $("dimensions").textContent = [
    widthMillimeters + " × " + heightMillimeters + " mm",
    columns + " × " + rows + " through-holes",
    contactsPerEdge + " contacts per edge",
    pitchMillimeters + " mm pitch",
  ].join(" · ");
  return { render: () => paint(false), renderParts: () => paint(true), pads, placementPreview, placeBody };
}
