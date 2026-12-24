import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { PicoConfigurations } from "./pico-configuration.js";
import { PicoDebug } from "./pico-debug.js";
import { HealthStore } from "./store.js";
import { picoWiring, wiringCatalog, type PicoWiring } from "../pico-wiring.js";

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
  assert.deepEqual(picoWiring(wiring, "esp8285"), wiring);
  assert.throws(
    () => picoWiring({ ...wiring, sensor: { ...wiring.sensor, enabled: true, sda: 0, scl: 1 } }, "esp8285"),
    /radio/,
  );
  assert.throws(() => picoWiring({ ...wiring, sensor: { ...wiring.sensor, scl: 7 } }, "native"), /bus/);
  assert.throws(() => picoWiring({ ...wiring, fan: { enabled: true, pwm: 23, tach: null } }, "native"), /header/);
  assert.throws(
    () =>
      picoWiring(
        { ...wiring, sensor: { ...wiring.sensor, enabled: true }, fan: { enabled: true, pwm: 4, tach: 14 } },
        "native",
      ),
    /separate/,
  );
  assert.throws(() => picoWiring({ ...wiring, fan: { enabled: true, pwm: 15, tach: 15 } }, "native"), /separate/);
  assert.deepEqual(
    picoWiring(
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
  assert.deepEqual(picoWiring(wiring, "esp8285", features), wiring);

  const moved = {
    ...wiring,
    sensor: { ...sensor, sda: 8, scl: 9 },
    fan: { ...defaults.fan, enabled: true, pwm: 4 },
  };
  assert.deepEqual(picoWiring(moved, "esp8285", features), moved);
  assert.throws(
    () => picoWiring({ ...moved, fan: { ...moved.fan, pwm: 6 } }, "esp8285", features),
    /raw I²C logging pins/,
  );
  assert.throws(
    () => picoWiring({ ...moved, sensor: { ...moved.sensor, enabled: false } }, "esp8285", features),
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
    assert.deepEqual(store.configurations.report("pico-test", initial), { revision: 0, wiring: initial.wiring });
    const desired = {
      ...initial.wiring,
      sensor: { ...initial.wiring.sensor, enabled: true, sda: 8, scl: 9 },
      fan: { enabled: true, pwm: 22, tach: 14 },
    };
    const queued = store.configurations.write("pico-test", desired);
    assert.equal(queued.revision, 1);
    assert.equal(queued.appliedRevision, 0);
    assert.deepEqual(store.configurations.report("pico-test", initial), { revision: 1, wiring: desired });
    store.configurations.report("pico-test", report(initial.wiring, 1));
    assert.equal(store.configurations.get("pico-test")?.appliedRevision, 0);
    store.configurations.report("pico-test", { ...report(desired, 1), celsius: -5.25 });
    const applied = store.configurations.get("pico-test");
    assert.equal(applied?.appliedRevision, 1);
    assert.equal(applied.celsius, -5.25);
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
  const configurations = new PicoConfigurations(db, (deviceId) => store.get(deviceId));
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
  assert.deepEqual(configurations.report(id, current), { revision, wiring: { ...defaults, ...saved } });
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
  assert.deepEqual(configurations.report(id, current), { revision: revision + 1, wiring: next.wiring });
  configurations.report(id, { ...current, appliedRevision: revision + 1, wiring: next.wiring });
  assert.equal(configurations.get(id)?.appliedRevision, revision + 1);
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
