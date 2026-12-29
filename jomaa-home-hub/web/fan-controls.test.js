import assert from "node:assert/strict";
import { test } from "node:test";
import { fanChoices, readFanControls } from "./ui/board/fan-controls.js";

test("fan choices round-trip the drawing format and send booleans to the simulator", () => {
  for (const [mode, automatic] of [
    ["auto", true],
    ["manual", false],
  ]) {
    for (const [polarity, pwmInverted] of [
      ["normal", false],
      ["inverted", true],
    ]) {
      const choices = fanChoices(mode, pwmInverted);
      assert.deepEqual(choices, { mode, polarity });
      assert.deepEqual(readFanControls(choices.mode, choices.polarity), { automatic, pwmInverted });
    }
  }
});

test("only omitted drawing choices get defaults and invalid inputs block simulation", () => {
  assert.deepEqual(fanChoices(), { mode: "auto", polarity: "normal" });
  for (const value of [null, 0, "", "other", "false", {}, ["auto"]]) {
    assert.equal(fanChoices(value, true).mode, null);
    assert.equal(fanChoices("manual", value).polarity, null);
    assert.equal(readFanControls(value, "inverted"), null);
    assert.equal(readFanControls("auto", value), null);
  }
  assert.equal(readFanControls(undefined, "normal"), null);
  assert.equal(readFanControls("auto", undefined), null);
});
