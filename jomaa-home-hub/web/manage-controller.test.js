import assert from "node:assert/strict";
import test from "node:test";
import { DeviceCatalog, emptyFilters } from "./device-catalog.js";
import { ManageController } from "./manage-controller.js";
import { RequestScope } from "./request-scope.js";

const owner = { owner: true, scopes: [] };
const empty = { types: [], groups: [], devices: [] };

function manage(gateway = {}) {
  return new ManageController({
    operations: new RequestScope(),
    createCatalog: () => new DeviceCatalog(),
    gateway: {
      prepare: async () => {},
      session: async () => owner,
      catalog: async () => empty,
      save: async () => {},
      ...gateway,
    },
  });
}

test("a delayed denial from an older catalog load cannot override the current access", async () => {
  const older = Promise.withResolvers();
  const started = Promise.withResolvers();
  let reads = 0;
  const controller = manage({
    session: async () => {
      if (reads++ === 0) {
        started.resolve();
        return older.promise;
      }
      return { owner: false, scopes: ["devices"] };
    },
  });
  const first = controller.load(() => assert.fail("stale catalog published"));
  await started.promise;
  assert.equal(await controller.load(() => {}), true);
  older.reject(Object.assign(new Error("Expired"), { status: 401 }));
  assert.equal(await first, false);
  assert.deepEqual(controller.access, { manage: false, health: true });
});

test("a completed write locks editing until a failed reload can be retried", async () => {
  const controller = manage();
  const result = await controller.save(
    {},
    {
      onStart() {
        assert.equal(controller.pending, true);
      },
      onWrite() {},
      reload: async () => {
        throw new Error("Offline");
      },
    },
  );
  assert.equal(result.refreshError.message, "Offline");
  assert.equal(controller.pending, false);
  assert.equal(controller.stale, true);
  assert.equal(await controller.save({}, {}), null);
  await controller.load(() => {});
  assert.equal(controller.stale, false);
});

test("a write that completes after reset does not reload the signed-out catalog", async () => {
  const write = Promise.withResolvers();
  const controller = manage({ save: () => write.promise });
  const save = controller.save(
    {},
    {
      onStart() {},
      onWrite() {
        assert.fail("stale write published");
      },
      reload() {
        assert.fail("stale write reloaded");
      },
    },
  );
  controller.reset();
  write.resolve();
  assert.equal(await save, null);
  assert.equal(controller.pending, false);
});

test("the device catalog filters the unified inventory using search, groups, capability and health", () => {
  const catalog = new DeviceCatalog();
  catalog.loadHealth({
    groups: [],
    devices: [
      { id: "desk", name: "Desk", groups: [], status: "online", capabilities: ["Health reporting", "PWM fan control"] },
    ],
    goveeDevices: [],
    matterNodes: [
      { nodeId: 1, label: "Desk lamp", type: "Lamp", groups: ["Office"], capabilities: ["Power"], available: false },
    ],
  });
  assert.deepEqual(
    catalog.visible("pwm", emptyFilters()).map((device) => device.key),
    ["health:desk"],
  );
  assert.deepEqual(
    catalog.visible("DESK", emptyFilters()).map((device) => device.key),
    ["matter:1", "health:desk"],
  );
  assert.deepEqual(
    catalog.visible("desk", { capability: "Power", group: "Office", status: "offline" }).map((device) => device.key),
    ["matter:1"],
  );
  assert.deepEqual(
    [...catalog.statusCounts()],
    [
      ["offline", 1],
      ["online", 1],
    ],
  );
});

test("a malformed session cannot grant management through substring matching or a truthy owner", async () => {
  for (const session of [
    { owner: false, scopes: "not-manage" },
    { owner: "false", scopes: [] },
  ]) {
    let reads = 0;
    const controller = manage({
      session: async () => session,
      catalog: async () => {
        reads++;
        return empty;
      },
    });
    await assert.rejects(controller.load(() => {}));
    assert.equal(reads, 0);
    assert.equal(controller.access.manage, false);
  }
});

test("a health-only viewer cannot start a cloud device rename that requires management access", async () => {
  const controller = manage({ session: async () => ({ owner: false, scopes: ["devices"] }) });
  await controller.load(() => {});
  controller.catalog.loadHealth({
    groups: [],
    devices: [],
    matterNodes: [],
    goveeDevices: [{ id: "lamp", name: "Lamp", groups: [], capabilities: ["Power"] }],
  });
  const [device] = controller.catalog.devices;
  assert.equal(device.profile.canRename(controller.access), false);
  assert.equal(device.profile.canRename({ health: false, manage: true }), true);
});
