import assert from "node:assert/strict";
import { test } from "node:test";
import { canFlash, PicoController } from "./pico-controller.js";
import { RequestScope } from "./request-scope.js";

const temperature = { id: "temperature", label: "Temperature", requires: [], default: true };
const wifi = { id: "wifi", label: "Wi-Fi", requires: [], default: false };
const health = { id: "health", label: "Health", requires: ["wifi"], default: false };
const catalog = { features: [health, wifi, temperature], defaultWifiTransport: "native" };
const savedWifi = { ssid: "Test network", transport: "esp8285" };
const installed = { features: ["temperature"], wifi: null };
const pollMilliseconds = 25;
const denied = Object.assign(new Error("Sign in first"), { status: 401 });

function target(id, history = []) {
  return { id, mode: "runtime", available: true, history };
}

function result(targets, activeRunId = null) {
  return { targets, activeRunId, pollMilliseconds };
}

function imageRun(targetId, status, id = `run-${targetId}`) {
  return {
    id,
    targetId,
    runtimeTargetId: null,
    features: ["temperature"],
    wifiTransport: null,
    status,
    createdAt: 0,
    checks: [],
  };
}

function fixture() {
  const queue = [];
  class DeferredPicoGateway {
    request(method, signal, params) {
      const operation = Promise.withResolvers();
      queue.push({ ...operation, method, signal, params });
      return operation.promise;
    }
    inventory(signal) {
      return this.request("inventory", signal, []);
    }
    catalog(signal) {
      return this.request("catalog", signal, []);
    }
    inspect(id, signal) {
      return this.request("inspect", signal, [id]);
    }
    flash(id, body, signal) {
      return this.request("flash", signal, [id, body]);
    }
    run(id, signal) {
      return this.request("run", signal, [id]);
    }
  }
  const timers = new Set();
  let denials = 0;
  const controller = new PicoController({
    gateway: new DeferredPicoGateway(),
    requests: new RequestScope(),
    schedule: (callback, delay) => {
      assert.equal(delay, pollMilliseconds);
      timers.add(callback);
      return () => timers.delete(callback);
    },
    publish: () => {},
    denied: () => {
      denials++;
      controller.session(false);
    },
  });
  return {
    controller,
    denials: () => denials,
    next(method, id) {
      const request = queue.shift();
      assert.equal(request?.method, method);
      if (id !== undefined) assert.equal(request.params[0], id);
      return request;
    },
    poll() {
      assert.equal(timers.size, 1);
      const [callback] = timers;
      timers.delete(callback);
      callback();
    },
    timers,
  };
}

async function load(f, targets) {
  f.controller.session(true);
  f.next("inventory").resolve(result(targets));
  await Promise.resolve();
}

async function open(f, id, state = installed) {
  const opening = f.controller.open(id);
  f.next("catalog").resolve(catalog);
  await Promise.resolve();
  f.next("inspect", id).resolve(state);
  await opening;
}

test("a superseded USB inventory cannot replace the newer snapshot or expire its session", async () => {
  const f = fixture();
  const { controller } = f;
  controller.session(true);
  const original = f.next("inventory");
  const second = controller.refresh();
  const secondRead = f.next("inventory");
  const third = controller.refresh();
  f.next("inventory").resolve(result([target("current")]));
  await third;
  assert.equal(original.signal.aborted, true);
  assert.equal(secondRead.signal.aborted, true);
  secondRead.resolve(result([target("old")]));
  original.reject(denied);
  await second;
  assert.deepEqual(
    controller.state.targets.map((item) => item.id),
    ["current"],
  );
  assert.equal(f.denials(), 0);
  assert.equal(controller.state.loading, false);
});

test("switching targets discards inspection responses and preserves the new target draft", async () => {
  const f = fixture();
  const { controller } = f;
  await load(f, [target("A"), target("B")]);
  const openingA = controller.open("A");
  f.next("catalog").resolve(catalog);
  await Promise.resolve();
  const inspectingA = f.next("inspect", "A");
  await open(f, "B", { features: ["health"], wifi: savedWifi });
  assert.equal(inspectingA.signal.aborted, true);
  inspectingA.resolve(installed);
  await openingA;
  assert.equal(controller.state.panel.target.id, "B");
  assert.deepEqual([...controller.state.panel.selected], ["health", "wifi"]);
  assert.equal(controller.state.panel.reuseWifi, true);
  assert.equal(controller.state.panel.ssid, savedWifi.ssid);
  controller.select("wifi", false);
  assert.equal(canFlash(controller.state), false);
});

test("an accepted flash stays with its target while another open panel keeps its draft", async () => {
  const f = fixture();
  const { controller } = f;
  await load(f, [target("A"), target("B")]);
  await open(f, "A", { features: ["health"], wifi: savedWifi });
  const flashing = controller.flash("unused password");
  const flash = f.next("flash", "A");
  assert.deepEqual(flash.params[1], { features: ["health", "wifi"], wifi: { ...savedWifi, password: null } });
  controller.close();
  await open(f, "B", { features: ["wifi"], wifi: null });
  assert.equal(controller.state.panel.ssid, "");
  assert.equal(canFlash(controller.state), false);
  assert.equal(flash.signal.aborted, false);

  const staleRefresh = controller.refresh();
  const staleInventory = f.next("inventory");
  flash.resolve(imageRun("A", "queued"));
  await flashing;
  staleInventory.resolve(result([target("A"), target("B")]));
  await staleRefresh;
  assert.equal(controller.state.activeRunId, "run-A");
  assert.deepEqual(
    controller.state.targets[0].history.map((entry) => entry.status),
    ["queued"],
  );

  f.poll();
  const slowPoll = f.next("run", "run-A");
  const idleRefresh = controller.refresh();
  const completed = imageRun("A", "passed");
  f.next("inventory").resolve(result([target("A", [completed]), target("B")]));
  await idleRefresh;
  assert.equal(controller.state.activeRunId, completed.id);
  assert.equal(slowPoll.signal.aborted, false);
  assert.equal(canFlash(controller.state), false);
  slowPoll.resolve(completed);
  await Promise.resolve();
  f.next("inventory").resolve(result([target("A", [completed]), target("B")]));
  await Promise.resolve();
  assert.equal(controller.state.activeRunId, null);
  assert.equal(controller.state.panel.target.id, "B");
  assert.equal(controller.state.panel.run, null);
  assert.deepEqual([...controller.state.panel.selected], ["wifi"]);
  assert.equal(canFlash(controller.state), true);
  assert.equal(f.timers.size, 0);

  const reopening = controller.open("A");
  f.next("catalog").resolve(catalog);
  await Promise.resolve();
  f.next("run", completed.id).resolve(completed);
  await Promise.resolve();
  f.next("inspect", "A").resolve(installed);
  await reopening;
  assert.equal(controller.state.panel.run.status, "passed");
});

test("sign-out cancels both host operations and ignores their late effects after sign-in", async () => {
  const f = fixture();
  const { controller } = f;
  await load(f, [target("A")]);
  await open(f, "A");
  const flashing = controller.flash("");
  const lateFlash = f.next("flash", "A");
  controller.session(false);
  assert.ok(lateFlash.signal.aborted);
  await load(f, [target("B")]);
  await open(f, "B");
  lateFlash.resolve(imageRun("A", "queued"));
  await flashing;
  assert.equal(controller.state.panel.target.id, "B");
  assert.equal(controller.state.activeRunId, null);

  const newFlash = controller.flash("");
  f.next("flash", "B").resolve(imageRun("B", "running"));
  await newFlash;
  f.poll();
  const latePoll = f.next("run", "run-B");
  controller.session(false);
  assert.ok(latePoll.signal.aborted);
  await load(f, [target("C")]);
  latePoll.reject(denied);
  await Promise.resolve();
  assert.equal(f.denials(), 0);
  assert.equal(controller.state.activeRunId, null);
  assert.equal(controller.state.signedIn, true);
  assert.equal(f.timers.size, 0);

  const failed = controller.refresh();
  f.next("inventory").reject(denied);
  await failed;
  assert.equal(f.denials(), 1);
  assert.equal(controller.state.signedIn, false);
  assert.deepEqual(controller.state.targets, []);
});

test("BOOTSEL history follows the runtime ID when the flash acknowledgement and detail read arrive late", async () => {
  const f = fixture();
  const { controller } = f;
  const bootsel = { ...target("bootsel-board"), mode: "bootsel" };
  const runtimeId = "runtime-board";
  await load(f, [bootsel]);
  const opening = controller.open(bootsel.id);
  f.next("catalog").resolve(catalog);
  await opening;

  const flashing = controller.flash("");
  const flash = f.next("flash", bootsel.id);
  const queued = imageRun(bootsel.id, "queued");
  const running = { ...queued, status: "running", runtimeTargetId: runtimeId };
  const complete = { ...running, status: "passed" };
  const announced = controller.refresh();
  f.next("inventory").resolve(result([target(runtimeId, [running])], running.id));
  await announced;

  const openingRuntime = controller.open(runtimeId);
  f.next("catalog").resolve(catalog);
  await Promise.resolve();
  const lateDetails = f.next("run", running.id);
  f.poll();
  f.next("run", running.id).resolve(complete);
  await Promise.resolve();
  f.next("inventory").resolve(result([target(runtimeId, [complete])]));
  await Promise.resolve();

  lateDetails.resolve(running);
  await Promise.resolve();
  f.next("inspect", runtimeId).resolve(installed);
  await openingRuntime;
  flash.resolve(queued);
  await flashing;

  assert.equal(controller.state.panel.target.id, runtimeId);
  assert.equal(controller.state.panel.run.status, "passed");
  assert.deepEqual(
    controller.state.panel.target.history.map((entry) => [entry.id, entry.status]),
    [[complete.id, "passed"]],
  );
  assert.equal(controller.state.activeRunId, null);
  assert.equal(f.timers.size, 0);
});

test("a transient status failure retries once per interval and clears after the next observation", async () => {
  const f = fixture();
  const { controller } = f;
  await load(f, [target("A")]);
  await open(f, "A");
  const flashing = controller.flash("");
  f.next("flash", "A").resolve(imageRun("A", "queued"));
  await flashing;
  f.poll();
  f.next("run", "run-A").reject(Object.assign(new Error("Status unavailable"), { status: 503 }));
  await Promise.resolve();
  assert.equal(controller.state.panel.pollError, "Status unavailable");
  assert.equal(controller.state.panel.run.status, "queued");
  assert.equal(canFlash(controller.state), false);
  assert.equal(f.timers.size, 1);

  f.poll();
  f.next("run", "run-A").resolve(imageRun("A", "running"));
  await Promise.resolve();
  assert.equal(controller.state.panel.pollError, null);
  assert.equal(controller.state.panel.run.status, "running");
  assert.equal(f.timers.size, 1);
});

test("a malformed installed feature list never enables flashing by substring", async () => {
  const f = fixture();
  await load(f, [target("A")]);
  for (const features of ["not-wifi", ["wifi", "unknown"], ["health", "health"]]) {
    await open(f, "A", { features, wifi: null });
    assert.equal(canFlash(f.controller.state), false);
    assert.match(f.controller.state.panel.message, /features/i);
  }
});

test("a completed poll leaves the imaged features editable with dependency checks", async () => {
  const f = fixture();
  const { controller } = f;
  await load(f, [target("A")]);
  await open(f, "A");
  const flashing = controller.flash("");
  f.next("flash", "A").resolve(imageRun("A", "queued"));
  await flashing;
  f.poll();
  f.next("run", "run-A").resolve(imageRun("A", "passed"));
  await Promise.resolve();
  f.next("inventory").resolve(result([target("A")]));
  await Promise.resolve();
  assert.equal(canFlash(controller.state), true);
  controller.select("health", true);
  assert.ok(controller.state.panel.selected.has("wifi"));
});

test("USB inventory and run reads reject invalid imaging states before rendering", async () => {
  const { createPicoGateway } = await import("./ui/imaging/gateway.js");
  const run = {
    ...imageRun("A", "running"),
    stage: "testing",
    message: "Busy",
    updatedAt: 0,
    checks: [{ feature: "temperature", status: "pending", message: "Waiting", evidence: null }],
  };
  const gateway = createPicoGateway({
    get: async (path) => (path === "/api/picos" ? result([target("A", [run])]) : { run }),
    post: async () => ({ run }),
  });
  assert.deepEqual(await gateway.run(run.id), run);
  assert.equal((await gateway.inventory()).targets[0].history[0].status, "running");
  await assert.rejects(gateway.run("other"));
  await assert.rejects(gateway.flash("other", {}));
  run.status = "passed";
  await assert.rejects(gateway.run(run.id));
  run.status = "unknown";
  await assert.rejects(gateway.inventory());
  await assert.rejects(gateway.flash("A", {}));
});

test("unknown radios cannot be restored or submitted from an edited panel", async () => {
  const f = fixture();
  const { controller } = f;
  await load(f, [target("A")]);
  await open(f, "A", { features: ["wifi"], wifi: { ...savedWifi, transport: "unknown" } });
  assert.equal(canFlash(controller.state), false);
  await open(f, "A", { features: ["wifi"], wifi: null });
  controller.setWifi({ ssid: savedWifi.ssid, transport: "unknown", reuseWifi: false });
  assert.equal(canFlash(controller.state), false);
  assert.equal(controller.flash(""), undefined);
  controller.setWifi({ ...savedWifi, reuseWifi: false });
  assert.equal(canFlash(controller.state), true);
  const flashing = controller.flash("");
  const request = f.next("flash", "A");
  assert.deepEqual(request.params[1].wifi, { ...savedWifi, password: "" });
  request.resolve(imageRun("A", "queued"));
  await flashing;
});

test("an old flash error cannot overwrite a new inspection of the same target", async () => {
  const f = fixture();
  const { controller } = f;
  await load(f, [target("A")]);
  await open(f, "A");
  const flashing = controller.flash("");
  const request = f.next("flash", "A");
  controller.close();
  await open(f, "A");
  request.reject(new Error("Old request failed"));
  await flashing;
  assert.equal(controller.state.panel.message, "");
  f.next("inventory").resolve(result([target("A")]));
});

test("Pico save acknowledgement compares actual wiring across serialization order", async () => {
  const { WiringSave, pending } = await import("./wiring-save.js");
  const { wiringCatalog } = await import("../dist/pico-wiring.js");
  const wiring = wiringCatalog().defaults;
  const reportedWiring = Object.fromEntries(
    Object.entries(wiring)
      .reverse()
      .map(([key, value]) => [key, Object.fromEntries(Object.entries(value).reverse())]),
  );
  const save = new WiringSave();
  const queued = { installId: "A", revision: 1, appliedRevision: 0, wiring, reportedWiring };
  save.observe(queued);
  const confirmed = { ...queued, appliedRevision: 1 };
  assert.equal(pending(confirmed), false);
  assert.equal(save.observe(confirmed), true);
  assert.equal(save.observe(confirmed), false);
  reportedWiring.fan.enabled = !wiring.fan.enabled;
  assert.equal(pending(confirmed), true);
  save.observe(queued);
  assert.equal(save.observe({ ...confirmed, installId: "B", reportedWiring: wiring }), false);
});
