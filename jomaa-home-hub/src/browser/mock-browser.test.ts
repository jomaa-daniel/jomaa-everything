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

test("mock collection edits reject unknown actions without changing the inventory", async () => {
  const { createDeviceMocks } = await import("./device-mock-modules.js");
  const network = new MockNetwork(createDeviceMocks().modules);
  const path = "/api/manage";
  const before = structuredClone(await network.dispatch(request(path)));
  for (const action of ["group.create.extra", "type.create.extra", "group.unknown"]) {
    const response = await network.dispatch(request(path, "POST", { action, name: "Office" }));
    assert.equal(response.status, 400);
  }
  assert.deepEqual(await network.dispatch(request(path)), before);
  await network.dispatch(request(path, "POST", { action: "group.create", name: "Office" }));
  assert.notDeepEqual(await network.dispatch(request(path)), before);
  network.assertComplete();
});

test("mock USB and Wi-Fi writes validate the installed wiring before changing it", async () => {
  const { configurationMock } = await import("./pico-configuration-mock.js");
  const { wiringCatalog } = await import("../pico-wiring.js");
  const network = new MockNetwork([configurationMock()]);
  const wireless = "/api/devices/office-pico/configuration",
    usb = "/api/picos/runtime-usb/configuration";
  const before = structuredClone(await network.dispatch(request(wireless)));
  const { defaults } = wiringCatalog();
  const valid = { ...defaults, fan: { ...defaults.fan, enabled: true, pwm: 22 } };
  for (const path of [wireless, usb]) {
    for (const invalid of [{ fan: { pwm: 22 } }, { ...valid, sensor: { ...valid.sensor, address: 0 } }]) {
      assert.equal((await network.dispatch(request(path, "PUT", invalid))).status, 400);
    }
  }
  assert.deepEqual(await network.dispatch(request(wireless)), before);
  assert.equal((await network.dispatch(request(wireless, "PUT", valid))).status, 202);
  assert.equal((await network.dispatch(request(usb, "PUT", valid))).status ?? 200, 200);
  network.assertComplete();
});
