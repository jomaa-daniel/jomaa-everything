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
  const contactPosition = ({ edge, number }) => {
    const y = edge === top ? 1.1 : y0 + rows + 0.55;
    return { x: x0 + inset + number - 1, y };
  };
  const gridPosition = ({ x, y }) => ({ x: x + x0, y: y + y0 });
  const externalPositions = new Map();
  let planeHeight = boardSize.height;
  function arrangeParts() {
    externalPositions.clear();
    const counts = new Map();
    let row = boardSize.height + 3 - y0;
    for (const part of model.drawing.parts) {
      if (onBoard(part)) continue;
      const { type, id } = part;
      const count = (counts.get(type) ?? 0) + 1;
      counts.set(type, count);
      const size = footprintSize(part, library);
      const x = Math.floor((columns - size.width) / 2);
      externalPositions.set(id, { x, y: row, number: count });
      row += size.height + 2.5;
    }
    planeHeight = row + y0 - 1;
  }
  function displayPart(part) {
    if (onBoard(part)) return part;
    return Object.assign({}, part, externalPositions.get(part.id));
  }
  function partName({ id, type }) {
    const external = externalPositions.get(id);
    const { label } = library[type];
    return external ? [label, external.number].join(" ") : label;
  }
  function mountedTerminal(point) {
    const part = model.part(point.part);
    const { pins } = library[part.type];
    const terminal = pins.find((pin) => pin.id === point.terminal);
    const placement = terminalPosition(displayPart(part), terminal, library);
    return { part, terminal, placement };
  }
  function coordinates(point) {
    if ("edge" in point) return contactPosition(point);
    const location = "part" in point ? mountedTerminal(point).placement : point;
    return gridPosition(location);
  }
  function name(point, short = false) {
    if ("edge" in point) {
      const description = contactDescription(point);
      if (short) return description;
      const signal = model.signalAt(point);
      const contact = labels.get(pointKey(point));
      const label = contact && contact.signal === signal ? contact.label : nets[signal]?.label;
      return label ? [description, label].join(" · ") : description;
    }
    if (!("part" in point)) return holeName(point);
    const { part, terminal, placement } = mountedTerminal(point);
    if (onBoard(part) && short) return terminal.label;
    const location = onBoard(part) ? holeName(placement) : "Off board";
    return [partName(part), terminal.label, location].join(" · ");
  }
  function wireRoute(wire, index) {
    const start = coordinates(wire.from),
      end = coordinates(wire.to);
    const points = [start];
    const leg = (x, y) => points.push({ x, y });
    if (start.x !== end.x && start.y !== end.y) {
      if (wire.from.edge === top && wire.to.edge === bottom) {
        const rail = wire.signal === net.ground ? 0.65 : boardSize.width - 0.65;
        for (const x of [start.x, rail]) leg(x, start.y + 0.47);
        for (const x of [rail, end.x]) leg(x, end.y - 0.52);
      } else {
        const lane = (start.y + end.y) / 2 + ((index % 5) - 2) * 0.17;
        for (const { x } of [start, end]) leg(x, lane);
      }
    }
    return points.concat(end);
  }

  function requiresMeasurement({ from, to }) {
    return [from, to].some((point) => "part" in point && !onBoard(model.part(point.part)));
  }
  const colorFor = (wire) => wire.color ?? nets[wire.signal].color;
  const endpoints = ({ from, to }) => [from, to].map((point) => name(point, true)).join(" → ");

  function placement(part, origin, target) {
    if (onBoard(part)) {
      const candidate = {
        ...part,
        x: part.x + Math.round(target.x - origin.x),
        y: part.y + Math.round(target.y - origin.y),
      };
      return model.fits(candidate) ? candidate : null;
    }
    for (let turns = 0; turns < 4; turns++) {
      const origin = { ...part, turns, x: 0, y: 0 };
      const body = footprintBody(origin, library, pitchMillimeters);
      const x = Math.round(target.x - x0 - body.x - body.width / 2);
      const y = Math.round(target.y - y0 - body.y - body.height / 2);
      const candidate = { ...part, turns, x, y };
      if (model.fits(candidate)) return candidate;
    }
  }
  function measurements(wire, index) {
    if (requiresMeasurement(wire)) return null;
    const points = wireRoute(wire, index);
    let route = 0;
    for (let i = 1; i < points.length; i++) {
      const current = points[i],
        previous = points[i - 1];
      route += Math.hypot(current.x - previous.x, current.y - previous.y) * pitchMillimeters;
    }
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
