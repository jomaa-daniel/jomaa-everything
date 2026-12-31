import { roomKind, testKind } from "../lights/protocol.js";
import { configurationMock } from "./pico-configuration-mock.js";
import type { Locator, Page } from "playwright-core";
import type { MockModule } from "./mock-browser.js";

const recordedAt = Date.UTC(2025, 0, 6, 12);
const group = { id: "office", name: "Upstairs office" };
const reporter = {
  key: "health:fixture-pico",
  id: "fixture-pico",
  name: "Window-mounted temperature and connectivity reporter",
  groupIds: [group.id],
  groups: [group.name],
  source: "health",
  typeId: null,
  reportedType: "Health reporter",
  assignedType: null,
  capabilities: ["Health reporting"],
  status: "online",
  intervalSeconds: 60,
  registeredAt: recordedAt,
  lastSeen: recordedAt,
  latest: { firmware: "Fixture 1.0", ip: "192.0.2.10", uptimeSeconds: 3600, rssi: -50, freeHeapBytes: 10000 },
};
const room = "gallery";
const devices = Array.from({ length: 12 }, (_, index) => `light-${index + 1}`);
const features = { color: true, brightness: true, colorTemperature: true };
const account = { username: "family-member", createdAt: recordedAt, grants: [] };
const scopes = [
  { id: "lights", name: "Lights" },
  { id: "cameras", name: "Cameras" },
  { id: "manage", name: "Organization" },
  { id: "devices", name: "Device health" },
];
const scopeIds = scopes.map(({ id }) => id);
const routing = { lights: "request", cameras: "account", manage: "account", devices: "account" };
const nodes = [{ id: "home", name: "Fixture home", scopes: scopeIds }];
const cameras = [
  { id: "garden", name: "Garden", configured: false, stream: null },
  { id: "porch", name: "Front porch", configured: false, stream: null },
];

function json(path: string, value: unknown) {
  return { path, method: "GET", respond: () => ({ json: value }) };
}

/** API responses for matched screenshots and adversarial layouts. */
export function visualModules(): MockModule[] {
  return [
    configurationMock(),
    {
      name: "visual account and navigation",
      routes: [
        json("/api/session", { owner: true, username: null, scopes: scopeIds }),
        json("/api/nodes", { owner: true, nodes, routing }),
        json("/api/prefetch", { concurrency: 1, pages: [] }),
        json("/api/host", {
          hostname: "fixture-home",
          addresses: [{ interface: "eth0", address: "192.0.2.4" }],
        }),
        json("/api/accounts", { accounts: [account], invites: [], scopes, nodes, routing }),
        {
          path: "/api/invites/check",
          method: "POST",
          respond: () => ({ json: { passwordLength: { min: 8, max: 128 } } }),
        },
      ],
    },
    {
      name: "visual device inventory and imaging",
      routes: [
        json("/api/manage", { devices: [reporter], groups: [group], types: [], matterConnected: true }),
        json("/api/devices", {
          devices: [reporter],
          groups: [group],
          matterConnected: true,
          matterNodes: [],
          goveeDevices: [],
          i2c: { liveRows: 5 },
          health: { refreshSeconds: 3600, historyLimit: 10 },
          retentionDays: 30,
        }),
        json("/api/picos", {
          targets: [
            {
              id: "fixture-board",
              name: "Bedroom fan controller",
              uniqueId: "0123456789abcdef",
              mode: "runtime",
              description: "MicroPython over USB",
              available: true,
              history: [],
            },
          ],
          activeRunId: null,
          pollMilliseconds: 1000,
        }),
        json("/api/picos/catalog", {
          features: [
            { id: "wifi", label: "Wi-Fi", description: "Connect to the home network", requires: [], default: false },
            {
              id: "temperature",
              label: "Temperature",
              description: "Read the onboard sensor",
              requires: [],
              default: true,
            },
          ],
          defaultWifiTransport: "native",
        }),
        json("/api/picos/fixture-board/state", { features: ["temperature"], wifi: null }),
      ],
    },
    {
      name: "visual lights",
      routes: [
        json("/api/targets", {
          targets: [
            { id: room, name: "Upstairs gallery and reading room", kind: roomKind, members: devices, features },
            ...devices.map((id) => ({ id, name: id.replace("-", " "), kind: testKind, features })),
          ],
        }),
        json(`/api/targets/${room}/state`, {
          devices: Object.fromEntries(devices.map((id) => [id, { on: true, brightness: 55, colorTemperaturePct: 65 }])),
          failed: {},
        }),
      ],
    },
    {
      name: "visual cameras and masked secrets",
      routes: [
        json("/api/cameras", {
          cameras,
          playback: { autoplay: false, muted: true, refreshSeconds: 3600 },
          monitoring: { enabled: true, maxClipSeconds: 30 },
        }),
        {
          path: /^\/api\/cameras\/(garden|porch)\/history$/,
          method: "GET",
          respond: () => ({ json: { state: "unconfigured", before: null, items: [] } }),
        },
        json("/api/secrets", {
          files: [
            {
              file: "fixture/.env",
              exists: true,
              keys: [{ key: "SERVICE_API_TOKEN", hasValue: true, masked: "••••••••" }],
            },
          ],
          redeploy: { available: false, pollSeconds: 60 },
        }),
      ],
    },
  ];
}

export interface VisualScenario {
  name: string;
  path: string;
  ready(page: Page): Locator;
  action(page: Page): Locator;
  enter?(page: Page): Promise<void>;
  dialog?: { opener: string; panel: string };
}

export const visualScenarios: readonly VisualScenario[] = [
  {
    name: "home",
    path: "/home",
    ready: (page) => page.locator("#host"),
    action: (page) => page.locator(".home-links a").first(),
  },
  {
    name: "devices",
    path: "/manage",
    ready: (page) => page.locator("#assignment-rows .device-select").first(),
    action: (page) => page.locator("#device-search"),
  },
  {
    name: "imaging",
    path: "/manage#imaging",
    enter: async (page) => {
      await page.locator(".pico-target").first().click();
    },
    ready: (page) => page.locator("#pico-form"),
    action: (page) => page.locator("#pico-close"),
  },
  {
    name: "wiring",
    path: "/debug",
    enter: async (page) => {
      await page.locator("#pico-list, #pico-select").waitFor();
      if (await page.locator("#pico-list").count())
        await page.locator('[data-target="0123456789abcdef"], [data-target="wifi:office-pico"]').click();
      else await page.getByLabel("Pico", { exact: true }).selectOption("wifi:office-pico");
      await page.locator("#temperature-reading", { hasText: "23.25" }).waitFor();
    },
    ready: (page) => page.locator("#configuration"),
    action: (page) => page.locator("#pico-select, #pico-list [aria-pressed=true]"),
  },
  {
    name: "wiring-legacy",
    path: "/debug",
    enter: async (page) => {
      await page.locator('[data-target="fedcba9876543210"]').click();
    },
    ready: (page) => page.locator("#selection-status", { hasText: "Image this Pico with the current firmware" }),
    action: (page) => page.locator("#open-simulator"),
  },
  {
    name: "lights",
    path: "/lights",
    ready: (page) => page.locator("#brightness-setting"),
    action: (page) => page.locator("#power-toggle"),
    dialog: { opener: "#color-setting .swatch-edit", panel: "#color-dialog" },
  },
  {
    name: "cameras",
    path: "/cameras",
    ready: (page) => page.locator("#history-notice").filter({ hasText: "Connect this camera" }),
    action: (page) => page.locator("#history-camera"),
  },
  {
    name: "accounts",
    path: "/accounts",
    ready: (page) => page.locator("#entries tr").first(),
    action: (page) => page.locator("#create"),
  },
  {
    name: "join",
    path: "/join#fixture-invite",
    ready: (page) => page.locator("#join-form"),
    action: (page) => page.locator("#username"),
  },
  {
    name: "secrets",
    path: "/secrets",
    ready: (page) => page.locator(".secret-file").first(),
    action: (page) => page.getByRole("button", { name: /^Reveal SERVICE_API_TOKEN/ }),
    dialog: { opener: ".secret-file button[aria-label^=Reveal]", panel: "#confirm" },
  },
];
