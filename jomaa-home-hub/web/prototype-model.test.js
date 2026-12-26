import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { picoHeader } from "../dist/pico-wiring.js";
import { footprints, signals, starterDrawing, validateDrawing, contact, bottom, pin, net } from "./prototype-model.js";

const config = JSON.parse(readFileSync(new URL("../prototype-board.json", import.meta.url)));
const library = footprints(config, picoHeader);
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
