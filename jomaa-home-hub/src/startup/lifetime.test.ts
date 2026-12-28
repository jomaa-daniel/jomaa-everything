import { test } from "node:test";
import assert from "node:assert/strict";
import { Lifetime } from "./lifetime.js";

test("an interrupted startup closes acquired resources once, including after a close failure", async () => {
  const life = new Lifetime();
  const closed: number[] = [];
  life.defer(() => {
    closed.push(1);
  });
  life.defer(() => {
    closed.push(2);
    throw new Error("close failed");
  });
  life.defer(async () => {
    await Promise.resolve();
    closed.push(3);
  });
  const first = life.stop();
  assert.equal(first, life.stop());
  assert.throws(() => {
    life.defer(() => undefined);
  }, /closing/);
  await assert.rejects(first, AggregateError);
  assert.deepEqual(closed, [3, 2, 1]);
});
