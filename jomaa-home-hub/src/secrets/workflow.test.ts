import assert from "node:assert/strict";
import test from "node:test";
import { outcome, workflowRun } from "./workflow.js";
test("deployment feedback belongs to one run and one attempt", () => {
  const pending = workflowRun({
    id: 4,
    attempt: 2,
    url: "https://example.test/runs/4",
    status: "queued",
    conclusion: null,
  });
  const result = workflowRun({ ...pending, status: "completed", conclusion: "success" });
  assert.deepEqual(outcome(pending, result), { finished: true, succeeded: true, waiting: false });
  assert.deepEqual(outcome(pending, { ...result, attempt: 1 }), { waiting: true, finished: false, succeeded: false });
  for (const changed of [{ id: 8 }, { attempt: 3 }]) assert.throws(() => outcome(pending, { ...result, ...changed }));
  for (const invalid of [
    { status: "made-up" },
    { attempt: null },
    { status: "completed" },
    { url: "data:,x" },
    { conclusion: "success" },
  ])
    assert.throws(() => workflowRun({ ...pending, ...invalid }));
});
