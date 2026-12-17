import assert from "node:assert/strict";
import test from "node:test";
import { createJsonClient } from "./json-client.js";
import { RequestScope } from "./request-scope.js";

test("replacement retires a request before abort listeners run", () => {
  const scope = new RequestScope();
  const older = scope.begin("inventory");
  const detail = scope.begin("detail");
  older.signal.addEventListener("abort", () => assert.equal(older.isCurrent(), false));
  const newer = scope.begin("inventory");
  older.finish();
  assert.equal(newer.isCurrent(), true);
  assert.equal(detail.isCurrent(), true);
  scope.reset();
  assert.equal(newer.signal.aborted, true);
  assert.equal(detail.signal.aborted, true);
});

test("finishing releases ownership without aborting a completed request", () => {
  const scope = new RequestScope();
  const finished = scope.begin("inventory");
  finished.finish();
  scope.reset();
  assert.equal(finished.isCurrent(), false);
  assert.equal(finished.signal.aborted, false);
});

test("reset retires old requests before listeners can start work in the next scope", () => {
  const scope = new RequestScope();
  const oldInventory = scope.begin("inventory");
  const oldDetails = scope.begin("details");
  let newInventory;
  oldInventory.signal.addEventListener("abort", () => {
    assert.equal(oldDetails.isCurrent(), false);
    newInventory = scope.begin("inventory");
  });
  scope.reset();
  oldInventory.finish();
  assert.equal(oldDetails.signal.aborted, true);
  assert.equal(newInventory.isCurrent(), true);
});

test("JSON transport routes the request and preserves HTTP status on a non-JSON error", async () => {
  const signal = new AbortController().signal;
  const client = createJsonClient({
    route: (path) => `/local${path}`,
    fetch: async (path, options) => {
      assert.equal(path, "/local/api/fixtures");
      assert.equal(options.method, "POST");
      assert.equal(options.body, '{"name":"sample"}');
      assert.equal(options.signal, signal);
      return new Response("<html></html>", { status: 403 });
    },
  });
  await assert.rejects(client.request("/api/fixtures", { method: "POST", body: { name: "sample" }, signal }), {
    status: 403,
  });
});
