import assert from "node:assert/strict";
import type { CaptureLog } from "../health/i2c.js";
import type { ManagedDevice } from "../health/store.js";
import type { NodeSummary } from "../matter/nodes.js";
import { RoomEdit, TypeEdit } from "../layout/protocol.js";
import type { DeviceType } from "../organization.js";
import { settings } from "../settings.js";
import type { MockModule, MockRequest } from "./mock-browser.js";

export const reporterId = "fixture-reporter";
export const reporterName = "Office health reporter";
const fixtureTime = Date.UTC(2026, 0, 15, 12);
const fixtureBoot = "0123456789abcdef";

interface Group {
  id: string;
  name: string;
}

function mockBody({ body }: MockRequest): Record<string, unknown> {
  assert.ok(body !== null && typeof body === "object" && !Array.isArray(body), "expected a JSON object");
  return Object.fromEntries(Object.entries(body));
}

function text(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  assert.equal(typeof value, "string", `expected ${key}`);
  return String(value);
}

function reporter({ id = reporterId, name = reporterName, intervalSeconds = 60 } = {}): ManagedDevice {
  return {
    id,
    name,
    intervalSeconds,
    status: "online",
    enrolledAt: fixtureTime,
    registeredAt: fixtureTime,
    lastSeen: fixtureTime,
    latest: {
      bootId: fixtureBoot,
      sequence: 14,
      firmware: "fixture v1",
      uptimeSeconds: 3600,
      freeHeapBytes: 122880,
      rssi: -58,
      status: "healthy",
      message: "Heartbeat received",
    },
  };
}

function matter(nodeId: number, label: string): NodeSummary & { groupIds: string[] } {
  return {
    nodeId,
    label,
    available: true,
    isBridge: false,
    lightEndpoints: [1],
    vendor: "Fixture manufacturer",
    product: "Fixture dimmer",
    lastSeen: fixtureTime,
    uptimeSeconds: 3600,
    uptimeObservedAt: fixtureTime,
    type: "Dimmable Light",
    capabilities: ["Power", "Brightness"],
    groupIds: [],
  };
}

function capture(id: number, data: string, condensed: string): CaptureLog {
  return {
    id,
    data,
    condensed,
    sequence: id,
    firstSequence: id,
    receivedAt: fixtureTime + id,
    bootId: fixtureBoot,
    bus: 0,
    captures: 1,
    dropped: 0,
    startUs: id * 1_000_000,
    endUs: id * 1_000_000 + 100,
  };
}

export function createDeviceMocks({
  groups: initialGroups = [],
  types: initialTypes = [],
  beforeRegister,
}: {
  groups?: readonly Group[];
  types?: readonly DeviceType[];
  beforeRegister?: () => Promise<void>;
} = {}) {
  const groups = initialGroups.map((group) => ({ ...group }));
  const types = initialTypes.map((type) => ({ ...type }));
  const matterNodes = [matter(3, "Desk dimmer")];
  const reporters = [reporter()];
  const actions: Record<string, unknown>[] = [];
  const groupNames = (ids: readonly string[]) =>
    groups.filter((group) => ids.includes(group.id)).map(({ name }) => name);

  type Edit = (body: Record<string, unknown>) => void;
  const create =
    (add: (item: Group) => void): Edit =>
    (body) => {
      const name = text(body, "name");
      add({ id: name.toLowerCase().replaceAll(" ", "-"), name });
    };
  const rename =
    (collection: Group[]): Edit =>
    (body) => {
      const id = text(body, "id");
      const item = collection.find((entry) => entry.id === id);
      assert.ok(item, `unknown item ${id}`);
      item.name = text(body, "name");
    };
  const remove =
    (collection: Group[]): Edit =>
    (body) => {
      const id = text(body, "id");
      const index = collection.findIndex((entry) => entry.id === id);
      assert.ok(index >= 0, `unknown item ${id}`);
      collection.splice(index, 1);
    };
  const edits = new Map<unknown, Edit>([
    [RoomEdit.Create, create((item) => groups.push(item))],
    [RoomEdit.Rename, rename(groups)],
    [RoomEdit.Delete, remove(groups)],
    [TypeEdit.Create, create((item) => types.push({ ...item, hue: 137 }))],
    [TypeEdit.Rename, rename(types)],
    [TypeEdit.Delete, remove(types)],
  ]);
  const organization: MockModule = {
    name: "device organization",
    routes: [
      {
        path: "/api/manage",
        method: "GET",
        respond: () => ({ json: { groups, types, devices: [], matterConnected: true } }),
      },
      {
        path: "/api/manage",
        method: "POST",
        respond: (request) => {
          const body = mockBody(request);
          actions.push(body);
          const action = text(body, "action");
          const apply = edits.get(action);
          if (!apply) return { status: 400, json: { error: "Unknown management action" } };
          apply(body);
          return { json: { ok: true } };
        },
      },
    ],
  };
  const inventory: MockModule = {
    name: "device health",
    routes: [
      {
        path: "/api/devices",
        method: "GET",
        respond: () => ({
          json: {
            groups,
            devices: reporters.map((device) => ({
              ...device,
              capabilities: ["Health reporting"],
              fan: null,
              groupIds: [],
              groups: [],
              assignedType: null,
            })),
            goveeDevices: [],
            matterNodes: matterNodes.map((device) => ({
              ...device,
              groups: groupNames(device.groupIds),
              assignedType: null,
            })),
            matterConnected: true,
            retentionDays: 30,
            health: { ...settings.health, discoveryRefreshSeconds: 3600 },
            i2c: settings.i2c,
          },
        }),
      },
      {
        path: "/api/devices/enroll",
        method: "POST",
        respond: (request) => {
          const body = mockBody(request);
          actions.push(body);
          const intervalSeconds = body["intervalSeconds"];
          assert.ok(typeof intervalSeconds === "number");
          const device = {
            ...reporter({ id: text(body, "id"), name: text(body, "name"), intervalSeconds }),
            status: "pending" as const,
            registeredAt: null,
            lastSeen: null,
            latest: null,
          };
          reporters.push(device);
          return { status: 201, json: { device, token: "fixture-issued-credential" } };
        },
      },
      {
        path: `/api/devices/${reporterId}/i2c/events`,
        method: "GET",
        respond: () => ({
          headers: { "Content-Type": "text/event-stream" },
          body: `retry: 60000\nevent: snapshot\ndata: ${JSON.stringify({
            logs: [capture(44, "d001", "hex:d001")],
            nextCursor: 44,
          })}\n\n`,
        }),
      },
      {
        path: `/api/devices/${reporterId}/i2c`,
        method: "GET",
        respond: ({ url }) => {
          assert.equal(url.searchParams.get("before"), "44");
          return { json: { logs: [capture(27, "0000", "zero:2")], nextCursor: null } };
        },
      },
    ],
  };
  const controller: MockModule = {
    name: "matter controller",
    routes: [
      {
        path: "/api/matter/register",
        method: "POST",
        respond: async (request) => {
          const body = mockBody(request);
          actions.push(body);
          if (body["code"] !== "fixture-pairing-code") return { status: 422, json: { error: "Fixture code rejected" } };
          await beforeRegister?.();
          const node = matter(4, "Reading lamp");
          matterNodes.push(node);
          return { status: 201, json: { node: { node_id: node.nodeId, available: true, is_bridge: false } } };
        },
      },
      {
        path: "/api/matter/nodes/3/group",
        method: "PATCH",
        respond: (request) => {
          const body = mockBody(request);
          actions.push(body);
          const node = matterNodes.find(({ nodeId }) => nodeId === 3);
          assert.ok(node);
          const id = body["groupId"];
          assert.ok(id === null || typeof id === "string");
          node.groupIds = id === null ? [] : [id];
          return { json: { node: { ...node, groups: groupNames(node.groupIds), assignedType: null } } };
        },
      },
    ],
  };
  return { modules: [organization, inventory, controller], actions };
}
