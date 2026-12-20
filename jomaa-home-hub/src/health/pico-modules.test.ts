import assert from "node:assert/strict";
import { test } from "node:test";
import { HealthStore } from "./store.js";
import type { ModuleReport } from "./pico-modules.js";

function fixture() {
  const store = new HealthStore(":memory:");
  store.enroll({ id: "module-pico", name: "Module Pico", intervalSeconds: 15 });
  const config = { retrySeconds: 5, retryMaxSeconds: 60 };
  const report = {
    installId: "a".repeat(32),
    bootId: "b".repeat(32),
    ip: "192.0.2.1",
    firmware: "jomaa-pico-health/1.8.0",
    modules: ["wifi", "health", "ota", "fan"].map((id) => ({
      id,
      version: "c".repeat(64),
      enabled: true,
      revision: 0,
      config: id === "health" ? { ...config, intervalSeconds: 15, lowHeapBytes: 20000 } : config,
      instanceId: "d".repeat(32),
      state: "running",
      error: null,
      ready: true,
      data: {},
    })),
    lastUpdate: null,
    processedCommands: {},
    commandErrors: {},
  };
  store.modules.report("module-pico", report);
  return { store, report };
}

test("Module commands have independent revisions and acknowledge failures without blocking peers", async () => {
  const { store, report } = fixture();
  try {
    await store.modules.control("module-pico", "fan", { action: "stop" });
    await store.modules.control("module-pico", "health", { action: "restart" });
    assert.deepEqual(
      store.modules
        .pending("module-pico")
        .map((command) => command.module)
        .sort(),
      ["fan", "health"],
    );
    store.modules.report("module-pico", {
      ...report,
      processedCommands: { fan: 1 },
      commandErrors: { fan: "Module could not stop" },
    });
    assert.deepEqual(
      store.modules.pending("module-pico").map((command) => command.module),
      ["health"],
    );
    assert.equal(store.modules.get("module-pico")?.commandErrors["fan"], "Module could not stop");
    await store.modules.control("module-pico", "fan", { action: "start" });
    assert.equal(store.modules.pending("module-pico").find((command) => command.module === "fan")?.revision, 2);
  } finally {
    store.close();
  }
});

test("Module contact keeps the device online without creating synthetic health reports", () => {
  const { store } = fixture();
  try {
    assert.equal(store.get("module-pico").status, "online");
    assert.equal(store.get("module-pico").latest, null);
    assert.deepEqual(store.logs("module-pico").logs, []);
    assert.equal(store.boot("module-pico"), "b".repeat(32));
  } finally {
    store.close();
  }
});

test("Health module configuration changes its cadence and rejects invalid module settings", async () => {
  const { store, report } = fixture();
  try {
    const health = report.modules.find((module) => module.id === "health");
    assert.ok(health);
    const config = { ...health.config, intervalSeconds: 30 };
    await store.modules.control("module-pico", "health", { action: "configure", config });
    assert.equal(store.get("module-pico").intervalSeconds, 30);
    await assert.rejects(
      store.modules.control("module-pico", "health", {
        action: "configure",
        config: { ...config, intervalSeconds: 0 },
      }),
    );
    await assert.rejects(
      store.modules.control("module-pico", "fan", {
        action: "configure",
        config: { retrySeconds: 0, retryMaxSeconds: 60 },
      }),
    );
    await assert.rejects(store.modules.control("module-pico", "missing", { action: "stop" }));
    const saved: ModuleReport | null = store.modules.get("module-pico");
    assert.ok(saved?.modules.find((module) => module.id === "fan")?.enabled);
  } finally {
    store.close();
  }
});
