import {
  net,
  top,
  bottom,
  footprintSize,
  terminalPosition,
  onBoard,
  pointKey,
  footprintBody,
} from "/debug/prototype-model.js";
export function prototypeGeometry(model) {
  const { config: layout, library, nets, labels } = model;
  const { columns, rows, contactsPerEdge, pitchMillimeters } = layout.grid;
  const boardSize = { width: columns + 2, height: rows + 4.5 };
  const inset = (columns - contactsPerEdge) / 2;
  const x0 = 1.5;
  const y0 = 2.65;
  const columnName = (index) => String.fromCharCode(65 + index);
  const holeName = ({ x, y }) => columnName(x) + (y + 1);
  const contactName = ({ edge, number }) => (edge === top ? "T" : "B") + number;
  const contactDescription = ({ edge, number }) => `${edge === top ? "Top" : "Bottom"} ${number}`;
  const contactPosition = ({ edge, number }) => ({
    x: x0 + inset + number - 1,
    y: edge === top ? 1.1 : y0 + rows + 0.55,
  });
  const gridPosition = ({ x, y }) => ({ x: x0 + x, y: y0 + y });

  const externalPositions = new Map();
  let planeHeight = boardSize.height;
  function arrangeParts() {
    externalPositions.clear();
    const counts = new Map();
    let row = boardSize.height + 3 - y0;
    for (const part of model.drawing.parts.filter((part) => !onBoard(part))) {
      const { width, height } = footprintSize(part, library);
      const number = (counts.get(part.type) ?? 0) + 1;
      counts.set(part.type, number);
      externalPositions.set(part.id, { x: Math.floor((columns - width) / 2), y: row, number });
      row += height + 2.5;
    }
    planeHeight = row + y0 - 1;
  }
  const partById = (id) => model.drawing.parts.find((part) => part.id === id);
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
      const signal = model.signalAt(point);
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

  const colorFor = (wire) => wire.color ?? nets[wire.signal].color;
  const endpoints = (wire) => `${name(wire.from, true)} → ${name(wire.to, true)}`;

  function placement(part, origin, target) {
    if (onBoard(part)) {
      const candidate = {
        ...part,
        x: part.x + Math.round(target.x - origin.x),
        y: part.y + Math.round(target.y - origin.y),
      };
      return model.fits(candidate) ? candidate : null;
    }
    return [0, 1, 2, 3]
      .map((turns) => {
        const { x, y, width, height } = footprintBody({ ...part, x: 0, y: 0, turns }, library, pitchMillimeters);
        return {
          ...part,
          turns,
          x: Math.round(target.x - x0 - x - width / 2),
          y: Math.round(target.y - y0 - y - height / 2),
        };
      })
      .find((candidate) => model.fits(candidate));
  }
  function measurements(wire, index) {
    if ([wire.from, wire.to].some(requiresMeasurement)) return null;
    const points = wireRoute(wire, index);
    const route = points
      .slice(1)
      .reduce(
        (length, point, i) => length + Math.hypot(point.x - points[i].x, point.y - points[i].y) * pitchMillimeters,
        0,
      );
    const { allowanceMillimeters, cutIncrementMillimeters } = layout.wireLengths;
    const cut = Math.ceil((route + allowanceMillimeters) / cutIncrementMillimeters) * cutIncrementMillimeters;
    return { route, cut };
  }
  return {
    boardSize,
    inset,
    x0,
    y0,
    arrangeParts,
    displayPart,
    partName,
    coordinates,
    name,
    wireRoute,
    requiresMeasurement,
    colorFor,
    endpoints,
    placement,
    measurements,
    holeName,
    columnName,
    contactName,
    contactPosition,
    gridPosition,
    get planeHeight() {
      return planeHeight;
    },
  };
}
