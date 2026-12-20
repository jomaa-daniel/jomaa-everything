import assert from "node:assert/strict";
import { wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import type { MockModule } from "./mock-browser.js";

export function configurationMock({
  pollMilliseconds = 100,
  activeRunId = null,
  inspectionFailures = 0,
}: { pollMilliseconds?: number; activeRunId?: string | null; inspectionFailures?: number } = {}): MockModule {
  const settings = wiringCatalog();
  const wiring: PicoWiring = {
    ...settings.defaults,
    sensor: { ...settings.defaults.sensor, enabled: true },
    fan: { ...settings.defaults.fan, enabled: false },
  };
  let configuration = {
    hardwareVerified: true,
    installId: "a".repeat(32),
    features: ["wifi", "health", "mcp9808", "fan"],
    uniqueId: "0123456789abcdef",
    transport: "esp8285",
    revision: 0,
    appliedRevision: 0,
    wiring,
    reportedWiring: wiring,
    celsius: 23.25,
    sensorError: null,
  };
  let reads = 0;
  return {
    name: "Pico device configuration",
    routes: [
      {
        path: /^\/api\/devices\/[^/]+\/modules$/,
        method: "GET",
        respond: () => ({
          json: {
            report: {
              commandErrors: {},
              modules: configuration.features.map((id) => ({
                id,
                version: "a".repeat(64),
                enabled: true,
                revision: 0,
                instanceId: "b".repeat(32),
                state: "running",
                error: null,
                ready: true,
                data: {},
                config: { retrySeconds: 5, retryMaxSeconds: 60 },
              })),
            },
            commands: [],
            catalog: settings.features,
          },
        }),
      },
      {
        path: /^\/api\/devices\/[^/]+\/image$/,
        method: "GET",
        respond: () => ({ json: { supported: false, current: null, run: null, history: [] } }),
      },
      {
        path: "/api/devices/picos",
        method: "GET",
        respond: () => ({
          json: {
            ...settings,
            pollMilliseconds,
            devices: [
              { id: "office-pico", name: "Office Pico", status: "online", ip: "192.0.2.10", configuration },
              {
                id: "sensor-pico",
                name: "Sensor Pico",
                status: "online",
                ip: "192.0.2.12",
                configuration: {
                  ...configuration,
                  features: ["wifi", "health", "mcp9808"],
                  wiring,
                  reportedWiring: wiring,
                },
              },
              {
                id: "health-pico",
                name: "Health Pico",
                status: "online",
                ip: "192.0.2.13",
                configuration: {
                  ...configuration,
                  features: ["wifi", "health"],
                  wiring: settings.defaults,
                  reportedWiring: settings.defaults,
                },
              },
              {
                id: "old-pico",
                name: "Pico awaiting firmware",
                status: "online",
                ip: "192.0.2.11",
                configuration: null,
              },
            ],
          },
        }),
      },
      {
        path: "/api/picos",
        method: "GET",
        respond: () => ({
          json: {
            activeRunId,
            targets: [
              {
                id: "runtime-usb",
                name: "USB Pico",
                mode: "runtime",
                available: true,
                uniqueId: "fedcba9876543210",
                history: [],
              },
            ],
          },
        }),
      },
      {
        path: "/api/picos/runtime-usb/state",
        method: "GET",
        respond: () =>
          inspectionFailures-- > 0
            ? { status: 503, json: { error: "USB inspection timed out" } }
            : {
                json: {
                  features: ["wifi", "health", "mcp9808", "fan"],
                  wifi: { ssid: "Fixture network", transport: "native" },
                  wiring,
                },
              },
      },
      {
        path: "/api/devices/office-pico/configuration",
        method: "GET",
        respond: () => {
          if (reads++ >= 2)
            configuration = {
              ...configuration,
              appliedRevision: configuration.revision,
              reportedWiring: configuration.wiring,
            };
          return { json: { configuration } };
        },
      },
      {
        path: "/api/devices/office-pico/configuration",
        method: "PUT",
        respond: ({ body }) => {
          configuration = { ...configuration, revision: configuration.revision + 1, wiring: body as PicoWiring };
          reads = 0;
          return { status: 202, json: { configuration } };
        },
      },
      {
        path: "/api/devices/sensor-pico/configuration",
        method: "GET",
        respond: () => ({
          json: {
            configuration: {
              ...configuration,
              features: ["wifi", "health", "mcp9808"],
              wiring,
              reportedWiring: wiring,
            },
          },
        }),
      },
      {
        path: "/api/devices/health-pico/configuration",
        method: "GET",
        respond: () => ({
          json: {
            configuration: {
              ...configuration,
              features: ["wifi", "health"],
              wiring: settings.defaults,
              reportedWiring: settings.defaults,
            },
          },
        }),
      },
      {
        path: "/api/devices/old-pico/configuration",
        method: "GET",
        respond: () => ({ json: { configuration: null } }),
      },
      {
        path: "/api/picos/runtime-usb/configuration",
        method: "PUT",
        respond: ({ body }) => {
          const desired = body as PicoWiring;
          assert.equal(desired.fan.pwm, 22);
          return {
            json: {
              features: ["wifi", "health", "mcp9808", "fan"],
              wifi: { ssid: "Fixture network", transport: "native" },
              wiring: desired,
            },
          };
        },
      },
    ],
  };
}
