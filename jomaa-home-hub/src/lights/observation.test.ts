import assert from "node:assert/strict";
import test from "node:test";
import { noFeatures, type Device } from "../device.js";
import { Group, GroupError } from "../group.js";
import { Hub } from "../hub.js";

test("a synchronous failure cannot hide another light's state or duplicate an overlapping read", async () => {
  const signal = new AbortController().signal;
  const offline: Device = {
    id: "offline",
    name: "Offline",
    features: () => noFeatures,
    state: () => {
      throw new Error("disconnected");
    },
    apply: () => {
      throw new Error("disconnected");
    },
  };
  let reads = 0;
  const online = {
    ...offline,
    id: "online",
    name: "Online",
    state: () => {
      reads++;
      return Promise.resolve({ on: true, brightness: 0, colorTemperaturePct: 0 });
    },
  };
  const inner = new Group("inner", "Inside", [offline]);
  const room = new Group("room", "Room", [inner, online, offline, online]);
  const hub = new Hub();
  hub.addRoom(room);
  const report = await hub.state(room.id, signal);
  assert.equal(reads, 1);
  assert.deepEqual(report.failed, { offline: "disconnected" });
  assert.equal(report.state?.on, true);
  assert.deepEqual(await room.state(signal), report.state);
  assert.equal(reads, 2);
  await assert.rejects(inner.state(signal), GroupError);
});
