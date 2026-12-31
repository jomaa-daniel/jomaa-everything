import { net, top, bottom, terminalPosition, onBoard, pointKey, footprintBody, hole } from "/debug/prototype-model.js";

const x0 = 1.5,
  y0 = 2.65;
const gridPosition = ({ x, y }) => hole(x + x0, y + y0);
const columnName = (x) => String.fromCharCode(65 + x);
const holeName = ({ x, y }) => columnName(x) + (y + 1);
const contactName = ({ edge, number }) => (edge === top ? "T" : "B") + number;

export function prototypeGeometry(model) {
  const {
    library,
    config: { grid, wireLengths },
  } = model;
  const { columns, rows, pitchMillimeters: pitch } = grid;
  const inset = (columns - grid.contactsPerEdge) / 2;
  const boardSize = { width: columns + 2, height: rows + 4.5 };
  const external = new Map();
  const displayPart = (part) => external.get(part) ?? part;
  const contactPosition = ({ edge, number }) => hole(x0 + inset + number - 1, edge === top ? 1.1 : y0 + rows + 0.55);
  function partName(part) {
    const name = library[part.type].label;
    return external.has(part) ? name + " " + external.get(part).number : name;
  }
  function terminal(point) {
    const part = model.part(point.part);
    const pad = library[part.type].pins.find((item) => item.id === point.terminal);
    return { part, label: pad.label, location: terminalPosition(displayPart(part), pad, library) };
  }
  function name(point, short = false) {
    if ("part" in point) {
      const { part, label, location } = terminal(point);
      const mounted = onBoard(part);
      if (short && mounted) return label;
      return [partName(part), label, mounted ? holeName(location) : "Off board"].join(" · ");
    }
    if (!("edge" in point)) return holeName(point);
    const title = (point.edge === top ? "Top " : "Bottom ") + point.number;
    const signal = model.signalAt(point);
    if (short || !signal) return title;
    const known = model.labels.get(pointKey(point));
    const label = known?.signal === signal ? known.label : model.nets[signal].label;
    return title + " · " + label;
  }
  function coordinates(point) {
    if ("edge" in point) return contactPosition(point);
    return gridPosition("part" in point ? terminal(point).location : point);
  }
  function wireRoute({ from, to, signal }, index) {
    const a = coordinates(from),
      b = coordinates(to);
    if (a.x === b.x || a.y === b.y) return [a, b];
    if (from.edge === top && to.edge === bottom) {
      const x = signal === net.ground ? 0.65 : boardSize.width - 0.65;
      const enter = a.y + 0.47,
        leave = b.y - 0.52;
      return [a, hole(a.x, enter), hole(x, enter), hole(x, leave), hole(b.x, leave), b];
    }
    const y = (a.y + b.y) / 2 + ((index % 5) - 2) * 0.17;
    return [a, hole(a.x, y), hole(b.x, y), b];
  }
  const offBoard = (point) => "part" in point && !onBoard(model.part(point.part));
  const requiresMeasurement = (wire) => offBoard(wire.from) || offBoard(wire.to);
  function measurements(wire, index) {
    if (requiresMeasurement(wire)) return null;
    const [start, ...rest] = wireRoute(wire, index);
    let prev = start,
      route = 0;
    for (const point of rest) {
      route += Math.hypot(point.x - prev.x, point.y - prev.y) * pitch;
      prev = point;
    }
    const { allowanceMillimeters, cutIncrementMillimeters: step } = wireLengths;
    return { route, cut: Math.ceil((route + allowanceMillimeters) / step) * step };
  }
  function placement(part, start, drop) {
    if (onBoard(part)) return () => hole(part.x + Math.round(drop.x - start.x), part.y + Math.round(drop.y - start.y));
    return (turns) => {
      const box = footprintBody({ type: part.type, turns, x: 0, y: 0 }, library, pitch);
      const center = gridPosition(box);
      return hole(Math.round(drop.x - center.x - box.width / 2), Math.round(drop.y - center.y - box.height / 2));
    };
  }
  let planeHeight = boardSize.height;
  function arrangeParts() {
    external.clear();
    let y = boardSize.height + 3 - y0;
    const counts = new Map();
    for (const part of model.drawing.parts) {
      if (onBoard(part)) continue;
      const spec = library[part.type];
      const number = 1 + (counts.get(spec) ?? 0);
      counts.set(spec, number);
      external.set(part, { ...part, x: Math.floor((columns - spec.width) / 2), y, number });
      y += spec.height + 2.5;
    }
    planeHeight = y + y0 - 1;
  }
  return {
    x0,
    y0,
    inset,
    boardSize,
    get planeHeight() {
      return planeHeight;
    },
    arrangeParts,
    placement,
    displayPart,
    partName,
    name,
    coordinates,
    gridPosition,
    contactPosition,
    holeName,
    contactName,
    columnName,
    requiresMeasurement,
    measurements,
    wireRoute,
    colorFor: (wire) => wire.color ?? model.nets[wire.signal].color,
    endpoints: ({ from, to }) => name(from, true) + " → " + name(to, true),
  };
}
