import { layout, header } from "/debug/prototype-config.js";
import { bindWireDrag } from "/debug/wire-drag.js";
import { addPartButton, components, picoParts } from "/manage/circuit.js";
import {
  footprints,
  signals,
  contactLabels,
  starterDrawing,
  footprintSize,
  fits,
  onBoard,
  terminalAt,
  terminalPosition,
  validateDrawing,
  hole,
  contact,
  pin,
  pointKey,
  top,
  bottom,
  net,
} from "/debug/prototype-model.js";

const $ = (id) => document.getElementById("prototype-" + id);
const svgNamespace = "http://www.w3.org/2000/svg";
const catalog = { ...components, ...picoParts };
const library = footprints(layout, header, catalog);
const nets = signals(layout);
const labels = contactLabels(layout);
const { columns, rows, contactsPerEdge, pitchMillimeters, widthMillimeters, heightMillimeters } = layout.grid;
const boardSize = { width: columns + 2, height: rows + 4.5 };
const inset = (columns - contactsPerEdge) / 2;
const x0 = 1.5;
const y0 = 2.65;
const axes = ["x", "y"];

const element = (tag, text = "") => Object.assign(document.createElement(tag), { textContent: text });
const button = (text) => Object.assign(element("button", text), { type: "button" });
const columnName = (index) => String.fromCharCode(65 + index);
const holeName = ({ x, y }) => columnName(x) + (y + 1);
const contactName = ({ edge, number }) => (edge === top ? "T" : "B") + number;
const contactDescription = ({ edge, number }) => `${edge === top ? "Top" : "Bottom"} ${number}`;
const contactPosition = ({ edge, number }) => ({
  x: x0 + inset + number - 1,
  y: edge === top ? 1.1 : y0 + rows + 0.55,
});
const gridPosition = ({ x, y }) => ({ x: x0 + x, y: y0 + y });

export function openPrototype(storage) {
  const controller = new AbortController();
  const on = (target, event, callback) => target.addEventListener(event, callback, { signal: controller.signal });
  const board = $("board");
  const pads = $("pads");
  const traces = $("traces");
  const graphics = $("graphics");
  const status = $("status");
  const signalPicker = $("signal-picker");
  const wireList = $("wires");
  const palette = $("parts");
  let drawing = starterDrawing(layout, header);
  let selected = drawing.parts[0].id;
  let selectedSignal = net.pwm;
  const wired = new Map();
  let start = null;
  let dragPoint = null;
  let moving = false;
  let focusedPad = null;
  let hoveredWire = null;
  let planeHeight = boardSize.height;
  const externalPositions = new Map();

  function place(node, point) {
    node.style.left = `${(point.x * 100) / boardSize.width}%`;
    node.style.top = `${(point.y * 100) / planeHeight}%`;
    return node;
  }

  function arrangeParts() {
    externalPositions.clear();
    const counts = new Map();
    let row = boardSize.height + 3 - y0;
    for (const part of drawing.parts.filter((part) => !onBoard(part))) {
      const { width, height } = footprintSize(part, library);
      const number = (counts.get(part.type) ?? 0) + 1;
      counts.set(part.type, number);
      externalPositions.set(part.id, { x: Math.floor((columns - width) / 2), y: row, number });
      row += height + 2.5;
    }
    planeHeight = externalPositions.size ? row + y0 - 1 : boardSize.height;
    board.style.setProperty("--board-height", planeHeight);
    $("plate").style.height = `${(heightMillimeters * 100) / (pitchMillimeters * planeHeight)}%`;
    $("plate").style.top = `${((boardSize.height - heightMillimeters / pitchMillimeters) * 50) / planeHeight}%`;
    traces.setAttribute("viewBox", `0 0 ${boardSize.width} ${planeHeight}`);
  }

  function say(message = "", error = false) {
    status.textContent = message;
    status.classList.toggle("error", error);
  }
  try {
    const saved = localStorage.getItem(storage);
    if (saved !== null) drawing = validateDrawing(JSON.parse(saved), layout, library, nets);
  } catch {
    say("The saved layout could not be opened. The starter board is displayed.", true);
  }
  if (!drawing.parts.some((part) => part.id === selected)) selected = drawing.parts[0]?.id ?? null;

  function apply(next, message = "") {
    try {
      validateDrawing(next, layout, library, nets);
    } catch (error) {
      say(error.message, true);
      return false;
    }
    drawing = next;
    try {
      localStorage.setItem(storage, JSON.stringify(drawing));
      say(message);
    } catch {
      say("Browser storage is unavailable. Export this layout to keep it.", true);
    }
    render();
    return true;
  }

  const partById = (id) => drawing.parts.find((part) => part.id === id);
  function terminalInfo(point) {
    const part = partById(point.part);
    return { part, terminal: library[part.type].pins.find((item) => item.id === point.terminal) };
  }
  const displayPart = (part) => (onBoard(part) ? part : { ...part, ...externalPositions.get(part.id) });
  const partName = (part) =>
    onBoard(part) ? library[part.type].label : `${library[part.type].label} ${externalPositions.get(part.id).number}`;
  function coordinates(point) {
    if ("edge" in point) return contactPosition(point);
    if ("part" in point) {
      const { part, terminal } = terminalInfo(point);
      return gridPosition(terminalPosition(displayPart(part), terminal, library));
    }
    return gridPosition(point);
  }
  function name(point, short = false) {
    if ("edge" in point) {
      const key = pointKey(point);
      const signal = wired.get(key);
      const assignment = labels.get(key);
      const label = assignment && assignment.signal === signal ? assignment.label : nets[signal]?.label;
      return short || !label ? contactDescription(point) : `${contactDescription(point)} · ${label}`;
    }
    if ("part" in point) {
      const { part, terminal } = terminalInfo(point);
      if (!onBoard(part)) return `${partName(part)} · ${terminal.label} · Off board`;
      return short
        ? terminal.label
        : `${partName(part)} · ${terminal.label} · ${holeName(terminalPosition(part, terminal, library))}`;
    }
    return holeName(point);
  }

  function positionPart(part, x, y, turns = part.turns ?? 0) {
    const replacement = { ...part, x, y, turns };
    moving = false;
    return apply({ ...drawing, parts: drawing.parts.map((item) => (item.id === part.id ? replacement : item)) });
  }
  function moveTo(part, point) {
    if (positionPart(part, point.x, point.y)) {
      renderParts();
    } else {
      moving = true;
      render();
    }
  }

  function pointChosen(point, position) {
    if (moving) {
      if (!position) return say("Choose a hole to place the part.", true);
      moveTo(partById(selected), position);
      return;
    }
    if (!start) {
      selectedSignal = wired.get(pointKey(point)) ?? selectedSignal;
      start = point;
      say();
      render();
      return;
    }
    if (pointKey(start) === pointKey(point)) return cancel();
    const signal = wired.get(pointKey(start)) ?? wired.get(pointKey(point)) ?? selectedSignal;
    if (
      drawing.wires.some(
        ({ from, to }) =>
          (pointKey(from) === pointKey(start) && pointKey(to) === pointKey(point)) ||
          (pointKey(to) === pointKey(start) && pointKey(from) === pointKey(point)),
      )
    )
      return say("Those pads are already connected.", true);
    const from = start;
    start = null;
    const previous = selectedSignal;
    selectedSignal = signal;
    if (!apply({ ...drawing, wires: [...drawing.wires, { id: crypto.randomUUID(), signal, from, to: point }] })) {
      start = from;
      selectedSignal = previous;
      render();
    }
  }

  function cancel() {
    start = null;
    dragPoint = null;
    moving = false;
    hoveredWire = null;
    say();
    render();
  }

  function shape(part) {
    const { width, height } = footprintSize(part, library);
    const { x, y } = displayPart(part);
    const [bodyWidth, bodyHeight] = library[part.type].bodyMillimeters?.map((mm) => mm / pitchMillimeters) ?? [
      width - 0.06,
      height - 0.06,
    ];
    const body = place(
      element("div"),
      gridPosition({
        x: x + (width - 1 - bodyWidth) / 2,
        y: y + (height - 1 - bodyHeight) / 2,
      }),
    );
    body.className = "prototype-part";
    body.dataset.type = part.type;
    body.dataset.turns = part.turns ?? 0;
    body.toggleAttribute("data-external", !onBoard(part));
    body.toggleAttribute("data-selected", selected === part.id);
    body.style.width = `${(bodyWidth * 100) / boardSize.width}%`;
    body.style.height = `${(bodyHeight * 100) / planeHeight}%`;
    const title = element("span", onBoard(part) ? (library[part.type].mark ?? partName(part)) : partName(part));
    title.className = "prototype-part-title";
    body.append(title);
    return body;
  }

  function wireRoute(wire, index) {
    const a = coordinates(wire.from);
    const b = coordinates(wire.to);
    if (a.x === b.x || a.y === b.y) return [a, b];
    if (wire.from.edge === top && wire.to.edge === bottom) {
      const x = wire.signal === net.ground ? 0.65 : boardSize.width - 0.65;
      const firstY = a.y + 0.47,
        lastY = b.y - 0.52;
      return [a, { x: a.x, y: firstY }, { x, y: firstY }, { x, y: lastY }, { x: b.x, y: lastY }, b];
    }
    const shift = ((index % 5) - 2) * 0.17;
    const y = (a.y + b.y) / 2 + shift;
    return [a, { x: a.x, y }, { x: b.x, y }, b];
  }

  function requiresMeasurement(point) {
    return "part" in point && !onBoard(partById(point.part));
  }

  function drawWires() {
    const apart = $("isolate").checked;
    traces.replaceChildren(
      ...drawing.wires.flatMap((wire, index) => {
        if (apart && wire.signal !== selectedSignal) return [];
        const path = document.createElementNS(svgNamespace, "path");
        path.setAttribute(
          "d",
          wireRoute(wire, index)
            .map(({ x, y }, step) => `${step ? "L" : "M"}${x} ${y}`)
            .join(" "),
        );
        path.style.setProperty("--signal", nets[wire.signal].color);
        path.classList.toggle("selected", wire.signal === selectedSignal);
        path.classList.toggle("highlight", wire.id === hoveredWire);
        path.classList.toggle("prototype-lead", [wire.from, wire.to].some(requiresMeasurement));
        path.dataset.signal = wire.signal;
        return [path];
      }),
    );
    if (start && dragPoint) {
      const from = coordinates(start);
      const path = document.createElementNS(svgNamespace, "path");
      path.setAttribute("d", `M${from.x} ${from.y} L${dragPoint.x} ${dragPoint.y}`);
      path.style.setProperty("--signal", nets[selectedSignal].color);
      path.classList.add("selected", "prototype-preview");
      traces.append(path);
    }
  }

  function renderWires() {
    wireList.replaceChildren();
    const active = drawing.wires.filter(({ signal }) => signal === selectedSignal);
    if (!active.length) wireList.append(element("p", "No jumpers on this signal."));
    for (const wire of active) {
      const control = button("×");
      const description = `${name(wire.from, true)} → ${name(wire.to, true)}`;
      control.setAttribute("aria-label", "Remove jumper " + description);
      control.title = control.getAttribute("aria-label");
      control.onclick = () => {
        hoveredWire = null;
        apply({ ...drawing, wires: drawing.wires.filter((item) => item.id !== wire.id) });
      };
      const item = element("div");
      item.className = "prototype-jumper";
      item.append(element("span", description), control);
      const highlight = (on) => {
        hoveredWire = on ? wire.id : null;
        drawWires();
      };
      item.onpointerenter = () => highlight(true);
      item.onpointerleave = () => highlight(false);
      control.onfocus = () => highlight(true);
      control.onblur = () => highlight(false);
      wireList.append(item);
    }
  }

  function render() {
    const hadFocus = pads.contains(document.activeElement);
    arrangeParts();
    wired.clear();
    for (const wire of drawing.wires) for (const pad of [wire.from, wire.to]) wired.set(pointKey(pad), wire.signal);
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
      const signal = wired.get(identity);
      if (signal) {
        node.dataset.signal = signal;
        node.style.setProperty("--signal", nets[signal].color);
      }
      const chosen = start && identity === pointKey(start);
      const fromSignal = start && wired.get(pointKey(start));
      if (start) {
        node.setAttribute("aria-pressed", String(chosen));
        node.classList.toggle("eligible", !chosen && (!fromSignal || !signal || signal === fromSignal));
      }
      node.onclick = () => pointChosen(point, position);
      node.onfocus = () => {
        for (const active of pads.querySelectorAll('[tabindex="0"]')) active.tabIndex = -1;
        node.tabIndex = 0;
        focusedPad = identity;
      };
      next.push(node);
      return node;
    };
    const partShapes = drawing.parts.map(shape);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const position = hole(x, y);
        const installed = terminalAt(position, drawing, library);
        const underPart = partShapes.some((_, index) => {
          const part = drawing.parts[index];
          const { width, height } = footprintSize(part, library);
          return onBoard(part) && x >= part.x && y >= part.y && x < part.x + width && y < part.y + height;
        });
        const point = installed ? pin(installed.part.id, installed.terminal.id) : position;
        const node = pad(point, position, gridPosition(position));
        node.toggleAttribute("data-under-part", underPart && !installed);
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
    for (const part of drawing.parts.filter((part) => !onBoard(part))) {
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
    if (externalPositions.size) {
      const title = place(element("span", "Off-board devices"), { x: boardSize.width / 2, y: boardSize.height + 1 });
      title.className = "prototype-offboard-heading";
      scales.push(title);
    }
    graphics.replaceChildren(...partShapes, ...scales);
    drawWires();
    renderWires();
    for (const control of palette.querySelectorAll("button"))
      control.setAttribute("aria-pressed", String(control.dataset.part === selected));
    const activePart = partById(selected);
    for (const id of ["rotate", "move"]) $(id).disabled = !activePart || !onBoard(activePart);
    $("remove").disabled = !activePart;
    $("mount").hidden = !activePart || library[activePart.type].externalOnly === true;
    $("mount").textContent = activePart && !onBoard(activePart) ? "Place on board" : "Move off board";
    $("cancel").hidden = !start && !moving;
    $("signal").textContent = `Jumper type · ${nets[selectedSignal].label}`;
    for (const control of $("signals").children)
      control.setAttribute("aria-pressed", String(control.dataset.signal === selectedSignal));
    $("instruction").textContent = moving
      ? "Pick the upper-left hole for this part."
      : start
        ? `${name(start, true)} → choose a highlighted pad.`
        : "Click two pads or drag between them to add a jumper.";
    board.classList.toggle("placing", moving);
  }

  function renderParts() {
    arrangeParts();
    palette.replaceChildren(
      ...drawing.parts.map((part) => {
        const item = button(partName(part));
        item.dataset.part = part.id;
        const position = element("small", onBoard(part) ? holeName(part) : "Off board");
        item.append(position);
        item.onclick = () => {
          selected = part.id;
          cancel();
        };
        return item;
      }),
    );
    render();
  }

  $("signals").replaceChildren(
    ...Object.entries(nets).map(([signal, { label, color }]) => {
      const control = button(label);
      control.dataset.signal = signal;
      control.style.setProperty("--signal", color);
      on(control, "click", () => {
        selectedSignal = signal;
        signalPicker.open = false;
        $("signal").focus();
        cancel();
      });
      return control;
    }),
  );
  const padButton = (node) => node?.closest(".prototype-pad");
  const choosePad = (node) => {
    const point = JSON.parse(node.dataset.pad);
    pointChosen(point, node.dataset.x === undefined ? null : hole(Number(node.dataset.x), Number(node.dataset.y)));
  };
  bindWireDrag(
    board,
    {
      connector: padButton,
      canStart: () => !start && !moving,
      begin: choosePad,
      move(event) {
        const box = board.getBoundingClientRect();
        dragPoint = {
          x: ((event.clientX - box.left) * boardSize.width) / box.width,
          y: ((event.clientY - box.top) * planeHeight) / box.height,
        };
        drawWires();
      },
      finish(target) {
        dragPoint = null;
        if (target) choosePad(target);
        else cancel();
        drawWires();
      },
      cancel,
    },
    { signal: controller.signal },
  );
  on($("isolate"), "change", drawWires);
  on($("cancel"), "click", cancel);
  function choosePosition() {
    start = null;
    moving = true;
    say();
    render();
    pads.querySelector("[data-x][data-y]").focus();
  }
  on($("move"), "click", choosePosition);
  on($("mount"), "click", () => {
    const part = partById(selected);
    if (!onBoard(part)) return choosePosition();
    start = null;
    moving = false;
    const parts = drawing.parts.map((item) => (item === part ? { id: part.id, type: part.type } : item));
    if (apply({ ...drawing, parts })) renderParts();
  });
  on($("rotate"), "click", () => {
    const part = partById(selected);
    const turns = part.type === "pico" ? (part.turns + 2) % 4 : (part.turns + 1) % 4;
    start = null;
    if (positionPart(part, part.x, part.y, turns)) renderParts();
  });
  on($("remove"), "click", () => {
    const removed = selected;
    start = null;
    moving = false;
    const parts = drawing.parts.filter((part) => part.id !== removed);
    const wires = drawing.wires.filter(({ from, to }) => from.part !== removed && to.part !== removed);
    selected = parts[0]?.id ?? null;
    if (apply({ parts, wires })) renderParts();
  });
  function addPart(type) {
    const id = crypto.randomUUID();
    if (library[type].externalOnly || $("external").checked) {
      selected = id;
      start = null;
      moving = false;
      if (apply({ ...drawing, parts: [...drawing.parts, { id, type }] })) renderParts();
      return;
    }
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < columns; x++) {
        const part = { id, type, x, y, turns: 0 };
        if (!fits(part, drawing.parts, layout, library)) continue;
        const next = { ...drawing, parts: [...drawing.parts, part] };
        try {
          validateDrawing(next, layout, library, nets);
        } catch {
          continue;
        }
        selected = id;
        start = null;
        moving = false;
        if (apply(next)) renderParts();
        return;
      }
    say("There is no open area for this footprint.", true);
  }
  $("library").replaceChildren(
    ...Object.entries(library).map(([type, { label, externalOnly }]) => {
      const text = externalOnly ? `${label} · Off board` : label;
      if (Object.hasOwn(catalog, type)) return addPartButton(type, text, () => addPart(type));
      const control = button(text);
      on(control, "click", () => addPart(type));
      return control;
    }),
  );

  function replaceLayout(next, message) {
    selected = next.parts[0]?.id ?? null;
    selectedSignal = net.pwm;
    start = null;
    dragPoint = null;
    moving = false;
    hoveredWire = null;
    signalPicker.open = false;
    $("isolate").checked = false;
    if (apply(next, message)) renderParts();
  }
  on($("reset"), "click", () => {
    if (!confirm("Clear all parts and jumpers from this layout?")) return;
    replaceLayout({ parts: [], wires: [] }, "Layout cleared.");
  });
  on($("starter"), "click", () => {
    if (!confirm("Replace this drawing with the starter layout?")) return;
    replaceLayout(starterDrawing(layout, header), "Starter layout loaded.");
  });
  on($("import"), "click", () => $("file").click());
  on($("file"), "change", async () => {
    const file = $("file").files[0];
    $("file").value = "";
    if (!file) return;
    try {
      const imported = validateDrawing(JSON.parse(await file.text()), layout, library, nets);
      if (controller.signal.aborted) return;
      replaceLayout(imported, "Layout imported.");
    } catch (error) {
      if (!controller.signal.aborted) say(error.message, true);
    }
  });
  function download(filename, type, data) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const link = element("a");
    link.download = filename;
    link.href = url;
    link.click();
    URL.revokeObjectURL(url);
  }
  on($("export"), "click", () =>
    download("prototype-board.json", "application/json", JSON.stringify(drawing, null, 2)),
  );
  on($("wire-lengths"), "click", () => {
    const { allowanceMillimeters, cutIncrementMillimeters } = layout.wireLengths;
    const rows = [["Signal", "From", "To", "Route (mm)", "Cut (mm)", "Basis"]];
    for (const [index, wire] of drawing.wires.entries()) {
      const from = name(wire.from);
      const to = name(wire.to);
      if ([wire.from, wire.to].some(requiresMeasurement)) {
        rows.push([nets[wire.signal].label, from, to, "", "", "Measure installed off-board lead"]);
        continue;
      }
      const points = wireRoute(wire, index);
      const route = points.slice(1).reduce((length, point, step) => {
        const prior = points[step];
        return length + Math.hypot(point.x - prior.x, point.y - prior.y) * pitchMillimeters;
      }, 0);
      const cut = Math.ceil((route + allowanceMillimeters) / cutIncrementMillimeters) * cutIncrementMillimeters;
      rows.push([
        nets[wire.signal].label,
        from,
        to,
        route.toFixed(1),
        cut,
        `Estimated at ${pitchMillimeters} mm pitch · ${allowanceMillimeters} mm added per wire`,
      ]);
    }
    const quote = (value) => '"' + String(value).replaceAll('"', '""') + '"';
    download(
      "prototype-wire-lengths.csv",
      "text/csv;charset=utf-8",
      rows.map((row) => row.map(quote).join(",")).join("\r\n"),
    );
  });

  on(pads, "keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      cancel();
      return;
    }
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!Object.hasOwn(moves, event.key)) return;
    const active = event.target;
    if (!active.dataset.pad) return;
    event.preventDefault();
    event.stopPropagation();
    const [dx, dy] = moves[event.key];
    const current = JSON.parse(active.dataset.pad);
    if (active.hasAttribute("data-external")) {
      const external = [...pads.querySelectorAll("[data-external]")];
      const next = external[external.indexOf(active) + dx + dy];
      (next ?? pads.querySelector('[data-edge="bottom"]'))?.focus();
      return;
    }
    if ("edge" in current && current.edge === bottom && dy > 0) {
      pads.querySelector("[data-external]")?.focus();
      return;
    }
    if ("edge" in current && dx) {
      const next = [...pads.children].find(
        (button) => button.dataset.pad === pointKey(contact(current.edge, current.number + dx)),
      );
      next?.focus();
      return;
    }
    let x = "edge" in current ? Math.round(contactPosition(current).x - x0) : Number(active.dataset.x);
    let y = "edge" in current ? (current.edge === top ? -1 : rows) : Number(active.dataset.y);
    while (true) {
      x += dx;
      y += dy;
      if (y < 0 || y >= rows) {
        const edge = y < 0 ? top : bottom;
        const number = Math.round(x - inset) + 1;
        pads.querySelector(`[data-edge="${edge}"][data-coordinate="${contactName(contact(edge, number))}"]`)?.focus();
        break;
      }
      if (x < 0 || x >= columns) break;
      const target = pads.querySelector(`[data-x="${x}"][data-y="${y}"]`);
      if (target) {
        target.focus();
        break;
      }
    }
  });

  board.style.setProperty("--board-width", boardSize.width);
  $("plate").style.width = `${(widthMillimeters * 100) / (pitchMillimeters * boardSize.width)}%`;
  $("dimensions").textContent =
    `${widthMillimeters} × ${heightMillimeters} mm · ${columns} × ${rows} through-holes · ${contactsPerEdge} contacts per edge · ${pitchMillimeters} mm pitch`;
  $("isolate").checked = false;
  signalPicker.open = false;
  renderParts();
  return () => {
    controller.abort();
    pads.replaceChildren();
    palette.replaceChildren();
    traces.replaceChildren();
    graphics.replaceChildren();
    wireList.replaceChildren();
    say();
  };
}
