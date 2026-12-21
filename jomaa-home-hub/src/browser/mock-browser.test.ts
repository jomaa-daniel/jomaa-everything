import assert from "node:assert/strict";
import { test } from "node:test";
import { MockNetwork, mockHubSession, type MockRequest } from "./mock-browser.js";

const fixture = { id: "lamp", brightness: 20 };
const request = (path: string, method = "GET", body: unknown = null): MockRequest => ({
  url: new URL(path, "http://fixture.invalid"),
  method,
  body,
  headers: {},
});

test("an installed module can override one branch of a gateway and record structured requests", async () => {
  const network = new MockNetwork([
    { name: "inventory", routes: [{ path: /^\/api\/targets/, respond: () => ({ json: [fixture] }) }] },
    {
      name: "command",
      routes: [
        {
          method: "POST",
          path: "/api/targets/lamp/command",
          respond: ({ body, url }) => ({ json: { input: body, node: url.searchParams.get("node") } }),
        },
      ],
    },
  ]);
  const command = request("/api/targets/lamp/command?node=home", "POST", { on: true });
  assert.deepEqual(await network.dispatch(request("/api/targets")), { json: [fixture] });
  assert.deepEqual(await network.dispatch(command), { json: { input: { on: true }, node: "home" } });
  assert.equal(network.requests[1], command);
  network.assertComplete();
});

test("one test can make the same endpoint recover without changing unrelated modules", async () => {
  const network = new MockNetwork([mockHubSession()]);
  await network.dispatch(request("/api/logout", "POST"));
  assert.equal((await network.dispatch(request("/api/session"))).status, 401);
  network.use({
    name: "delegated account",
    routes: [{ path: "/api/session", respond: () => ({ json: { owner: false, scopes: ["devices"] } }) }],
  });
  assert.deepEqual(await network.dispatch(request("/api/session")), {
    json: { owner: false, scopes: ["devices"] },
  });
  assert.deepEqual(await network.dispatch(request("/api/prefetch")), { json: { pages: [], concurrency: 1 } });
});

test("missing and external routes produce failures instead of reaching a house", async () => {
  const network = new MockNetwork([]);
  const unknown = request("/api/unknown");
  assert.equal((await network.dispatch(unknown)).status, 501);
  network.block("GET", new URL("https://outside.invalid/resource"));
  assert.throws(() => {
    network.assertComplete();
  }, /unexpected networking/);
});
