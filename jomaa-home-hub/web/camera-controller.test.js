import assert from "node:assert/strict";
import { test } from "node:test";
import { CameraController, CameraPhase } from "./camera-controller.js";
import { RequestScope } from "./request-scope.js";

const session = { owner: false, scopes: ["cameras"] };
const cameras = [
  { id: "front", configured: true },
  { id: "back", configured: true },
];
const inventory = (refreshSeconds = 10) => ({
  cameras,
  playback: { refreshSeconds },
  monitoring: { enabled: true, maxClipSeconds: 30 },
});
const emptyPage = { state: "ready", items: [], before: null };
const clip = { camera: "front", id: "motion-20", kind: "motion", label: "Motion", clip: "/recent.mp4", start: 20 };
const backClip = { ...clip, camera: "back" };
const latestPage = { state: "ready", items: [clip], before: 19 };
const backHistory = { ...latestPage, items: [backClip] };
const denied = (status) => Object.assign(new Error("Access ended"), { status });

class DelayedCameraGateway {
  calls = [];

  #wait(method, params, signal) {
    const { promise, resolve, reject } = Promise.withResolvers();
    this.calls.push({ method, params, signal, resolve, reject });
    return promise;
  }

  take(method, params = []) {
    const call = this.calls.shift();
    assert.equal(call?.method, method);
    assert.deepEqual(call.params, params);
    return call;
  }

  readSession({ signal }) {
    return this.#wait("session", [], signal);
  }

  readInventory({ signal }) {
    return this.#wait("inventory", [], signal);
  }

  readHistory(id, before, { signal }) {
    return this.#wait("history", [id, before], signal);
  }

  signIn(credentials, { signal }) {
    return this.#wait("sign in", [credentials], signal);
  }

  signOut({ signal }) {
    return this.#wait("sign out", [], signal);
  }

  recordingUrl(id, start, end) {
    return `memory:${id}/${start}-${end}`;
  }
}

class ManualCameraClock {
  #now = 60000;
  #timers = new Map();
  #last = -1;

  now() {
    return this.#now;
  }

  setTimeout(callback, delay) {
    const timer = ++this.#last;
    this.#timers.set(timer, { callback, expires: this.#now + delay });
    return timer;
  }

  clearTimeout(timer) {
    this.#timers.delete(timer);
  }

  tick(ms) {
    this.#now += ms;
    for (const [id, { callback, expires }] of this.#timers) {
      if (expires > this.#now) continue;
      this.#timers.delete(id);
      callback();
    }
  }
}

function setup() {
  const gateway = new DelayedCameraGateway();
  const clock = new ManualCameraClock();
  let state;
  const controller = new CameraController({
    gateway,
    clock,
    requests: new RequestScope(),
    render: (next) => (state = next),
  });
  return {
    gateway,
    clock,
    controller,
    snapshot: () => state,
    async receiveInventory(pending, next = inventory()) {
      gateway.take("session").resolve(session);
      await Promise.resolve();
      gateway.take("inventory").resolve(next);
      await pending;
    },
  };
}

test("an authorization error from an overtaken inventory refresh cannot end a newer session", async () => {
  const { controller, gateway, snapshot, receiveInventory } = setup();
  const first = controller.start();
  const late = gateway.take("session");
  await receiveInventory(controller.refresh());
  gateway.take("history", ["front", null]).resolve(latestPage);
  await Promise.resolve();

  assert.equal(late.signal.aborted, true);
  late.reject(denied(401));
  await first;
  assert.equal(snapshot().phase, CameraPhase.ready);
  assert.deepEqual(snapshot().history.result, latestPage);
});

test("camera changes cancel history, and pagination uses the selected camera's cursor", async () => {
  const { controller, gateway, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  const front = gateway.take("history", ["front", null]);
  const backPage = controller.selectCamera("back");
  gateway.take("history", ["back", null]).resolve(backHistory);
  await backPage;

  assert.equal(front.signal.aborted, true);
  front.reject(denied(403));
  await Promise.resolve();
  assert.equal(snapshot().phase, CameraPhase.ready);
  assert.deepEqual(snapshot().history.result, backHistory);

  controller.playClip(backClip);
  assert.equal(snapshot().recording.src, backClip.clip);
  const older = controller.older();
  const pending = gateway.take("history", ["back", backHistory.before]);
  assert.equal(snapshot().history.result, null);
  assert.equal(snapshot().recording.src, backClip.clip);
  const latest = controller.latest();
  assert.equal(pending.signal.aborted, true);
  pending.resolve(emptyPage);
  gateway.take("history", ["back", null]).resolve(backHistory);
  await Promise.all([older, latest]);
  assert.deepEqual(snapshot().history.result, backHistory);

  controller.playRange(33, 12);
  assert.equal(snapshot().recording.src, "memory:back/33-45");
  controller.playRange(45, 20);
  assert.match(snapshot().recordingError, /in the past/);
  controller.playRange(1, 31);
  assert.match(snapshot().recordingError, /clip length/);
});

test("manual refresh restarts stalled history for the current camera", async () => {
  const { controller, gateway, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  const stalled = gateway.take("history", ["front", null]);
  await receiveInventory(controller.refresh());
  assert.equal(stalled.signal.aborted, true);
  gateway.take("history", ["front", null]).resolve(latestPage);
  stalled.resolve(emptyPage);
  await Promise.resolve();
  assert.deepEqual(snapshot().history.result, latestPage);
});

test("logout clears inventory and keeps delayed history from resurfacing", async () => {
  const { controller, gateway, clock, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  const pending = gateway.take("history", ["front", null]);
  const logout = controller.signOut();
  gateway.take("sign out").resolve();
  await logout;
  assert.equal(pending.signal.aborted, true);
  pending.resolve(latestPage);
  await Promise.resolve();
  clock.tick(60000);
  assert.equal(snapshot().phase, CameraPhase.signedOut);
  assert.equal(snapshot().inventory, null);
  assert.equal(snapshot().history.result, null);
  assert.deepEqual(gateway.calls, []);
});

test("polling rechecks access while history is pending and uses the latest server interval after resume", async () => {
  const { controller, gateway, clock, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  const history = gateway.take("history", ["front", null]);

  clock.tick(10000);
  const poll = gateway.take("session");
  controller.stop();
  assert.equal(poll.signal.aborted, true);
  assert.equal(history.signal.aborted, true);
  assert.equal(snapshot().phase, CameraPhase.inactive);

  poll.resolve(session);
  history.resolve(latestPage);
  await Promise.resolve();
  assert.deepEqual(gateway.calls, []);

  await receiveInventory(controller.start(), inventory(20));
  gateway.take("history", ["front", null]).resolve(emptyPage);
  await Promise.resolve();
  clock.tick(10000);
  assert.deepEqual(gateway.calls, []);
  clock.tick(10000);
  gateway.take("session").reject(denied(403));
  await Promise.resolve();
  assert.equal(snapshot().phase, CameraPhase.signedOut);
  clock.tick(20000);
  assert.deepEqual(gateway.calls, []);
});

test("a failed sign-in leaves the page retryable", async () => {
  const { controller, gateway, snapshot, receiveInventory } = setup();
  const initial = controller.start();
  gateway.take("session").reject(denied(401));
  await initial;
  const credentials = { username: "viewer", password: "test" };
  const first = controller.signIn(credentials);
  gateway.take("sign in", [credentials]).reject(denied(401));
  await first;
  assert.equal(snapshot().phase, CameraPhase.signedOut);
  assert.equal(snapshot().authBusy, false);

  const retry = controller.signIn(credentials);
  gateway.take("sign in", [credentials]).resolve();
  await Promise.resolve();
  await receiveInventory(retry);
  gateway.take("history", ["front", null]).resolve(emptyPage);
  await Promise.resolve();
  assert.equal(snapshot().phase, CameraPhase.ready);
});

test("removing the selected camera during pagination clears playback and falls back to a valid camera", async () => {
  const { controller, gateway, clock, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  gateway.take("history", ["front", null]).resolve(emptyPage);
  const select = controller.selectCamera("back");
  gateway.take("history", ["back", null]).resolve(backHistory);
  await select;
  controller.playClip(backClip);
  const older = controller.older();
  const removed = gateway.take("history", ["back", latestPage.before]);

  clock.tick(10000);
  await receiveInventory(undefined, { ...inventory(), cameras: [cameras[0]] });
  assert.equal(removed.signal.aborted, true);
  assert.equal(snapshot().recording, null);
  assert.equal(snapshot().history.cameraId, "front");
  assert.equal(snapshot().history.before, null);
  gateway.take("history", ["front", null]).resolve(emptyPage);
  removed.reject(denied(403));
  await older;
  assert.equal(snapshot().phase, CameraPhase.ready);
  assert.deepEqual(snapshot().history.result, emptyPage);
});

test("unconfiguring a selected camera invalidates its history request and removes buffered playback", async () => {
  const { controller, gateway, clock, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  gateway.take("history", ["front", null]).resolve(latestPage);
  await Promise.resolve();
  controller.playClip(clip);
  assert.equal(snapshot().recording.src, clip.clip);

  clock.tick(10000);
  await receiveInventory(undefined);
  const staleHistory = gateway.take("history", ["front", null]);
  clock.tick(10000);
  await receiveInventory(undefined, {
    ...inventory(),
    cameras: [{ ...cameras[0], configured: false }, cameras[1]],
  });
  assert.equal(staleHistory.signal.aborted, true);
  assert.equal(snapshot().recording, null);
  assert.equal(snapshot().history.result, null);
  const unavailable = { state: "unconfigured", items: [], before: null };
  gateway.take("history", ["front", null]).resolve(unavailable);
  staleHistory.resolve(latestPage);
  await Promise.resolve();
  assert.deepEqual(snapshot().history.result, unavailable);
  controller.playRange(10, 10);
  assert.equal(snapshot().recording, null);
});

test("a camera's monitoring response can disable playback without changing the live camera list", async () => {
  const { controller, gateway, clock, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  gateway.take("history", ["front", null]).resolve(latestPage);
  await Promise.resolve();
  controller.playRange(10, 10);
  assert.equal(snapshot().recording.src, "memory:front/10-20");

  clock.tick(10000);
  await receiveInventory(undefined);
  gateway.take("history", ["front", null]).resolve({ state: "disabled", items: [], before: null });
  await Promise.resolve();
  assert.equal(snapshot().recording, null);
  assert.equal(snapshot().history.result.state, "disabled");
  controller.playRange(10, 10);
  assert.equal(snapshot().recording, null);
});

test("unknown history responses cannot present playable activity", async () => {
  for (const page of [
    { ...latestPage, state: "invalid" },
    { ...latestPage, before: "123" },
    { ...latestPage, items: [{ ...clip, camera: undefined }] },
    { ...latestPage, items: [{ ...clip, kind: "invalid" }] },
  ]) {
    const { controller, gateway, snapshot, receiveInventory } = setup();
    await receiveInventory(controller.start());
    gateway.take("history", ["front", null]).resolve(page);
    await Promise.resolve();
    assert.equal(snapshot().history.result, null);
    assert.match(snapshot().history.error, /invalid/i);
    assert.equal(snapshot().playbackAvailable, false);
  }
});

test("a hidden activity cannot be started by a delayed play action", async () => {
  const { controller, gateway, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  gateway.take("history", ["front", null]).resolve(latestPage);
  await Promise.resolve();
  controller.setKind("object");
  controller.playClip(clip);
  assert.equal(snapshot().recording, null);
  controller.setKind("motion");
  controller.playClip(clip);
  assert.equal(snapshot().recording.src, clip.clip);
});

test("a malformed permission refresh clears an already loaded stream", async () => {
  const { controller, gateway, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  gateway.take("history", ["front", null]).resolve(latestPage);
  await Promise.resolve();
  const pending = controller.refresh();
  gateway.take("session").resolve({ owner: "false", scopes: [] });
  await pending;
  assert.equal(snapshot().inventory, null);
  assert.equal(snapshot().phase, CameraPhase.signedOut);
});

test("a delayed play action cannot open a different camera's clip with the same identity", async () => {
  const { controller, gateway, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  gateway.take("history", ["front", null]).resolve(latestPage);
  await Promise.resolve();
  const [first] = snapshot().activity;
  const next = controller.selectCamera("back");
  const replacement = { ...backClip, clip: "/back.mp4" };
  gateway.take("history", ["back", null]).resolve({ ...latestPage, items: [replacement] });
  await next;
  controller.playClip(first);
  assert.equal(snapshot().recording, null);
  controller.playClip(replacement);
  assert.equal(snapshot().recording.src, replacement.clip);
});

test("activity belonging to a different camera cannot open its clip or advance the cursor", async () => {
  const { controller, gateway, snapshot, receiveInventory } = setup();
  await receiveInventory(controller.start());
  const wrong = { ...clip, camera: "back" };
  gateway.take("history", ["front", null]).resolve({ ...latestPage, items: [wrong] });
  await Promise.resolve();
  controller.playClip(wrong);
  controller.older();
  assert.equal(snapshot().recording, null);
  assert.equal(snapshot().playbackAvailable, false);
  assert.deepEqual(gateway.calls, []);
});
