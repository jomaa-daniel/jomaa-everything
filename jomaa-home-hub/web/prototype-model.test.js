import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { components, picoParts } from "./circuit.js";
import { wiringGroups } from "../dist/pico-pins.js";
import { picoHeader } from "../dist/pico-wiring.js";
import {
  PrototypeBoard,
  footprints,
  signals,
  starterDrawing,
  validateDrawing,
  footprintBody,
  terminalPosition,
  fits,
  contact,
  bottom,
  pin,
  net,
} from "./prototype-model.js";

const config = JSON.parse(readFileSync(new URL("../prototype-board.json", import.meta.url)));
const library = footprints(config, picoHeader, { ...components, ...picoParts });
const nets = signals(config);

test("prototype starter uses one PWM junction and independent tach returns", () => {
  const drawing = validateDrawing(starterDrawing(config, picoHeader), config, library, nets);
  const pwm = drawing.wires.filter(({ signal }) => signal === net.pwm);
  assert.equal(pwm.length, 4);
  for (let fan = 0; fan < 3; fan++) {
    assert.deepEqual(pwm[fan + 1].from, pwm[0].to);
    assert.deepEqual(pwm[fan + 1].to, contact(bottom, 4 * (fan + 1)));
    const [fromPico, fromFan] = drawing.wires.filter(({ signal }) => signal === "tach" + (fan + 1));
    assert.deepEqual(fromPico.from, pin("pico", picoHeader.indexOf(config.starter.tachGpios[fan]) + 1));
    assert.deepEqual(fromPico.to, fromFan.from);
    assert.deepEqual(fromFan.to, contact(bottom, 4 * fan + 3));
  }
  drawing.wires.push({ id: "short", signal: "tach2", from: { number: 3, edge: bottom }, to: contact(bottom, 7) });
  assert.throws(() => validateDrawing(drawing, config, library, nets), /Different signals share a solder pad/);
});

test("every Pico Debug palette part can be added as a physical footprint or an external device", () => {
  assert.deepEqual(new Set(Object.keys(picoParts)), new Set(wiringGroups));
  const sharedKinds = wiringGroups.concat(
    Object.entries(components)
      .filter(([, part]) => !part.inline)
      .map(([kind]) => kind),
  );
  for (const type of new Set(sharedKinds)) {
    assert.ok(library[type], type);
    const part = { id: type, type };
    assert.doesNotThrow(() => validateDrawing({ parts: [part], wires: [] }, config, library, nets));
  }
  const fan = { id: "fan", type: "fan", x: 0, y: 0, turns: 0 };
  assert.throws(
    () => validateDrawing({ parts: [fan], wires: [] }, config, library, nets),
    /invalid footprint or position/,
  );
});

test("the Adafruit sensor has its eight-pin header and clears the Pico at the starter rotation", () => {
  const { parts } = starterDrawing(config, picoHeader);
  const sensor = parts.find(({ type }) => type === "sensor");
  const { pins } = library.sensor;
  assert.deepEqual(
    pins.map(({ label }) => label),
    ["VDD", "GND", "SCL", "SDA", "Alert", "A0", "A1", "A2"],
  );
  assert.deepEqual(
    pins.map((terminal) => terminalPosition(sensor, terminal, library)),
    Array.from({ length: 8 }, (_, i) => ({ x: sensor.x + 4, y: sensor.y + 7 - i })),
  );
  const pitch = config.grid.pitchMillimeters;
  const body = footprintBody(sensor, library, pitch);
  assert.equal(body.width * pitch, 12.7);
  assert.equal(body.height * pitch, 20.32);
  assert.ok(fits(sensor, parts, config, library));
  assert.ok(!fits({ ...sensor, turns: 1 }, parts, config, library));
});

test("prototype board configuration documents every setting", () => {
  const doc = readFileSync(new URL("../prototype-board.md", import.meta.url), "utf8");
  function verify(value, parent = "") {
    for (const [key, data] of Object.entries(value)) {
      const name = parent ? parent + "." + key : key;
      assert.ok(doc.includes("`" + name + "`") || doc.includes("`" + key + "`"), name);
      if (data && typeof data === "object" && !Array.isArray(data)) verify(data, name);
      if (Array.isArray(data) && data.some((item) => item?.id)) for (const terminal of data) verify(terminal);
    }
  }
  verify(config);
});

test("a rejected jumper or footprint leaves the board and its assignments unchanged", () => {
  const board = new PrototypeBoard(config, picoHeader, { ...components, ...picoParts });
  const saved = structuredClone(board.drawing);
  const fan = board.drawing.wires.find((wire) => wire.signal === net.pwm);
  const ground = board.drawing.wires.find((wire) => wire.signal === net.ground);
  const sensor = board.part("sensor");
  const location = terminalPosition(sensor, board.library.sensor.pins[0], board.library);
  assert.throws(() => board.connect(fan.to, fan.from, net.pwm), /already connected/);
  assert.throws(() => board.connect(fan.to, ground.to, net.ground), /Different signals/);
  assert.throws(() => board.position(sensor, () => ({ x: 0, y: 0 })), /overlap/);
  assert.deepEqual(board.drawing, saved);
  assert.equal(board.signalAt(fan.to), net.pwm);
  assert.equal(board.signalAt(ground.to), net.ground);
  assert.equal(board.atHole(location).part, sensor);

  board.unmount(sensor);
  assert.equal(board.atHole(location)?.terminal, undefined);
  board.replace(saved);
  assert.equal(board.atHole(location).terminal.id, board.library.sensor.pins[0].id);
});

test("imported jumpers follow the same pad and signal rules as interactive wiring", () => {
  const board = new PrototypeBoard(config, picoHeader, { ...components, ...picoParts });
  const saved = board.drawing;
  const first = saved.wires[0];
  for (const invalid of [
    { ...first, id: "extra", from: first.to, to: first.from },
    { ...first, from: { ...first.from, ...first.to } },
    { ...first, signal: [first.signal] },
    { ...first, signal: "unknown" },
    { ...first, id: "" },
  ]) {
    const wires = invalid.id === "extra" ? [...saved.wires, invalid] : [invalid];
    assert.throws(() => board.replace({ ...saved, wires }));
    assert.equal(board.drawing, saved);
  }
  for (const type of [["sensor"], "unknown"]) {
    assert.throws(() => board.replace({ parts: [{ id: "test", type }], wires: [] }));
    assert.equal(board.drawing, saved);
  }
  board.replace(structuredClone(saved));
  assert.deepEqual(board.drawing, saved);
});

test("a pending prototype move cannot overwrite the replacement board", () => {
  const board = new PrototypeBoard(config, picoHeader, { ...components, ...picoParts });
  const sensor = board.part("sensor");
  board.reset();
  const current = board.drawing;
  assert.throws(() => board.unmount(sensor));
  assert.equal(board.drawing, current);
});

test("restored parts obey the wire menu's insertion rules", async () => {
  const { validPart, rail } = await import("./circuit.js");
  const base = { id: "part-123", kind: "parallel" };
  assert.ok(validPart({ ...base, rail: rail.sda, signal: rail.sda }));
  assert.ok(validPart({ ...base, rail: rail.external, kind: "buck" }));
  for (const item of [
    base,
    { ...base, rail: "unknown" },
    { ...base, rail: rail.tach, signal: rail.tach },
    { ...base, rail: rail.sda, signal: rail.scl },
    { ...base, rail: rail.sda, kind: "buck" },
    { ...base, rail: rail.sda, kind: ["series"] },
    { ...base, rail: rail.sda, id: [base.id] },
  ])
    assert.equal(validPart(item), false);
});
