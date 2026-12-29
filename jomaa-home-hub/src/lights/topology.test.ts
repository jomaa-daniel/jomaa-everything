import { Hub as ProductionHub } from "../production/hub.js";
import { GoveeClient as ProductionCloud } from "../production/govee.js";
import assert from "node:assert/strict";
import test from "node:test";
import { Hub } from "../hub.js";
import { Group } from "../group.js";
import { parseConfig } from "../config.js";
import { GoveeClient, defaultBaseURL } from "../govee.js";
import { noChange, noFeatures } from "../device.js";
import { testKind } from "./protocol.js";
import type { MatterNodes } from "../matter/nodes.js";

const nodes: MatterNodes = {
  ready: false,
  node: () => null,
  invoke: () => {
    throw new Error("No commands expected");
  },
};

test("the graph changes on reload while the revision sequence survives", async () => {
  const cfg = parseConfig('{"rooms":[{"id":"one","name":"Original","members":[]}]}');
  const replacement = parseConfig('{"rooms":[{"id":"two","name":"Replacement","members":[]}]}');
  const hub = Hub.build(cfg, new GoveeClient("", defaultBaseURL), nodes);
  const { signal } = new AbortController();
  await hub.command("one", { ...noChange, on: true }, "actor", 2, signal);
  hub.reload(replacement);
  assert.equal(hub.get("one"), null);
  assert.ok(hub.get("two"));
  const result = await hub.sync(
    "two",
    { clientId: "actor", revision: 1, on: false, brightness: null, colorTemperaturePct: null },
    signal,
  );
  assert.ok(result.stale);
  assert.deepEqual(result.corrected, {});
});

test("failed reload keeps the whole previous topology", () => {
  const cfg = parseConfig('{"rooms":[{"id":"one","name":"Original","members":[]}]}');
  const hub = Hub.build(cfg, new GoveeClient("", defaultBaseURL), nodes);
  const original = hub.get("one");
  assert.throws(() => {
    hub.reload({ ...cfg, rooms: [{ id: "two", name: "Invalid", members: ["missing"] }] });
  });
  assert.equal(hub.get("one"), original);
  assert.equal(hub.get("two"), null);
});

test("an anonymous sync cannot retire a named client's revision", async () => {
  const hub = new Hub();
  hub.addRoom(new Group("empty", "Empty", []));
  const { signal } = new AbortController();
  await hub.command("empty", { ...noChange, on: true }, "", 4, signal);
  const result = await hub.sync(
    "empty",
    { clientId: "default", revision: 1, on: true, brightness: null, colorTemperaturePct: null },
    signal,
  );
  assert.equal(result.stale, false);
});

const empty = parseConfig("{}");
for (const [site, hub] of [
  ["preview", Hub.build(empty, new GoveeClient("", defaultBaseURL), nodes)],
  [
    "production",
    ProductionHub.build(empty, new ProductionCloud("", defaultBaseURL), {
      ready: false,
      node: () => null,
      invoke: () => Promise.reject(new Error("Unexpected command")),
    }),
  ],
] as const)
  test(site + " retires corrections for a detached device", async () => {
    let commands = 0;
    hub.addDevice(testKind, {
      id: "light",
      name: "Light",
      features: () => noFeatures,
      state: () => {
        hub.prepareLayout(empty)();
        return Promise.resolve({ on: false, brightness: 0, colorTemperaturePct: 0 });
      },
      apply: () => {
        commands++;
        return Promise.resolve();
      },
    });
    const result = await hub.sync(
      "light",
      { clientId: "phone", revision: 1, on: true, brightness: null, colorTemperaturePct: null },
      new AbortController().signal,
    );
    assert.equal(commands, 0);
    assert.equal(result.stale, true);
    assert.deepEqual(result.corrected, {});
  });
