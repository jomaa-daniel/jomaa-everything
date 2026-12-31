import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { PicoFeature, Radio } from "../pico-pins.js";
import { PicoConfigurations } from "./pico-configuration.js";
import { PicoDebug } from "./pico-debug.js";
import { HealthStore } from "./store.js";
import { configuredWiring, encoderReading, simulatedWiring, wiringCatalog, type PicoWiring } from "../pico-wiring.js";

const report = (wiring: PicoWiring = wiringCatalog().defaults, appliedRevision = 0) => ({
  features: ["wifi", "health", "mcp9808", "fan"],
  installId: "a".repeat(32),
  uniqueId: "0123456789abcdef",
  transport: "esp8285",
  appliedRevision,
  wiring,
  celsius: null,
  sensorError: null,
});

test("Pico wiring rejects unavailable pins, wrong buses and collisions", () => {
  const wiring = wiringCatalog().defaults;
  assert.deepEqual(simulatedWiring(wiring, "esp8285"), wiring);
  assert.throws(
    () => simulatedWiring({ ...wiring, sensor: { ...wiring.sensor, enabled: true, sda: 0, scl: 1 } }, "esp8285"),
    /radio/,
  );
  assert.throws(() => simulatedWiring({ ...wiring, sensor: { ...wiring.sensor, scl: 7 } }, "native"), /bus/);
  assert.throws(() => simulatedWiring({ ...wiring, fan: { enabled: true, pwm: 23, tach: null } }, "native"), /header/);
  assert.throws(
    () =>
      simulatedWiring(
        { ...wiring, sensor: { ...wiring.sensor, enabled: true }, fan: { enabled: true, pwm: 4, tach: 14 } },
        "native",
      ),
    /separate/,
  );
  assert.throws(() => simulatedWiring({ ...wiring, fan: { enabled: true, pwm: 15, tach: 15 } }, "native"), /separate/);
  assert.deepEqual(
    simulatedWiring(
      { ...wiring, sensor: { ...wiring.sensor, sda: 8, scl: 17 }, fan: { enabled: true, pwm: 22, tach: null } },
      "native",
    ).fan,
    { enabled: true, pwm: 22, tach: null },
  );
});

test("Raw capture shares the sensor's controller and reserves the other controller's GPIOs", () => {
  const defaults = wiringCatalog().defaults;
  const features = ["i2c", "mcp9808", "fan"];
  const sensor = { ...defaults.sensor, enabled: true };
  const wiring = { ...defaults, sensor };
  assert.deepEqual(configuredWiring(wiring, "esp8285", features), wiring);

  const moved = {
    ...wiring,
    sensor: { ...sensor, sda: 8, scl: 9 },
    fan: { ...defaults.fan, enabled: true, pwm: 4 },
  };
  assert.deepEqual(configuredWiring(moved, "esp8285", features), moved);
  assert.throws(
    () => configuredWiring({ ...moved, fan: { ...moved.fan, pwm: 6 } }, "esp8285", features),
    /raw I²C logging pins/,
  );
  assert.throws(
    () => configuredWiring({ ...moved, sensor: { ...moved.sensor, enabled: false } }, "esp8285", features),
    /raw I²C logging pins/,
  );
});

test("Wi-Fi wiring stays pending until the installed Pico acknowledges its pins", () => {
  const store = new HealthStore(":memory:");
  try {
    store.enroll({ id: "pico-test", name: "Office Pico" });
    store.record("pico-test", {
      bootId: "a".repeat(16),
      sequence: 0,
      firmware: "jomaa-pico-health/1.1.1",
      uptimeSeconds: 1,
      freeHeapBytes: 100000,
      status: "healthy",
    });
    const initial = report();
    assert.deepEqual(store.configurations.report("pico-test", initial), {
      debug: null,
      revision: 0,
      wiring: initial.wiring,
    });
    const desired = {
      ...initial.wiring,
      sensor: { ...initial.wiring.sensor, enabled: true, sda: 8, scl: 9 },
      fan: { enabled: true, pwm: 22, tach: 14 },
    };
    const queued = store.configurations.write("pico-test", desired);
    assert.equal(queued.revision, 1);
    assert.equal(queued.appliedRevision, 0);
    for (const invalid of [{ transport: "unknown-radio" }, { features: [...initial.features, "unknown-function"] }]) {
      assert.throws(() => store.configurations.report("pico-test", { ...initial, ...invalid }), /transport|features/i);
      assert.deepEqual(store.configurations.get("pico-test"), queued);
    }
    assert.deepEqual(store.configurations.report("pico-test", initial), { debug: null, revision: 1, wiring: desired });
    store.configurations.report("pico-test", report(initial.wiring, 1));
    assert.equal(store.configurations.get("pico-test")?.appliedRevision, 0);
    store.configurations.report("pico-test", { ...report(desired, 1), celsius: -5.25 });
    const applied = store.configurations.get("pico-test");
    assert.equal(applied?.appliedRevision, 1);
    assert.equal(applied.celsius, -5.25);
    assert.deepEqual(store.configurations.report("pico-test", initial), { debug: null, revision: 1, wiring: desired });
    assert.deepEqual(
      store.configurations.get("pico-test"),
      applied,
      "a delayed report cannot replace acknowledged wiring or telemetry",
    );
    const conflicting = { ...report(initial.wiring, 1), celsius: 77 };
    assert.throws(() => store.configurations.report("pico-test", conflicting), { status: 409 });
    assert.deepEqual(store.configurations.get("pico-test"), applied);
    store.configurations.report("pico-test", { ...report(desired, 1), celsius: 18.75 });
    assert.equal(store.configurations.get("pico-test")?.celsius, 18.75);
    assert.throws(() => store.configurations.report("pico-test", report(desired, 2)), /revision/);
    store.configurations.report("pico-test", { ...initial, installId: "b".repeat(32) });
    assert.equal(store.configurations.get("pico-test")?.revision, 0);
    store.now = () => Date.now() + 3600000;
    assert.throws(() => store.configurations.write("pico-test", desired), /offline/);
  } finally {
    store.close();
  }
});

test("Fan and sensor wiring and live samples work without encoder or strip fields", (t) => {
  const store = new HealthStore(":memory:");
  const db = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    store.close();
  });
  const id = "pico-test";
  const bootId = "a".repeat(16);
  store.enroll({ id, name: "Desk Pico" });
  store.record(id, {
    bootId,
    sequence: 0,
    firmware: "jomaa-pico-health/1.1.1",
    uptimeSeconds: 1,
    freeHeapBytes: 100000,
    status: "healthy",
  });

  const defaults = wiringCatalog().defaults;
  const saved = {
    sensor: { ...defaults.sensor, enabled: true },
    fan: { ...defaults.fan, enabled: true },
  };
  const revision = 5;
  const { installId, features, uniqueId, transport } = report();
  db.exec("CREATE TABLE credentials (id TEXT PRIMARY KEY)");
  db.prepare("INSERT INTO credentials (id) VALUES (?)").run(id);
  const configurations = new PicoConfigurations(db, (deviceId) => store.get(deviceId), store.debug);
  db.prepare("INSERT INTO pico_configuration VALUES (?, ?)").run(
    id,
    JSON.stringify({
      installId,
      features,
      uniqueId,
      transport,
      revision,
      appliedRevision: revision,
      wiring: saved,
      reportedWiring: saved,
      celsius: 24.5,
      sensorError: null,
    }),
  );
  assert.deepEqual(configurations.get(id)?.reportedWiring, { ...defaults, ...saved });
  const current = { ...report(), appliedRevision: revision, wiring: saved };
  assert.deepEqual(configurations.report(id, current), { debug: null, revision, wiring: { ...defaults, ...saved } });
  assert.throws(
    () => configurations.report(id, { ...current, features: [...features, "encoder"] }),
    /Invalid reported wiring/,
  );

  store.configurations.report(id, current);
  const debug = new PicoDebug(store);
  debug.view(id);
  const session = debug.report(id, undefined, installId, revision);
  assert.ok(session);
  debug.report(id, { session, bootId, samples: [[0, 0, 0x0188, 24.5, null, 32768, 25000, 8, 1]] }, installId, revision);
  assert.equal(debug.view(id).samples[0]?.celsius, 24.5);
  assert.equal(debug.view(id).samples[0]?.encoder, null);

  const next = configurations.write(id, { ...defaults, ...saved, fan: { ...saved.fan, pwm: 22 } });
  assert.deepEqual(configurations.report(id, current), { debug: null, revision: revision + 1, wiring: next.wiring });
  configurations.report(id, { ...current, appliedRevision: revision + 1, wiring: next.wiring });
  assert.equal(configurations.get(id)?.appliedRevision, revision + 1);

  const persisted = db.prepare("SELECT value FROM pico_configuration WHERE device_id = ?").get(id)?.["value"];
  assert.equal(typeof persisted, "string");
  for (const [field, invalid] of [
    ["transport", "unknown-radio"],
    ["features", [...features, "unknown-function"]],
    ["reportedWiring", saved],
  ] as const) {
    const update = db.prepare("UPDATE pico_configuration SET value = ? WHERE device_id = ?");
    const corrupted = JSON.stringify({ ...configurations.get(id), [field]: invalid });
    update.run(corrupted, id);
    assert.throws(() => configurations.write(id, defaults), /transport|features|wiring/i);
    assert.equal(db.prepare("SELECT value FROM pico_configuration WHERE device_id = ?").get(id)?.["value"], corrupted);
    update.run(String(persisted), id);
  }
  const inconsistent = JSON.stringify({ ...configurations.get(id), reportedWiring: saved });
  db.prepare("UPDATE pico_configuration SET value = ? WHERE device_id = ?").run(inconsistent, id);
  assert.throws(() => configurations.get(id), { status: 409 });
  assert.throws(() => configurations.report(id, { ...current, appliedRevision: next.revision }), { status: 409 });
  configurations.report(id, { ...current, appliedRevision: next.revision, wiring: next.wiring });
  assert.deepEqual(configurations.get(id)?.reportedWiring, next.wiring);
});

test("Reported image features limit Wi-Fi configuration without changing the installed image", () => {
  const store = new HealthStore(":memory:");
  try {
    store.enroll({ id: "sensor-pico", name: "Sensor Pico" });
    store.record("sensor-pico", {
      bootId: "a".repeat(16),
      sequence: 0,
      firmware: "jomaa-pico-health/1.1.1",
      uptimeSeconds: 1,
      freeHeapBytes: 100000,
      status: "healthy",
    });
    const current = { ...report(), features: ["wifi", "health", "mcp9808"] };
    store.configurations.report("sensor-pico", current);
    assert.throws(
      () =>
        store.configurations.write("sensor-pico", { ...current.wiring, fan: { ...current.wiring.fan, enabled: true } }),
      /not imaged/,
    );
    const configured = store.configurations.write("sensor-pico", {
      ...current.wiring,
      sensor: { ...current.wiring.sensor, enabled: true },
    });
    assert.deepEqual(configured.features, current.features);
    const disconnected = store.configurations.write("sensor-pico", current.wiring);
    assert.deepEqual(disconnected.features, current.features);
    assert.equal(disconnected.wiring.sensor.enabled, false);
    assert.throws(
      () => store.configurations.report("sensor-pico", { ...current, features: ["wifi", "health", "fan"] }),
      /identity or revision/,
    );
  } finally {
    store.close();
  }
});

test("The encoder switch can monitor clicks or target an enabled output without a standalone button", () => {
  const defaults = wiringCatalog().defaults;
  const encoder = { ...defaults.encoder, enabled: true };
  const features = [PicoFeature.Encoder, PicoFeature.Strip];
  const configure = (control: object) =>
    configuredWiring(
      { ...defaults, encoder: { ...encoder, ...control }, strip: { ...defaults.strip, enabled: true } },
      Radio.Esp8285,
      features,
    ).encoder;
  assert.deepEqual(configure({}), encoder);
  assert.deepEqual(configure({ sw: 19 }), { ...encoder, sw: 19 });
  assert.deepEqual(configure({ sw: 19, target: "strip" }), { ...encoder, sw: 19, target: "strip" });
  assert.throws(() => configure({ target: "strip" }), /Connect SW/);
  assert.throws(() => configure({ sw: encoder.clk }), /separate/);
  assert.throws(() => configure({ sw: 0 }), /radio/);
  assert.throws(() => configure({ sw: 19, target: "fan" }), /enabled button target/);
  assert.throws(() => configure({ sw: 19, target: "unknown" }), /enabled button target/);
});

test("A switch reading includes both its input level and its count of debounced releases", () => {
  const rotation = { clk: 0, dt: 1, position: -3 };
  assert.deepEqual(encoderReading(rotation), rotation);
  const pressed = { ...rotation, sw: 0, clicks: 3 };
  assert.deepEqual(encoderReading(pressed), pressed);
  for (const invalid of [{ sw: 0 }, { clicks: 0 }, { sw: 2, clicks: 0 }, { sw: 1, clicks: -1 }]) {
    assert.throws(() => encoderReading({ ...rotation, ...invalid }), /switch reading/);
  }
});

test("a reversed timestamp rejects the entire debug batch and a retry can still fill its gap", (t) => {
  const store = new HealthStore(":memory:");
  t.after(() => {
    store.close();
  });
  const id = "pico-test";
  const bootId = "a".repeat(16);
  store.enroll({ id, name: "Desk Pico" });
  store.record(id, {
    bootId,
    sequence: 0,
    firmware: "jomaa-pico-health/1.1.1",
    uptimeSeconds: 1,
    freeHeapBytes: 100000,
    status: "healthy",
  });
  const configuration = report();
  store.configurations.report(id, configuration);
  const debug = new PicoDebug(store);
  debug.view(id);
  const session = debug.report(id, undefined, configuration.installId, 0);
  const frame = (sequence: number, elapsed: number) => [sequence, elapsed, null, null, null, null, null, null, null];
  const send = (...samples: unknown[]) => debug.report(id, { session, bootId, samples }, configuration.installId, 0);
  send(frame(0, 10));
  assert.throws(() => send(frame(2, 30), frame(3, 20)), /backwards/);
  assert.equal(debug.view(id).samples.length, 1);
  assert.equal(debug.view(id).skipped, 0);
  send(frame(1, 20), frame(2, 30));
  assert.deepEqual(
    debug.view(id).samples.map((s) => s.sequence),
    [0, 1, 2],
  );
});

test("revoked Pico reports cannot replace the installation or read a pending command", () => {
  const store = new HealthStore(":memory:");
  try {
    const id = "pico-test";
    store.enroll({ id, name: "Office" });
    store.configurations.report(id, report());
    const saved = store.configurations.get(id);
    store.revoke(id);
    const replacement = { ...report(), installId: "b".repeat(32) };
    assert.throws(() => store.configurations.report(id, replacement), { status: 401 });
    assert.deepEqual(store.configurations.get(id), saved);
    store.rotate(id);
    store.configurations.report(id, replacement);
    assert.equal(store.configurations.get(id)?.installId, replacement.installId);
  } finally {
    store.close();
  }
});

test("an earlier installation cannot replace the current board settings after the store reopens", (t) => {
  const db = new DatabaseSync(":memory:");
  const store = new HealthStore(":memory:");
  t.after(() => {
    db.close();
    store.close();
  });
  db.exec("CREATE TABLE credentials (id TEXT PRIMARY KEY)");
  const id = "pico-test";
  db.prepare("INSERT INTO credentials VALUES (?)").run(id);
  store.enroll({ id, name: "Test" });
  const open = () => new PicoConfigurations(db, (key) => store.get(key), store.debug);
  const config = open();
  const older = report();
  config.report(id, older);
  config.report(id, { ...older, installId: "b".repeat(32) });
  const reopened = open();
  const saved = reopened.get(id);
  assert.throws(() => reopened.report(id, older), { status: 409 });
  assert.deepEqual(reopened.get(id), saved);
});

const picoHeartbeat = {
  bootId: "a".repeat(16),
  sequence: 0,
  firmware: "jomaa-pico-health/1.1.1",
  uptimeSeconds: 1,
  freeHeapBytes: 100000,
  status: "healthy",
};

test("credential changes retire only the affected device's debug capture", (t) => {
  const store = new HealthStore(":memory:");
  t.after(() => {
    store.close();
  });
  const config = report();
  const id = "pico-test",
    other = "pico-other";
  for (const device of [id, other]) {
    store.enroll({ id: device, name: device });
    store.record(device, picoHeartbeat);
    store.configurations.report(device, config);
    store.debug.view(device);
  }
  const second = store.configurations.report(other, config).debug;
  assert.ok(second);
  for (const revoke of [false, true]) {
    const session = store.configurations.report(id, config).debug;
    assert.ok(session);
    const debug = {
      session,
      bootId: picoHeartbeat.bootId,
      samples: [[0, 1, null, null, null, null, null, null, null]],
    };
    store.configurations.report(id, { ...config, debug });
    assert.equal(store.debug.view(id).samples.length, 1);
    if (revoke) {
      store.revoke(id);
      assert.throws(() => store.debug.view(id), { status: 409 });
    }
    store.rotate(id);
    assert.equal(store.configurations.report(id, { ...config, debug }).debug, null);
    assert.deepEqual(store.debug.view(id).samples, []);
    const current = store.configurations.report(id, { ...config, debug }).debug;
    assert.ok(current);
    assert.notEqual(current, session);
    assert.deepEqual(store.debug.view(id).samples, []);
    assert.equal(store.configurations.report(other, config).debug, second);
  }
});

test("an inconsistent acknowledgement hides only that board's wiring and keeps its identity offline", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "pico-inventory-"));
  const path = join(folder, "health.sqlite");
  const store = new HealthStore(path);
  const db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const id = "desk-pico",
    other = "office-pico";
  const initial = report();
  const intact = { ...initial, uniqueId: "f".repeat(16) };
  for (const [device, config] of [
    [id, initial],
    [other, intact],
  ] as const) {
    store.enroll({ id: device, name: device });
    store.record(device, picoHeartbeat);
    store.configurations.report(device, config);
  }
  const bad = {
    ...store.configurations.get(id),
    reportedWiring: { ...initial.wiring, fan: { ...initial.wiring.fan, enabled: true } },
  };
  db.prepare("UPDATE pico_configuration SET value=? WHERE device_id=?").run(JSON.stringify(bad), id);
  assert.throws(() => store.configurations.get(id), { status: 409 });
  assert.throws(() => store.configurations.write(id, initial.wiring), { status: 409 });
  assert.throws(() => store.debug.view(id), { status: 409 });
  for (const offline of [false, true]) {
    if (offline) store.now = () => Date.now() + 3600000;
    const boards = store.picos();
    assert.equal(boards.length, 2);
    const board = boards.find((entry) => entry.id === id);
    assert.equal(board?.uniqueId, initial.uniqueId);
    assert.equal(board.configuration, null);
    assert.equal(board.status, offline ? "offline" : "online");
    assert.deepEqual(boards.find((entry) => entry.id === other)?.configuration, store.configurations.get(other));
  }
  store.configurations.report(id, initial);
  assert.deepEqual(store.picos().find((entry) => entry.id === id)?.configuration, store.configurations.get(id));
});
