import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { abortable } from "./nodes.js";

test("a finished Matter operation releases its cancellation listener on success and refusal", async () => {
  const { signal } = new AbortController();
  assert.equal(await abortable(Promise.resolve(1), signal), 1);
  assert.equal(getEventListeners(signal, "abort").length, 0);
  const failure = new Error("refused");
  await assert.rejects(abortable(Promise.reject(failure), signal), failure);
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("a pre-cancelled request takes precedence even when the library already rejected", async () => {
  const cancel = new Error("cancelled");
  await assert.rejects(abortable(Promise.reject(new Error("library")), AbortSignal.abort(cancel)), cancel);
});

test("a completed library result takes precedence over later cancellation in the same turn", async () => {
  const controller = new AbortController();
  const result = abortable(Promise.resolve(7), controller.signal);
  controller.abort();
  assert.equal(await result, 7);
});
