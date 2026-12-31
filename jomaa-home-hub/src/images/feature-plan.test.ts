import assert from "node:assert/strict";
import test from "node:test";
import { PicoFeature } from "../pico-pins.js";
import { wiringCatalog } from "../pico-wiring.js";
import { FeaturePlan } from "./feature-plan.js";

test("the editor keeps a button while an output remains and leaves the saved choices intact", () => {
  const { features } = wiringCatalog();
  const { Fan, Button, Strip, Wifi, Health } = PicoFeature;
  const both = FeaturePlan.restore(features, [Button, Fan, Strip]);
  assert.ok(both.has(Health) && both.has(Wifi));
  const standalone = both.change(Wifi, false);
  assert.ok(!standalone.has(Fan) && !standalone.has(Health));
  assert.ok(standalone.has(Button) && standalone.has(Strip));
  assert.ok(standalone.canFlash);
  assert.ok(!standalone.change(Strip, false).has(Button));
  assert.ok(both.has(Fan) && both.has(Strip));
  assert.throws(() => new FeaturePlan(features, [Button]).forFlash(), /output/);
  assert.throws(() => new FeaturePlan(features, [Fan]).forFlash(), /required/);
});
