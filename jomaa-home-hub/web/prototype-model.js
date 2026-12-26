const kind = { pico: "pico", buck: "buck", sensor: "sensor", pullUp: "pullUp" };
export const net = {
  input: "input",
  ground: "ground",
  five: "five",
  sensorPower: "sensorPower",
  fanPower: "fanPower",
  sda: "sda",
  scl: "scl",
  pwm: "pwm",
  clock: "clock",
  data: "data",
  strip: "strip",
  analog: "analog",
  encoderSwitch: "encoderSwitch",
};
const powerNets = new Set([net.input, net.ground, net.five, net.sensorPower, net.fanPower]);
export const hasWireVoltage = (signal) => powerNets.has(signal);
const fanNets = (index) => "tach" + (index + 1);
export const hole = (x, y) => ({ x, y });
export const contact = (edge, number) => ({ edge, number });
export const pin = (part, terminal) => ({ part, terminal });
export const top = "top";
export const bottom = "bottom";
export function pointKey(point) {
  if ("part" in point) return JSON.stringify(pin(point.part, point.terminal));
  if ("edge" in point) return JSON.stringify(contact(point.edge, point.number));
  return JSON.stringify(hole(point.x, point.y));
}
const sameHole = (a, b) => a.x === b.x && a.y === b.y;

export const onBoard = (part) => ["x", "y", "turns"].some((key) => Object.hasOwn(part, key));

export function footprints(config, header, catalog) {
  const { width, height } = config.footprints.pico;
  const library = Object.fromEntries(
    Object.entries({ ...config.footprints, ...config.externalDevices }).map(([type, spec]) => [
      type,
      { ...spec, label: spec.label ?? catalog[type].name, mountable: Object.hasOwn(config.footprints, type) },
    ]),
  );
  return {
    ...library,
    pico: {
      ...library.pico,
      pins: header.map((gpio, index) => ({
        id: index + 1,
        label: typeof gpio === "number" ? "GP" + gpio : gpio,
        x: index < height ? 0 : width - 1,
        y: index < height ? index : header.length - index - 1,
      })),
    },
  };
}

export function signals(config) {
  return {
    [net.input]: { label: "Buck input +", color: "#ffaf72" },
    [net.ground]: { label: "Common ground", color: "#d0d9d9" },
    [net.five]: { label: "5 V to VSYS", color: "#f6a1b6" },
    [net.sensorPower]: { label: "3V3", color: "#fdcf88" },
    [net.fanPower]: { label: "Fan +12 V", color: "#ec885e" },
    [net.sda]: { label: "I²C SDA", color: "#5cdee9" },
    [net.scl]: { label: "I²C SCL", color: "#80b7fe" },
    [net.pwm]: { label: "Shared PWM", color: "#cfadff" },
    [net.clock]: { label: "Encoder CLK", color: "#faa96b" },
    [net.data]: { label: "Encoder DT", color: "#8eb2d9" },
    [net.strip]: { label: "LED data", color: "#d6a1fe" },
    [net.analog]: { label: "Analog", color: "#e3bbff" },
    [net.encoderSwitch]: { label: "Encoder switch", color: "#e6f291" },
    ...Object.fromEntries(
      config.starter.tachGpios.map((_, index) => [
        fanNets(index),
        { label: `Tach ${index + 1}`, color: ["#7ee5a9", "#c5e77a", "#51d5b9"][index] },
      ]),
    ),
  };
}

function fanContacts(index) {
  return Array.from({ length: 4 }, (_, offset) => contact(bottom, index * 4 + offset + 1));
}

export function contactLabels(config) {
  const { inputContacts, fanSupplyContacts, tachGpios } = config.starter;
  return new Map([
    ...[
      [net.input, "VIN +", "VIN GND", ...inputContacts],
      [net.fanPower, "FAN +12 V", "FAN GND", ...fanSupplyContacts],
    ].flatMap(([signal, positive, ground, first, second]) => [
      [pointKey(contact(top, first)), { label: positive, signal }],
      [pointKey(contact(top, second)), { label: ground, signal: net.ground }],
    ]),
    ...tachGpios.flatMap((_, index) =>
      fanContacts(index).map((pad, offset) => [
        pointKey(pad),
        {
          label: `Fan ${index + 1} ${["GND", "+12 V", "TACH", "PWM"][offset]}`,
          signal: [net.ground, net.fanPower, fanNets(index), net.pwm][offset],
        },
      ]),
    ),
  ]);
}

export function starterDrawing(config, header) {
  const placement = config.starter;
  const part = (type, [x, y, turns = 0], id = type) => ({ id, type, x, y, turns });
  const pullUps = placement.pullUps.map((xy, index) => part(kind.pullUp, xy, kind.pullUp + (index + 1)));
  const parts = [
    part(kind.pico, placement.pico),
    part(kind.buck, placement.buck),
    part(kind.sensor, placement.sensor),
    ...pullUps,
  ];
  const pico = (label) => pin(kind.pico, header.indexOf(label) + 1);
  const buck = (terminal) => pin(kind.buck, terminal);
  const sensor = (terminal) => pin(kind.sensor, terminal);
  const mainGround = pico("GND");
  const sensorGround = pin(kind.pico, header.lastIndexOf("GND") + 1);
  const power = pico("3V3");
  const [input, inputGround] = placement.inputContacts.map((number) => contact(top, number));
  const [fanSupply, fanGround] = placement.fanSupplyContacts.map((number) => contact(top, number));
  const junction = hole(...placement.pwmJunction);
  const wires = [];
  const connect = (signal, from, to) => wires.push({ id: String(wires.length + 1), signal, from, to });
  connect(net.input, input, buck("input"));
  connect(net.ground, inputGround, buck("inputGround"));
  connect(net.ground, buck("inputGround"), buck("outputGround"));
  connect(net.ground, buck("outputGround"), mainGround);
  connect(net.five, buck("output"), pico("VSYS"));
  connect(net.ground, mainGround, sensorGround);
  connect(net.ground, sensorGround, fanGround);
  connect(net.ground, sensorGround, sensor("ground"));
  connect(net.sensorPower, power, sensor("power"));
  connect(net.sda, pico(placement.sensorGpios[0]), sensor("sda"));
  connect(net.scl, pico(placement.sensorGpios[1]), sensor("scl"));
  connect(net.pwm, pico(placement.pwmGpio), junction);
  placement.tachGpios.forEach((gpio, index) => {
    const [groundPad, powerPad, tachPad, pwmPad] = fanContacts(index);
    const pullUp = pullUps[index].id;
    const signal = fanNets(index);
    connect(net.ground, fanGround, groundPad);
    connect(net.fanPower, fanSupply, powerPad);
    connect(net.pwm, junction, pwmPad);
    connect(signal, pico(gpio), pin(pullUp, "signal"));
    connect(signal, pin(pullUp, "signal"), tachPad);
    connect(net.sensorPower, power, pin(pullUp, "power"));
  });
  return { parts, wires };
}

export function footprintSize(part, library) {
  const { width, height } = library[part.type];
  return part.turns % 2 ? { width: height, height: width } : { width, height };
}

export function footprintBody(part, library, pitch) {
  const spec = library[part.type];
  const { width, height } = footprintSize(part, library);
  const turns = part.turns ?? 0;
  const [w, h] = spec.bodyMillimeters?.map((mm) => mm / pitch) ?? [spec.width - 0.06, spec.height - 0.06];
  const [dx, dy] = (spec.bodyCenterOffsetMillimeters ?? [0, 0]).map((mm) => mm / pitch);
  const [offsetX, offsetY] = [
    [dx, dy],
    [-dy, dx],
    [-dx, -dy],
    [dy, -dx],
  ][turns];
  const [bodyWidth, bodyHeight] = turns % 2 ? [h, w] : [w, h];
  return {
    x: part.x + (width - 1 - bodyWidth) / 2 + offsetX,
    y: part.y + (height - 1 - bodyHeight) / 2 + offsetY,
    width: bodyWidth,
    height: bodyHeight,
  };
}

export function terminalPosition(part, terminal, library) {
  const { width, height } = library[part.type];
  const { x, y } = terminal;
  const [dx, dy] = [
    [x, y],
    [height - y - 1, x],
    [width - x - 1, height - y - 1],
    [y, width - x - 1],
  ][part.turns ?? 0];
  return hole(part.x + dx, part.y + dy);
}

export function fits(part, parts, config, library) {
  const { width, height } = footprintSize(part, library);
  if (
    !library[part.type].mountable ||
    part.x < 0 ||
    part.y < 0 ||
    part.x + width > config.grid.columns ||
    part.y + height > config.grid.rows
  )
    return false;
  const pitch = config.grid.pitchMillimeters;
  const body = footprintBody(part, library, pitch);
  return parts.every((other) => {
    if (part.id === other.id || !onBoard(other)) return true;
    const adjacent = footprintBody(other, library, pitch);
    return (
      body.x + body.width <= adjacent.x ||
      adjacent.x + adjacent.width <= body.x ||
      body.y + body.height <= adjacent.y ||
      adjacent.y + adjacent.height <= body.y
    );
  });
}

export function terminalAt(point, drawing, library) {
  for (const part of drawing.parts) {
    if (!onBoard(part)) continue;
    const terminal = library[part.type].pins.find((item) => sameHole(terminalPosition(part, item, library), point));
    if (terminal) return { part, terminal };
  }
  return null;
}

function bound(value, limit) {
  return Number.isInteger(value) && value >= 0 && value < limit;
}

export function validateDrawing(drawing, config, library, nets) {
  if (!drawing || !Array.isArray(drawing.parts) || !Array.isArray(drawing.wires))
    throw new Error("Choose a prototype board file.");
  const ids = new Set();
  for (const part of drawing.parts) {
    if (
      !part ||
      typeof part.id !== "string" ||
      ids.has(part.id) ||
      !Object.hasOwn(library, part.type) ||
      (onBoard(part) &&
        (!library[part.type].mountable ||
          !bound(part.turns, 4) ||
          !bound(part.x, config.grid.columns) ||
          !bound(part.y, config.grid.rows)))
    )
      throw new Error("A part has an invalid footprint or position.");
    ids.add(part.id);
  }
  if (!drawing.parts.every((part) => !onBoard(part) || fits(part, drawing.parts, config, library)))
    throw new Error("Parts overlap or extend beyond the holes.");
  const validPoint = (point) => {
    if (!point || typeof point !== "object") return false;
    if ("part" in point) {
      const part = drawing.parts.find((item) => item.id === point.part);
      return part && library[part.type].pins.some((terminal) => terminal.id === point.terminal);
    }
    if ("edge" in point) {
      return (
        [top, bottom].includes(point.edge) &&
        Number.isInteger(point.number) &&
        bound(point.number - 1, config.grid.contactsPerEdge)
      );
    }
    return (
      bound(point.x, config.grid.columns) && bound(point.y, config.grid.rows) && !terminalAt(point, drawing, library)
    );
  };
  const wired = new Map();
  ids.clear();
  for (const wire of drawing.wires) {
    if (
      !wire ||
      typeof wire.id !== "string" ||
      ids.has(wire.id) ||
      !Object.hasOwn(nets, wire.signal) ||
      !validPoint(wire.from) ||
      !validPoint(wire.to) ||
      pointKey(wire.from) === pointKey(wire.to)
    )
      throw new Error("A jumper has an invalid pad or signal.");
    if (
      (wire.label !== undefined && typeof wire.label !== "string") ||
      (wire.color !== undefined && (typeof wire.color !== "string" || !/^#[0-9a-f]{6}$/i.test(wire.color))) ||
      (wire.voltage !== undefined && (!hasWireVoltage(wire.signal) || !Number.isFinite(wire.voltage)))
    )
      throw new Error("A jumper has invalid wire properties.");
    ids.add(wire.id);
    for (const point of [wire.from, wire.to]) {
      const key = pointKey(point);
      if (wired.has(key) && wired.get(key) !== wire.signal) throw new Error("Different signals share a solder pad.");
      wired.set(key, wire.signal);
    }
  }
  return drawing;
}
