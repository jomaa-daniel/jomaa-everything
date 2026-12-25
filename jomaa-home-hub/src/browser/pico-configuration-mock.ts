import assert from "node:assert/strict";
import { wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import type { MockModule } from "./mock-browser.js";

export function configurationMock({
  pollMilliseconds = 100,
  activeRunId = null,
  inspectionFailures = 0,
  officeOnline = () => true,
  officeUsb = () => true,
  oldUsb = () => true,
}: {
  pollMilliseconds?: number;
  activeRunId?: string | null;
  inspectionFailures?: number;
  officeOnline?: () => boolean;
  officeUsb?: () => boolean;
  oldUsb?: () => boolean;
} = {}): MockModule {
  const settings = wiringCatalog();
  const officeUniqueId = "0123456789abcdef";
  const sensorUniqueId = "1111111111111111";
  const healthUniqueId = "2222222222222222";
  const oldUniqueId = "fedcba9876543210";
  const oldId = `pico-${oldUniqueId}`;
  const wiring: PicoWiring = {
    ...settings.defaults,
    sensor: { ...settings.defaults.sensor, enabled: true },
    fan: { ...settings.defaults.fan, enabled: false },
  };
  let configuration = {
    installId: "a".repeat(32),
    features: ["wifi", "health", "mcp9808", "fan"],
    uniqueId: officeUniqueId,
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
        path: "/api/devices/picos",
        method: "GET",
        respond: () => {
          if (configuration.revision !== configuration.appliedRevision && reads++ >= 2)
            configuration = {
              ...configuration,
              appliedRevision: configuration.revision,
              reportedWiring: configuration.wiring,
            };
          return {
            json: {
              ...settings,
              pollMilliseconds,
              devices: [
                {
                  id: "office-pico",
                  uniqueId: officeUniqueId,
                  name: "Office Pico",
                  status: officeOnline() ? "online" : "offline",
                  ip: "192.0.2.10",
                  configuration,
                },
                {
                  id: "sensor-pico",
                  uniqueId: sensorUniqueId,
                  name: "Sensor Pico",
                  status: "online",
                  ip: "192.0.2.12",
                  configuration: {
                    ...configuration,
                    uniqueId: sensorUniqueId,
                    features: ["wifi", "health", "mcp9808"],
                    wiring,
                    reportedWiring: wiring,
                  },
                },
                {
                  id: "health-pico",
                  uniqueId: healthUniqueId,
                  name: "Health Pico",
                  status: "online",
                  ip: "192.0.2.13",
                  configuration: {
                    ...configuration,
                    uniqueId: healthUniqueId,
                    features: ["wifi", "health"],
                    wiring: settings.defaults,
                    reportedWiring: settings.defaults,
                  },
                },
                {
                  id: oldId,
                  uniqueId: oldUniqueId,
                  name: "Pico awaiting firmware",
                  status: "online",
                  ip: "192.0.2.11",
                  configuration: null,
                },
              ],
            },
          };
        },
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
                uniqueId: officeUniqueId,
                history: [],
              },
              {
                id: "runtime-old",
                name: "Old USB Pico",
                mode: "runtime",
                available: true,
                uniqueId: oldUniqueId,
                history: [],
              },
            ].filter(({ uniqueId }) => (uniqueId === officeUniqueId ? officeUsb() : oldUsb())),
          },
        }),
      },
      {
        path: "/api/picos/runtime-old/state",
        method: "GET",
        respond: () => ({ json: { features: [], wifi: null } }),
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
                  wifi: { ssid: "Fixture network", transport: configuration.transport },
                  wiring,
                },
              },
      },
      {
        path: "/api/devices/office-pico/fan",
        method: "GET",
        respond: () => ({ status: 404, json: { error: "fan control has not reported from the current boot" } }),
      },
      {
        path: "/api/devices/office-pico/configuration",
        method: "GET",
        respond: () => ({ json: { configuration } }),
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
              uniqueId: sensorUniqueId,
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
              uniqueId: healthUniqueId,
              features: ["wifi", "health"],
              wiring: settings.defaults,
              reportedWiring: settings.defaults,
            },
          },
        }),
      },
      {
        path: `/api/devices/${oldId}/configuration`,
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
              wifi: { ssid: "Fixture network", transport: configuration.transport },
              wiring: desired,
            },
          };
        },
      },
    ],
  };
}
