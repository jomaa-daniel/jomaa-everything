import { ImageStatus, terminal } from "../images/types.js";
import assert from "node:assert/strict";
import type { Feature, ImageRun, PicoState, PicoTarget } from "../picos.js";
import type { MockModule } from "./mock-browser.js";

const fixtureTime = Date.UTC(2026, 0, 15, 12);
export const usbTarget = {
  id: "runtime-fixture",
  name: "Office USB Pico",
  mode: "runtime",
  uniqueId: "a1b2c3d4",
  description: "MicroPython over USB",
  available: true,
  unavailableReason: null,
} satisfies PicoTarget;
const unavailableTarget = {
  id: "bootsel-fixture",
  name: "USB Pico without mount access",
  mode: "bootsel",
  uniqueId: null,
  description: "BOOTSEL over USB",
  available: false,
  unavailableReason: "The hub cannot access the USB volume.",
} satisfies PicoTarget;
const features: Feature[] = [
  { id: "wifi", label: "Wi-Fi", description: "Connects to a network.", requires: [], default: false },
  { id: "health", label: "Health check", description: "Reports health.", requires: ["wifi"], default: false },
  { id: "temperature", label: "Temperature reading", description: "Reads the sensor.", requires: [], default: false },
];
const installed: PicoState = {
  features: ["wifi", "health"],
  wifi: { ssid: "Fixture current Wi-Fi", transport: "esp8285" },
};

export function createPicoUsbMock({ attached: initiallyAttached = true } = {}) {
  let attached = initiallyAttached;
  let run: ImageRun | null = null;
  const flashes: Record<string, unknown>[] = [];
  const module: MockModule = {
    name: "USB imaging",
    routes: [
      {
        path: "/api/picos",
        method: "GET",
        respond: () => ({
          json: {
            pollMilliseconds: 20,
            activeRunId: run && !terminal(run.status) ? run.id : null,
            targets: attached
              ? [
                  { ...usbTarget, history: run ? [run] : [] },
                  { ...unavailableTarget, history: [] },
                ]
              : [],
          },
        }),
      },
      {
        path: "/api/picos/catalog",
        method: "GET",
        respond: () => ({ json: { features, defaultWifiTransport: "esp8285" } }),
      },
      {
        path: `/api/picos/${usbTarget.id}/state`,
        method: "GET",
        respond: () => ({ json: installed }),
      },
      {
        path: `/api/picos/${usbTarget.id}/flash`,
        method: "POST",
        respond: ({ body: input }) => {
          assert.ok(input !== null && typeof input === "object" && !Array.isArray(input));
          const body: Record<string, unknown> = Object.fromEntries(Object.entries(input));
          const selected = body["features"];
          assert.ok(Array.isArray(selected));
          const requestFeatures = selected.map((value: unknown) => {
            assert.ok(typeof value === "string");
            return value;
          });
          flashes.push(body);
          run = {
            id: "run-fixture-12",
            targetId: usbTarget.id,
            runtimeTargetId: null,
            features: requestFeatures,
            status: ImageStatus.Running,
            wifiTransport: "native",
            stage: "imaging",
            message: "Fixture writing image",
            createdAt: fixtureTime,
            updatedAt: fixtureTime,
            checks: requestFeatures.map((feature) => ({
              feature,
              status: ImageStatus.Pending,
              message: "Waiting",
              evidence: null,
            })),
          };
          return { status: 202, json: { run } };
        },
      },
      {
        path: /^\/api\/picos\/runs\/[^/]+$/,
        method: "GET",
        respond: ({ url }) => {
          assert.ok(run);
          assert.equal(url.pathname, "/api/picos/runs/" + run.id);
          return { json: { run } };
        },
      },
    ],
  };
  return {
    module,
    flashes,
    connect() {
      attached = true;
    },
    complete() {
      assert.ok(run);
      run = {
        ...run,
        status: ImageStatus.Passed,
        stage: "complete",
        message: "The Pico started with all selected software",
        checks: run.features.map((feature) => ({
          feature,
          status: ImageStatus.Passed,
          message: "Started",
          evidence: { bootId: "a".repeat(32) },
        })),
      };
    },
  };
}
