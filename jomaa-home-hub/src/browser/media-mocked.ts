import { roomKind, testKind } from "../lights/protocol.js";
import type { MockModule } from "./mock-browser.js";

const features = { brightness: true, colorTemperature: true, color: true };
const lights = [
  { id: "lounge", name: "Lounge", kind: roomKind, members: ["lamp"], features },
  { id: "office", name: "Office", kind: roomKind, members: ["desk"], features },
  { id: "lamp", name: "Lamp", kind: testKind, features },
  { id: "desk", name: "Desk lamp", kind: testKind, features },
];
const readings = {
  lamp: { on: true, brightness: 55, colorTemperaturePct: 50 },
  desk: { on: true, brightness: 45, colorTemperaturePct: 45 },
};

export function mockLights({
  command = () => {},
  twoHomes = false,
}: { command?: (id: string, body: unknown) => void; twoHomes?: boolean } = {}): MockModule {
  return {
    name: "Lights",
    routes: [
      {
        path: "/api/nodes",
        respond: () => ({
          json: {
            owner: true,
            routing: { lights: "account" },
            nodes: twoHomes
              ? [
                  { id: "home", name: "Home", scopes: ["lights"] },
                  { id: "workshop", name: "Workshop", scopes: ["lights"] },
                ]
              : [],
          },
        }),
      },
      {
        path: "/api/targets",
        respond: ({ url }) => ({
          json: {
            targets:
              url.searchParams.get("node") === "workshop"
                ? lights.map((target) => (target.id === "lounge" ? { ...target, name: "Workshop lounge" } : target))
                : lights,
          },
        }),
      },
      {
        path: /^\/api\/targets\/(lounge|office)\/state$/,
        respond: ({ url }) => {
          const id = url.pathname.includes("/office/") ? "desk" : "lamp";
          return { json: { devices: { [id]: readings[id] }, failed: {} } };
        },
      },
      {
        method: "POST",
        path: /^\/api\/targets\/(desk|lamp)\/command$/,
        respond: ({ url, body }) => {
          command(url.pathname.split("/")[3] ?? "", body);
          return { json: { failed: {} } };
        },
      },
    ],
  };
}

const recentItem = {
  camera: "entry",
  id: 1,
  kind: "object",
  label: "Dog",
  start: 1_704_067_200,
  end: 1_704_067_208,
  snapshot: "/api/cameras/entry/snapshot.svg",
  clip: "/api/cameras/entry/recordings/1704067200/1704067208/clip.mp4",
  clipSeconds: 8,
};

export function mockCameras({ refreshed = () => {} }: { refreshed?: () => void } = {}): MockModule {
  return {
    name: "Cameras",
    routes: [
      {
        path: "/api/cameras",
        respond: () => {
          refreshed();
          return {
            json: {
              cameras: [
                { id: "entry", name: "Entry", configured: true, stream: "/api/cameras/entry/hls/index.m3u8" },
                { id: "garden", name: "Garden", configured: false, stream: null },
              ],
              playback: { autoplay: false, muted: true, refreshSeconds: 300 },
              monitoring: { enabled: true, maxClipSeconds: 30 },
            },
          };
        },
      },
      {
        path: "/api/cameras/entry/history",
        respond: ({ url }) => ({
          json: url.searchParams.has("before")
            ? {
                state: "ready",
                before: null,
                items: [{ ...recentItem, id: 2, kind: "motion", label: "Past motion", snapshot: null, clip: null }],
              }
            : { state: "ready", before: 1_704_067_000, items: [recentItem] },
        }),
      },
      {
        path: "/api/cameras/garden/history",
        respond: () => ({ json: { state: "unconfigured", before: null, items: [] } }),
      },
      {
        path: "/api/cameras/entry/snapshot.svg",
        respond: () => ({
          headers: { "Content-Type": "image/svg+xml" },
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#64748b"/></svg>',
        }),
      },
      {
        path: /^\/api\/cameras\/entry\/recordings\/.*\/clip\.mp4$/,
        respond: () => ({ status: 404, json: { error: "Fixture recording missing" } }),
      },
      {
        path: "/api/cameras/entry/hls/index.m3u8",
        respond: () => ({ status: 404, json: { error: "Fixture stream missing" } }),
      },
    ],
  };
}
