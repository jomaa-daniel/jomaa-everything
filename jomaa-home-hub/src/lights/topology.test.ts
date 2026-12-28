import assert from "node:assert/strict";
import test from "node:test";
import { Hub } from "../hub.js";
import { parseConfig } from "../config.js";
import { GoveeClient, defaultBaseURL } from "../govee.js";
import { noChange } from "../device.js";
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
