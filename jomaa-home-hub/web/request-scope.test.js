import assert from "node:assert/strict";
import test from "node:test";
import { createJsonClient } from "./json-client.js";
import { RequestScope } from "./request-scope.js";

test("replacement retires a request before abort listeners run", () => {
  const scope = new RequestScope();
  const inventory = scope.operation();
  const older = inventory.begin();
  const detail = scope.operation().begin();
  older.signal.addEventListener("abort", () => assert.equal(older.isCurrent(), false));
  const newer = inventory.begin();
  older.finish();
  assert.equal(newer.isCurrent(), true);
  assert.equal(detail.isCurrent(), true);
  scope.reset();
  assert.equal(newer.signal.aborted, true);
  assert.equal(detail.signal.aborted, true);
});

test("cancelling one operation preserves other requests and a replacement started by its abort listener", () => {
  const scope = new RequestScope();
  const inventory = scope.operation();
  const current = inventory.begin();
  const independent = scope.operation().begin();
  let replacement;
  current.signal.addEventListener("abort", () => {
    assert.equal(current.isCurrent(), false);
    replacement = inventory.begin();
  });
  inventory.cancel();
  current.finish();
  assert.ok(current.signal.aborted);
  assert.ok(replacement.isCurrent());
  assert.ok(independent.isCurrent());
  assert.equal(independent.signal.aborted, false);
});

test("finishing releases ownership without aborting a completed request", () => {
  const scope = new RequestScope();
  const inventory = scope.operation();
  const finished = inventory.begin();
  finished.finish();
  scope.reset();
  assert.equal(finished.isCurrent(), false);
  assert.equal(finished.signal.aborted, false);
});

test("reset retires old requests before listeners can start work in the next scope", () => {
  const scope = new RequestScope();
  const inventory = scope.operation();
  const oldInventory = inventory.begin();
  const oldDetails = scope.operation().begin();
  let newInventory;
  oldInventory.signal.addEventListener("abort", () => {
    assert.equal(oldDetails.isCurrent(), false);
    newInventory = inventory.begin();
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

test("superseded operations cannot publish a result, an error or a busy-state change", async () => {
  const operation = new RequestScope().operation();
  const stale = () => assert.fail("superseded request reached a callback");
  const first = Promise.withResolvers(),
    second = Promise.withResolvers();
  const oldRead = operation.run(() => first.promise, stale, stale, stale);
  const oldFailure = operation.run(() => second.promise, stale, stale, stale);
  let completed = 0;
  const current = operation.run(
    async (signal, request) => {
      assert.equal(signal, request.signal);
      return 3;
    },
    (value) => value + 1,
    undefined,
    () => completed++,
  );
  first.resolve(1);
  second.reject(new Error("obsolete"));
  assert.deepEqual(await Promise.all([oldRead, oldFailure, current]), [undefined, undefined, 4]);
  assert.equal(completed, 1);
});

test("an active operation propagates failures and releases its request", async () => {
  const operation = new RequestScope().operation();
  let handle;
  await assert.rejects(
    operation.run((signal, request) => {
      handle = request;
      throw new Error("failed");
    }),
    /failed/,
  );
  assert.equal(handle.isCurrent(), false);
});

test("HTTP detail is independent of the transport's fallback text", async () => {
  const messages = [undefined, "Request failed"];
  for (const detail of messages) {
    const client = createJsonClient({ fetch: async () => Response.json({ error: detail }, { status: 403 }) });
    await assert.rejects(client.session(), { message: "Request failed", detail, status: 403 });
  }
});
