import assert from "node:assert/strict";
import { wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import type { MockModule } from "./mock-browser.js";

export function configurationMock(): MockModule {
  const settings = wiringCatalog();
  const wiring: PicoWiring = {
    ...settings.defaults,
    sensor: { ...settings.defaults.sensor, enabled: true },
    fan: { ...settings.defaults.fan, enabled: true },
  };
  let configuration = {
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
        path: "/api/devices/picos",
        method: "GET",
        respond: () => ({
          json: {
            ...settings,
            pollMilliseconds: 100,
            devices: [
              { id: "office-pico", name: "Office Pico", status: "online", ip: "192.0.2.10", configuration },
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
            activeRunId: null,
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
        respond: () => ({
          json: {
            features: ["wifi", "health", "mcp9808", "fan"],
            wifi: { ssid: "Fixture network", transport: "native" },
            wiring,
          },
        }),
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
        path: "/api/devices/old-pico/configuration",
        method: "GET",
        respond: () => ({ json: { configuration: null } }),
      },
      {
        path: "/api/picos/runtime-usb/flash",
        method: "POST",
        respond: ({ body }) => {
          assert.ok(body && typeof body === "object" && "wiring" in body);
          assert.deepEqual((body as { wiring: PicoWiring }).wiring.fan, { enabled: true, pwm: 22, tach: 14 });
          return { status: 202, json: { run: { id: "fixture-run", message: "Queued" } } };
        },
      },
      {
        path: "/api/picos/runs/fixture-run",
        method: "GET",
        respond: () => ({ json: { run: { status: "passed", message: "Startup verified" } } }),
      },
    ],
  };
}
