const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");

const controllerModule = import("./controller.mjs");
const gatewayModule = import("./hub-gateway.mjs");
const requestsModule = import("../../jomaa-home-hub/web/request-scope.js");
const clientModule = import("../../jomaa-home-hub/web/json-client.js");

const allFeatures = { brightness: true, color: true, colorTemperature: true };
const whiteFeatures = {
  brightness: true,
  color: false,
  colorTemperature: true,
};
const powerOnly = { brightness: false, color: false, colorTemperature: false };

const device = (id, features) => ({
  id,
  name: id,
  kind: "test",
  members: [],
  features,
});
const room = (id, members) => ({
  id,
  name: id,
  kind: "room",
  members,
  features: allFeatures,
});
const targets = [
  device("bulb", allFeatures),
  device("plug", powerOnly),
  device("white", whiteFeatures),
  room("room", ["bulb", "nested"]),
  room("nested", ["plug", "white"]),
];
const light = (on = true, brightness = 100) => ({
  on,
  brightness,
  colorTemperaturePct: 50,
});
const observation = (devices) => ({ devices, failed: {} });
const defaultObservation = () =>
  observation({ bulb: light(), plug: light(), white: light() });

const tick = () => new Promise((resolve) => setImmediate(resolve));
const http = (status, message) => Object.assign(new Error(message), { status });
const command = (id, changes) => ({ id, changes });

function deferred() {
  let resolve;
  let reject;
  const response = new Promise((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { response, resolve, reject };
}

class LightsGateway {
  calls = [];
  inventory = targets;
  observations = new Map([
    ["room", defaultObservation()],
    ["nested", observation({ plug: light(), white: light() })],
    ["bulb", observation({ bulb: light() })],
  ]);
  reads = new Map();
  commands = new Map();
  nextTargets = null;
  login = null;
  prepared = 0;

  prepare() {
    this.prepared++;
  }

  signIn() {
    return this.login?.response;
  }

  async targets({ signal }) {
    if (!this.nextTargets) return this.inventory;
    const next = this.nextTargets;
    this.nextTargets = null;
    next.signal = signal;
    return next.response;
  }

  async state(id, { signal }) {
    const read = this.reads.get(id);
    if (!read) return this.observations.get(id);
    this.reads.delete(id);
    read.signal = signal;
    return read.response;
  }

  async command(id, changes) {
    this.calls.push(command(id, changes));
    const sent = this.commands.get(id);
    if (!sent) return {};
    this.commands.delete(id);
    return sent.response;
  }

  holdRead(id) {
    const read = deferred();
    this.reads.set(id, read);
    return read;
  }

  holdCommand(id) {
    const sent = deferred();
    this.commands.set(id, sent);
    return sent;
  }
}

async function panel({ firstObservation, start = true } = {}) {
  const { LightsController } = await controllerModule;
  const { RequestScope } = await requestsModule;
  const gateway = new LightsGateway();
  if (firstObservation) gateway.observations.set("room", firstObservation);
  const controller = new LightsController({
    gateway,
    requests: new RequestScope(),
  });
  if (start) await controller.refresh();
  return { controller, gateway };
}

test("unsupported colors turn devices off and the panel shows the result", async () => {
  const { controller, gateway } = await panel();
  const changes = { on: true, color: "#ff0000" };
  await controller.command(changes);
  assert.deepEqual(gateway.calls, [
    command("bulb", changes),
    command("plug", { on: false }),
    command("white", { on: false }),
  ]);
  assert.equal(controller.state.devices.plug.on, false);
  assert.equal(controller.state.devices.white.on, false);
});

test("unsupported white temperature turns devices off", async () => {
  const { controller, gateway } = await panel();
  const changes = { on: true, colorTemperaturePct: 50 };
  await controller.command(changes);
  assert.deepEqual(gateway.calls, [
    command("bulb", changes),
    command("plug", { on: false }),
    command("white", changes),
  ]);
});

test("non-dimmable devices turn off below 50% and stay unchanged at 50% or above", async () => {
  for (const brightness of [10, 49, 50, 75, 100]) {
    const { controller, gateway } = await panel();
    const changes = { on: true, brightness };
    await controller.command(changes);
    assert.deepEqual(
      gateway.calls.filter(({ id }) => id === "plug"),
      brightness < 50 ? [command("plug", { on: false })] : [],
    );
    assert.deepEqual(
      gateway.calls.filter(({ id }) => id !== "plug"),
      [command("bulb", changes), command("white", changes)],
    );
    assert.equal(controller.state.devices.plug.on, brightness >= 50);
  }
});

test("brightness remains available when only a non-dimmable device is on", async () => {
  const { summarize } = await controllerModule;
  const { controller } = await panel({
    firstObservation: observation({
      bulb: light(false, 40),
      white: light(false, 40),
      plug: light(),
    }),
  });
  assert.equal(summarize(controller.state).brightness.value, 40);
});

test("brightness changes leave a non-color light off after selecting a color", async () => {
  const { controller, gateway } = await panel();
  await controller.command({ on: true, color: "#ff0000" });
  gateway.calls.length = 0;
  await controller.command({ on: true, brightness: 75 });
  assert.deepEqual(gateway.calls, [
    command("bulb", { on: true, brightness: 75 }),
  ]);
  assert.equal(controller.state.devices.white.on, false);
  gateway.calls.length = 0;
  await controller.command({ on: true, brightness: 10 });
  assert.equal(
    gateway.calls.some(({ id }) => id === "white"),
    false,
  );
  await controller.command({ on: true, colorTemperaturePct: 50 });
  assert.equal(controller.state.devices.white.on, true);
});

test("brightness does not turn on a non-color light whose state is unknown", async () => {
  const { controller, gateway } = await panel({
    firstObservation: observation({ bulb: light(), plug: light() }),
  });
  await controller.command({ on: true, brightness: 75 });
  assert.equal(
    gateway.calls.some(({ id }) => id === "white"),
    false,
  );
});

test("power commands reach all devices", async () => {
  const { controller, gateway } = await panel();
  await controller.command({ on: false });
  assert.deepEqual(gateway.calls, [
    command("bulb", { on: false }),
    command("plug", { on: false }),
    command("white", { on: false }),
  ]);
});

test("failed devices retain their previous state and others receive commands", async () => {
  const { controller, gateway } = await panel();
  const plug = gateway.holdCommand("plug");
  const sent = controller.command({ on: true, color: "#ff0000" });
  plug.resolve({ plug: "offline" });
  await sent;
  assert.equal(gateway.calls.length, 3);
  assert.equal(controller.state.devices.plug.on, true);
  assert.equal(controller.state.failed.plug, "offline");
});

test("each device's status settles when its own answer arrives", async () => {
  const { deviceStatus, Status } = await controllerModule;
  const { controller, gateway } = await panel();
  const commands = Object.fromEntries(
    ["bulb", "plug", "white"].map((id) => [id, gateway.holdCommand(id)]),
  );
  const sent = controller.command({ on: false });
  const status = () =>
    ["bulb", "plug", "white"].map((id) => deviceStatus(controller.state, id));
  assert.deepEqual(status(), [Status.pending, Status.pending, Status.pending]);
  commands.plug.resolve({ plug: "offline" });
  await tick();
  assert.deepEqual(status(), [Status.pending, Status.offline, Status.pending]);
  commands.white.resolve({});
  await tick();
  assert.deepEqual(status(), [Status.pending, Status.offline, Status.off]);
  commands.bulb.resolve({});
  await sent;
  assert.deepEqual(status(), [Status.off, Status.offline, Status.off]);
});

test("one press turns a mixed room off, and the next turns it on", async () => {
  const { controller, gateway } = await panel({
    firstObservation: observation({
      bulb: light(),
      plug: light(false),
      white: light(false),
    }),
  });
  await controller.togglePower();
  await controller.togglePower();
  assert.deepEqual(
    gateway.calls,
    [false, true].flatMap((on) =>
      ["bulb", "plug", "white"].map((id) => command(id, { on })),
    ),
  );
});

test("a failed light's last power state affects neither the switch nor the next press", async () => {
  const { summarize } = await controllerModule;
  for (const on of [true, false]) {
    const { controller, gateway } = await panel({
      firstObservation: {
        devices: { bulb: light(on), plug: light(!on), white: light(on) },
        failed: { plug: "offline" },
      },
    });
    assert.equal(summarize(controller.state).on, on ? 2 : 0);
    await controller.togglePower();
    assert.deepEqual(
      gateway.calls,
      ["bulb", "plug", "white"].map((id) => command(id, { on: !on })),
    );
  }
});

test("a power press with no known state attempts to turn the room on", async () => {
  const { controller, gateway } = await panel({
    firstObservation: observation({}),
  });
  await controller.togglePower();
  assert.deepEqual(
    gateway.calls,
    ["bulb", "plug", "white"].map((id) => command(id, { on: true })),
  );
});

test("taps while loading use the new room's state once", async () => {
  for (const on of [true, false]) {
    const { controller, gateway } = await panel();
    const read = gateway.holdRead("nested");
    const selecting = controller.select(["nested"]);
    controller.togglePower();
    controller.togglePower();
    await tick();
    assert.deepEqual(gateway.calls, []);
    read.resolve(observation({ plug: light(on), white: light(false) }));
    await selecting;
    assert.deepEqual(
      gateway.calls,
      ["plug", "white"].map((id) => command(id, { on: !on })),
    );
  }
});

test("a pending power press cannot follow a change of rooms", async () => {
  const { controller, gateway } = await panel();
  const read = gateway.holdRead("nested");
  const selecting = controller.select(["nested"]);
  await tick();
  controller.togglePower();
  await controller.select(["room"]);
  read.resolve(observation({ plug: light(), white: light() }));
  await selecting;
  assert.deepEqual(gateway.calls, []);
});

test("an unanswered room read cannot trigger a delayed power command", async () => {
  const { controller, gateway } = await panel();
  const read = gateway.holdRead("nested");
  const selecting = controller.select(["nested"]);
  await tick();
  controller.togglePower();
  read.reject(new TypeError("offline"));
  await selecting;
  await controller.refresh();
  assert.deepEqual(gateway.calls, []);
});

test("a quiet refresh that ignores cancellation cannot overwrite an optimistic or confirmed command", async () => {
  const { controller, gateway } = await panel();
  const quiet = gateway.holdRead("room");
  const lamp = gateway.holdCommand("bulb");
  const refreshed = controller.refresh(true);
  await tick();
  assert.equal(quiet.signal.aborted, false);
  const sent = controller.command({ on: false });
  assert.equal(quiet.signal.aborted, true);
  assert.equal(controller.state.devices.bulb.on, false);
  quiet.resolve(defaultObservation());
  await refreshed;
  assert.equal(controller.state.devices.bulb.on, false);
  assert.equal(controller.state.pending.has("bulb"), true);
  lamp.resolve({});
  await sent;
  assert.equal(controller.state.devices.bulb.on, false);
  assert.equal(controller.state.pending.size, 0);
});

test("a superseded inventory response leaves the command's selected devices intact", async () => {
  const { controller, gateway } = await panel();
  const inventory = deferred();
  gateway.nextTargets = inventory;
  const quiet = controller.refresh(true);
  await tick();
  const sent = controller.command({ on: false });
  assert.equal(inventory.signal.aborted, true);
  inventory.resolve([device("other", powerOnly)]);
  await Promise.all([quiet, sent]);
  assert.deepEqual(controller.state.selected, ["room"]);
  assert.equal(controller.state.targets.has("other"), false);
  assert.deepEqual(
    gateway.calls.map(({ id }) => id),
    ["bulb", "plug", "white"],
  );
});

test("a foreground refresh waits for earlier commands and does not queue new commands", async () => {
  const { controller, gateway } = await panel();
  const lamp = gateway.holdCommand("bulb");
  const fresh = gateway.holdRead("room");
  const sent = controller.command({ on: false });
  const queued = controller.command({ on: true, brightness: 35 });
  const refreshed = controller.refresh();
  assert.equal(controller.command({ on: true, brightness: 75 }), undefined);
  await tick();
  assert.equal(gateway.prepared, 1);
  assert.equal(fresh.signal, undefined);
  assert.equal(controller.state.pending.has("bulb"), true);
  const queuedLamp = gateway.holdCommand("bulb");
  lamp.resolve({});
  await sent;
  assert.equal(
    await Promise.race([queued.then(() => true), tick().then(() => false)]),
    false,
  );
  assert.equal(gateway.prepared, 1);
  assert.equal(fresh.signal, undefined);
  queuedLamp.resolve({});
  await queued;
  await tick();
  assert.equal(gateway.prepared, 2);
  assert.equal(fresh.signal.aborted, false);
  assert.deepEqual(
    gateway.calls.filter(({ id }) => id === "bulb").at(-1),
    command("bulb", { on: true, brightness: 35 }),
  );
  fresh.resolve(observation({ bulb: light(true, 35) }));
  await refreshed;
  assert.equal(controller.state.devices.bulb.brightness, 35);
  assert.equal(controller.state.pending.size, 0);
  assert.equal(controller.state.busy, false);
});

test("A to B to A waits for the old write and ignores B's obsolete read", async () => {
  const { controller, gateway } = await panel();
  const stale = gateway.holdRead("nested");
  const nested = controller.select(["nested"]);
  await tick();
  const firstRoom = controller.select(["room"]);
  await firstRoom;
  assert.equal(stale.signal.aborted, true);
  const lamp = gateway.holdCommand("bulb");
  const sent = controller.command({ on: false });
  const newer = gateway.holdRead("room");
  const middle = controller.select(["nested"]);
  const last = controller.select(["room"]);
  await tick();
  assert.equal(newer.signal, undefined);
  assert.equal(controller.state.devices, null);
  stale.reject(new TypeError("old view is offline"));
  await nested;
  lamp.resolve({});
  await Promise.all([sent, middle]);
  await tick();
  newer.resolve(observation({ bulb: light(false, 20) }));
  await last;
  assert.equal(controller.state.devices.bulb.brightness, 20);
  assert.deepEqual(controller.state.failed, {});
  assert.equal(controller.state.announcement, "");
});

test("refusal ends the session and an old error cannot expire the next session", async () => {
  const { controller, gateway } = await panel();
  const oldRead = gateway.holdRead("room");
  const checking = controller.refresh(true);
  await tick();
  const bulb = gateway.holdCommand("bulb");
  const plug = gateway.holdCommand("plug");
  const sent = controller.command({ on: false });
  await tick();
  bulb.reject(http(403, "Ask the owner for Lights access."));
  await tick();
  assert.equal(
    controller.state.authentication,
    (await controllerModule).Access.signedOut,
  );
  assert.deepEqual(controller.state.loginMessage, {
    text: "Ask the owner for Lights access.",
    error: true,
  });
  assert.equal(controller.state.devices, null);
  assert.equal(await controller.signIn({ password: "test" }), true);
  const newSession = controller.state.session;
  plug.reject(http(401, "expired"));
  oldRead.reject(http(401, "expired"));
  await Promise.all([sent, checking]);
  assert.equal(
    controller.state.authentication,
    (await controllerModule).Access.signedIn,
  );
  assert.equal(controller.state.session, newSession);
  assert.deepEqual(controller.state.devices, defaultObservation().devices);
});

test("valid credentials establish a new session before an access refusal", async () => {
  const { controller, gateway } = await panel({ start: false });
  const unsigned = deferred();
  gateway.nextTargets = unsigned;
  const initial = controller.refresh();
  unsigned.reject(http(401, "sign in"));
  await initial;
  const login = deferred();
  gateway.login = login;
  const access = deferred();
  gateway.nextTargets = access;
  const signedIn = controller.signIn({ password: "test" });
  assert.equal(
    controller.state.authentication,
    (await controllerModule).Access.signingIn,
  );
  assert.equal(await controller.signIn({ password: "second" }), false);
  login.resolve();
  await tick();
  assert.equal(
    controller.state.authentication,
    (await controllerModule).Access.signedIn,
  );
  access.reject(http(403, "Lights access is required."));
  assert.equal(await signedIn, false);
  assert.equal(
    controller.state.authentication,
    (await controllerModule).Access.signedOut,
  );
  assert.equal(
    controller.state.loginMessage.text,
    "Lights access is required.",
  );
});

test("expiry clears a queued action and releases a selection waiting on an unresponsive command", async () => {
  const { controller, gateway } = await panel();
  const bulb = gateway.holdCommand("bulb");
  const plug = gateway.holdCommand("plug");
  const sent = controller.command({ on: false });
  const queued = controller.command({ on: true, brightness: 70 });
  const nextRoom = gateway.holdRead("nested");
  const selected = controller.select(["nested"]);
  await queued;
  await tick();
  assert.equal(nextRoom.signal, undefined);
  bulb.reject(http(401, "expired"));
  assert.equal(
    await Promise.race([selected.then(() => true), tick().then(() => false)]),
    true,
  );
  assert.equal(
    controller.state.authentication,
    (await controllerModule).Access.signedOut,
  );
  assert.equal(controller.state.loading, false);
  assert.equal(controller.state.busy, false);
  assert.equal(nextRoom.signal, undefined);
  assert.equal(gateway.calls.length, 3);
  assert.equal(await controller.signIn({ password: "test" }), true);
  plug.resolve({});
  await sent;
  assert.equal(controller.state.devices.plug.on, true);
});

test("queued power off discards a color that has yet to be sent", async () => {
  const { controller, gateway } = await panel();
  const lamp = gateway.holdCommand("bulb");
  const sent = controller.command({ on: true, brightness: 80 });
  const color = controller.command(
    { on: true, color: "#ff0000" },
    { swatch: "color:#ff0000" },
  );
  const off = controller.command({ on: false });
  lamp.resolve({});
  await Promise.all([sent, color, off]);
  assert.equal(
    gateway.calls.some(({ changes }) => "color" in changes),
    false,
  );
  assert.equal(controller.state.color, null);
  assert.equal(controller.state.swatch, null);
  assert.ok(Object.values(controller.state.devices).every(({ on }) => !on));
});

test("the latest queued color mode replaces the earlier mode", async () => {
  const { controller, gateway } = await panel();
  const lamp = gateway.holdCommand("bulb");
  const sent = controller.command({ on: false });
  controller.command(
    { on: true, color: "#ff0000" },
    { swatch: "custom:swatch" },
  );
  controller.command({ on: true, colorTemperaturePct: 23 });
  lamp.resolve({});
  await sent;
  await tick();
  assert.deepEqual(
    gateway.calls.at(-1),
    command("white", { on: true, colorTemperaturePct: 23 }),
  );
  assert.equal(controller.state.color, null);
  assert.equal(controller.state.swatch, null);
});

test("Lights API adapter uses shared transport for routes, payloads, cancellation and response validation", async () => {
  const { createLightsGateway } = await gatewayModule;
  const { createJsonClient } = await clientModule;
  const calls = [];
  const client = createJsonClient({
    route: (path) => path + "?node=house",
    fetch: async (path, options) => {
      calls.push([path, options]);
      return Response.json(
        path.includes("/state")
          ? { devices: false }
          : { failed: { "front/left": "offline" } },
      );
    },
  });
  const gateway = createLightsGateway({
    client,
    requestTimeoutSeconds: 10,
    refreshPicker: () => {},
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await gateway.command("front/left", { on: true }), {
    "front/left": "offline",
  });
  assert.deepEqual(calls[0][0], "/api/targets/front%2Fleft/command?node=house");
  assert.equal(calls[0][1].method, "POST");
  assert.equal(calls[0][1].body, '{"on":true}');
  await assert.rejects(gateway.state("front/left", { signal }), {
    name: "BadResponse",
  });
  assert.equal(calls[1][1].signal.aborted, false);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(
    gateway.state("front/left", { signal: stopped.signal }),
    { name: "BadResponse" },
  );
  assert.equal(calls[2][1].signal.aborted, true);
});

test("every Lights browser setting is a documented positive integer", () => {
  const config = JSON.parse(
    readFileSync(join(__dirname, "config.json"), "utf8"),
  );
  const doc = readFileSync(join(__dirname, "config.md"), "utf8");
  assert.deepEqual(Object.keys(config).sort(), [
    "refreshSeconds",
    "requestTimeoutSeconds",
  ]);
  for (const [key, value] of Object.entries(config)) {
    assert.ok(Number.isSafeInteger(value) && value > 0, key);
    assert.ok(doc.includes("`" + key + "`"), key);
  }
});

test("Lights refuses an unknown driver, ambiguous ID or invalid room before issuing a device request", async () => {
  const { createLightsGateway } = await gatewayModule;
  const cases = [
    [{ ...targets[0], kind: "unrecognized" }],
    [{ ...targets[0], kind: "light" }],
    [{ ...targets[0], kind: "device" }],
    [targets[0], targets[0]],
    [room("orphan", ["missing"])],
    [room("cycle", ["other"]), room("other", ["cycle"])],
  ];
  for (const inventory of cases) {
    const gateway = createLightsGateway({
      client: {
        get: async () => ({ targets: inventory }),
        request: async () => ({ targets: inventory }),
      },
      requestTimeoutSeconds: 10,
      refreshPicker: () => {},
    });
    await assert.rejects(
      gateway.targets({ signal: new AbortController().signal }),
      { name: "BadResponse" },
    );
  }
});

test("a server refusal keeps its supplied message even if it matches the client fallback", async () => {
  const { HttpError } = await clientModule;
  for (const detail of [undefined, "Request failed"]) {
    const { controller, gateway } = await panel();
    const read = gateway.holdRead("room");
    const refresh = controller.refresh(true);
    await tick();
    read.reject(new HttpError(403, detail));
    await refresh;
    assert.equal(
      controller.state.loginMessage.text,
      detail ?? "Your session ended. Sign in again.",
    );
    assert.equal(controller.state.loginMessage.error, !!detail);
  }
});

test("a room membership change drops the prior devices before a delayed power toggle", async () => {
  const { controller, gateway } = await panel();
  gateway.inventory = [targets[1], room("room", ["plug"])];
  const read = gateway.holdRead("room");
  const refresh = controller.refresh(true);
  await tick();
  assert.equal(controller.state.devices, null);
  controller.togglePower();
  assert.deepEqual(gateway.calls, []);
  read.resolve(observation({ plug: light(false) }));
  await refresh;
  assert.deepEqual(gateway.calls, [command("plug", { on: true })]);
});

test("a different room's observation cannot change the selected room's power decision", async () => {
  const { controller, gateway } = await panel();
  gateway.observations.set(
    "nested",
    observation({ plug: light(false), white: light(false), bulb: light(true) }),
  );
  await controller.select(["nested"]);
  assert.equal(Object.hasOwn(controller.state.devices, "bulb"), false);
  await controller.togglePower();
  assert.deepEqual(
    gateway.calls,
    ["plug", "white"].map((id) => command(id, { on: true })),
  );
});

test("Lights accepts the target inventory from both hub implementations", async () => {
  const { parseTargets } = await import("./decoders.mjs");
  const { testKind, Driver } =
    await import("../../jomaa-home-hub/dist/lights/protocol.js");
  const config = JSON.parse(
    readFileSync(
      join(__dirname, "../../jomaa-home-hub/config.example.json"),
      "utf8",
    ),
  );
  for (const runtime of ["dist", "dist/production"]) {
    const { Hub } = await import("../../jomaa-home-hub/" + runtime + "/hub.js");
    const { GoveeLight } = await import(
      "../../jomaa-home-hub/" + runtime + "/govee.js"
    );
    const { Group } = await import(
      "../../jomaa-home-hub/" + runtime + "/group.js"
    );
    const light = new GoveeLight(
      undefined,
      config.devices.find((device) => device.driver === Driver.Govee),
    );
    const hub = new Hub();
    hub.addDevice(testKind, light);
    hub.addRoom(new Group("gallery", "Gallery", [light]));
    const targets = hub.list();
    const parsed = parseTargets({ targets });
    assert.deepEqual(
      parsed.map((item) => item.id),
      targets.map((item) => item.id),
    );
    assert.deepEqual(parsed[1].members, [light.id]);
  }
});

test("the haptic setting is documented and a positive integer", () => {
  const config = JSON.parse(
    readFileSync(join(__dirname, "haptics.json"), "utf8"),
  );
  const documentation = readFileSync(join(__dirname, "haptics.md"), "utf8");
  assert.deepEqual(Object.keys(config), ["tapMilliseconds"]);
  assert.ok(
    Number.isSafeInteger(config.tapMilliseconds) && config.tapMilliseconds > 0,
  );
  assert.ok(documentation.includes("`tapMilliseconds`"));
});
