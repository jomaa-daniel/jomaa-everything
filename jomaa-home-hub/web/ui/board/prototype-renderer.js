import { $, element, button } from "./prototype-dom.js";
import { top, bottom, footprintBody, onBoard, pin, hole, contact, pointKey } from "/debug/prototype-model.js";

function solderPads({ model, state, geometry, choose }, place) {
  const { rows, columns, contactsPerEdge } = model.config.grid;
  const root = $("pads");
  const pads = new Map(),
    edge = new Map();
  const grid = [],
    external = [];
  let active;
  function activate(node) {
    if (active) active.tabIndex = -1;
    active = node;
    active.tabIndex = 0;
  }
  function add(point, position, move) {
    const title = geometry.name(point);
    const node = Object.assign(button(""), { className: "prototype-pad", title, ariaLabel: title, tabIndex: -1 });
    node.dataset.pad = pointKey(point);
    if ("part" in point) node.dataset.terminal = geometry.name(point, true);
    const signal = model.signalAt(point);
    if (signal) {
      node.dataset.signal = signal;
      node.style.setProperty("--signal", model.nets[signal].color);
    }
    node.onfocus = () => activate(node);
    node.onclick = () => choose(point, position);
    pads.set(node, { point, signal, move });
    return place(node, position ? geometry.gridPosition(position) : geometry.coordinates(point));
  }
  function rebuild() {
    const previous = active?.dataset.pad;
    const focused = root.contains(document.activeElement);
    pads.clear();
    external.length = 0;
    for (let y = 0; y < rows; y++) {
      const row = [];
      grid[y] = row;
      for (let x = 0; x < columns; x++) {
        const location = hole(x, y);
        const { part, terminal } = model.atHole(location) ?? {};
        const address = terminal ? pin(part.id, terminal.id) : location;
        const node = add(address, location, (dx, dy) => {
          const line = grid[y + dy];
          if (line) return line[x + dx];
          return edge.get(y + dy < 0 ? top : bottom)[Math.round(x + dx - geometry.inset)];
        });
        Object.assign(node.dataset, { x, y, coordinate: geometry.holeName(location) });
        if (part && !terminal) node.dataset.underPart = part.id;
        row.push(node);
      }
    }
    const labels = [];
    for (const side of [top, bottom]) {
      const strip = [];
      edge.set(side, strip);
      for (let i = 0; i < contactsPerEdge; i++) {
        const point = contact(side, i + 1);
        const node = add(point, null, (dx, dy) => {
          if (dx) return strip[i + dx];
          const x = Math.round(i + geometry.inset);
          if (side === top) return dy > 0 ? grid[0][x] : null;
          return dy > 0 ? external[0] : grid.at(-1)[x];
        });
        node.textContent = i + 1;
        Object.assign(node.dataset, { edge: side, coordinate: geometry.contactName(point) });
        if (model.signalAt(point)) labels.push(element("p", node.title));
        strip.push(node);
      }
    }
    for (const part of model.drawing.parts) {
      if (onBoard(part)) continue;
      const contacts = model.library[part.type].pins;
      for (const [i, terminal] of contacts.entries()) {
        const index = external.length;
        const node = add(pin(part.id, terminal.id), null, (dx, dy) => external[index + dx + dy] ?? edge.get(bottom)[0]);
        node.dataset.external = "";
        if (contacts.length <= columns) node.append(Object.assign(element("small", i + 1), { ariaHidden: "true" }));
        external.push(node);
      }
    }
    if (!labels.length) labels.push(element("p", "No edge contacts wired."));
    $("contact-map").replaceChildren(...labels);
    root.replaceChildren(...pads.keys());
    activate([...pads.keys()].find((node) => node.dataset.pad === previous) ?? root.firstElementChild);
    if (focused) active.focus({ preventScroll: true });
  }
  function refresh() {
    const start = state.start && pointKey(state.start);
    const source = state.start && model.signalAt(state.start);
    for (const [node, { signal }] of pads) {
      const pressed = node.dataset.pad === start;
      node.ariaPressed = start ? String(pressed) : null;
      node.classList.toggle("eligible", !!start && !pressed && (!source || !signal || source === signal));
    }
  }
  return {
    root,
    rebuild,
    refresh,
    choose(node) {
      if (pads.has(node)) node.onclick();
    },
    move(node, dx, dy) {
      pads.get(node)?.move(dx, dy)?.focus();
    },
  };
}

function showTools({ model, geometry, state }) {
  const part = model.part(state.selected);
  const mounted = part && onBoard(part);
  $("remove").disabled = !part;
  $("move").disabled = $("rotate").disabled = !mounted;
  Object.assign($("mount"), {
    hidden: !part || !model.library[part.type].mountable,
    textContent: part && !mounted ? "Place on board" : "Move off board",
  });
  $("board").classList.toggle("placing", !!state.moving);
  $("cancel").hidden = !state.moving && !state.start;
  $("instruction").textContent = state.moving
    ? "Pick the upper-left hole for this part."
    : state.start
      ? geometry.name(state.start, true) + " → choose a highlighted pad."
      : "Connect pads to add jumpers. Drag parts to move them.";
  $("signal").textContent = "Jumper type · " + model.nets[state.selectedSignal].label;
  for (const choice of $("signals").children)
    choice.ariaPressed = String(choice.dataset.signal === state.selectedSignal);
}

export function boardRenderer(editor, inspector) {
  const { model, state, geometry: g } = editor;
  const {
    columns,
    rows,
    contactsPerEdge,
    pitchMillimeters: pitch,
    widthMillimeters,
    heightMillimeters,
  } = model.config.grid;
  const { width, height } = g.boardSize;
  const x = (value) => (100 * value) / width + "%";
  const y = (value) => (100 * value) / g.planeHeight + "%";
  function place(node, point) {
    node.style.left = x(point.x);
    node.style.top = y(point.y);
    return node;
  }
  function placeBody(node, box) {
    node.style.width = x(box.width);
    node.style.height = y(box.height);
    return place(node, g.gridPosition(box));
  }
  const placementPreview = Object.assign(element("div", undefined, "prototype-placement-preview"), { hidden: true });
  const pads = solderPads(editor, place);
  const board = $("board"),
    plate = $("plate");
  board.style.setProperty("--board-width", width);
  plate.style.width = x(widthMillimeters / pitch);
  $("dimensions").textContent =
    `${widthMillimeters} × ${heightMillimeters} mm · ${columns} × ${rows} through-holes · ${contactsPerEdge} contacts per edge · ${pitch} mm pitch`;

  function partView(part) {
    const spec = model.library[part.type];
    const name = g.partName(part);
    const mounted = onBoard(part);
    const box = footprintBody(g.displayPart(part), model.library, pitch);
    const entry = button(name);
    entry.dataset.part = part.id;
    entry.append(element("small", mounted ? g.holeName(part) : "Off board"));
    entry.onclick = () => {
      state.selected = part.id;
      editor.cancel();
    };
    const body = placeBody(element("div", undefined, "prototype-part"), box);
    const title = spec.mountable ? button("") : element("span");
    title.className = "prototype-part-title";
    title.textContent = mounted ? (spec.mark ?? name) : name;
    if (mounted) title.style.maxWidth = x(Math.max(0.9, box.width - 1.2));
    const caption = hole(box.x + box.width / 2, box.y + (mounted ? box.height / 2 : box.height + 0.58));
    place(title, g.gridPosition(caption));
    for (const node of [body, title]) {
      node.toggleAttribute("data-external", !mounted);
      Object.assign(node.dataset, { type: part.type, turns: part.turns ?? 0 });
      if (spec.mountable) node.dataset.movePart = part.id;
    }
    if (spec.mountable) {
      title.title = "Drag to move " + name;
      title.ariaLabel = "Select " + name;
      title.onclick = () => {
        entry.onclick();
        entry.focus();
      };
    }
    return { entry, title, body, part };
  }
  let drawing, views;
  function arrange() {
    g.arrangeParts();
    views = drawing.parts.map(partView);
    board.style.setProperty("--board-height", g.planeHeight);
    plate.style.height = y(heightMillimeters / pitch);
    plate.style.top = y((height - heightMillimeters / pitch) / 2);
    $("traces").setAttribute("viewBox", `0 0 ${width} ${g.planeHeight}`);
    const graphics = views.map((view) => view.body);
    for (let i = 0; i < columns; i++) graphics.push(place(element("span", g.columnName(i)), hole(g.x0 + i, 2)));
    for (let i = 0; i < rows; i++) graphics.push(place(element("span", i + 1), hole(0.53, g.y0 + i)));
    const heading = element("span", "Off board", "prototype-offboard-heading");
    heading.id = "prototype-off-board";
    $("graphics").replaceChildren(...graphics, place(heading, hole(width / 2, height + 1)));
    $("handles").replaceChildren(placementPreview, ...views.map((view) => view.title));
    $("parts").replaceChildren(...views.map((view) => view.entry));
  }
  function render() {
    if (model.drawing !== drawing) {
      const changed = drawing?.parts !== model.drawing.parts;
      drawing = model.drawing;
      if (changed) arrange();
      pads.rebuild();
    }
    for (const { part, body, entry } of views) {
      const active = part.id === state.selected;
      body.toggleAttribute("data-selected", active);
      entry.ariaPressed = String(active);
    }
    pads.refresh();
    inspector.refresh();
    showTools(editor);
  }
  return { render, pads, placementPreview, placeBody };
}
