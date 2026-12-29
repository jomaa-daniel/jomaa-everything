import { catalog } from "../nodes.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as httpServer, request as httpRequest, type Server } from "node:http";
import { createServer, request } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Api } from "../api.js";
import { fanReport, ownerSession } from "../testing.js";
import { Hub } from "../hub.js";
import { Accounts } from "../accounts.js";
import { Clicks } from "../clicks.js";
import { silentLog } from "../log.js";
import type { MatterAdmin, NodeSummary } from "../matter/nodes.js";
import { HealthStore } from "./store.js";
import { wiringCatalog } from "../pico-wiring.js";
import { settings } from "../settings.js";

const matter: MatterAdmin = {
  ready: false,
  nodes: () => [],
  discover: () => Promise.resolve([]),
  register: () => Promise.reject(new Error("unused")),
  rename: () => Promise.reject(new Error("unused")),
  commission: () => Promise.reject(new Error("unused")),
  setWiFiCredentials: () => Promise.resolve(),
  setThreadDataset: () => Promise.resolve(),
  removeNode: () => Promise.resolve(),
};
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });

await test("HTTPS API separates admin and device auth and persists authenticated health reports", async () => {
  const dir = mkdtempSync(join(tmpdir(), "health-tls-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
      "-keyout",
      join(dir, "key.pem"),
      "-out",
      join(dir, "cert.pem"),
    ],
    { stdio: "ignore" },
  );
  const ca = readFileSync(join(dir, "cert.pem"));
  const store = new HealthStore(join(dir, "health.sqlite"));
  const accounts = new Accounts(":memory:");
  const api = new Api(new Hub(), matter, "test-hub-password", accounts, new Clicks(":memory:"), silentLog, {
    health: store,
    layoutPath: null,
    organization: null,
    secrets: null,
    picos: null,
  });
  const secure = createServer({ cert: ca, key: readFileSync(join(dir, "key.pem")) }, api.handle);
  const insecure = httpServer(api.handle);
  await Promise.all([
    new Promise<void>((resolve) => {
      secure.listen(0, "127.0.0.1", resolve);
    }),
    new Promise<void>((resolve) => {
      insecure.listen(0, "127.0.0.1", resolve);
    }),
  ]);
  const port = (secure.address() as AddressInfo).port;
  const httpPort = (insecure.address() as AddressInfo).port;
  async function call(
    path: string,
    method = "GET",
    value?: unknown,
    token?: string,
    plain = false,
    extra: Record<string, string> = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      const bytes = value === undefined ? undefined : JSON.stringify(value);
      const req = (plain ? httpRequest : request)(
        {
          hostname: "127.0.0.1",
          servername: "localhost",
          ca,
          port: plain ? httpPort : port,
          path,
          method,
          headers: {
            ...extra,
            ...(bytes !== undefined && { "Content-Type": "application/json" }),
            ...(token && { Authorization: "Bearer " + token }),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            resolve({
              status: res.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>,
            });
          });
        },
      );
      req.on("error", reject);
      req.end(bytes);
    });
  }
  try {
    const origin = `http://127.0.0.1:${httpPort}`;
    const landing = await fetch(origin + "/", { redirect: "manual" });
    assert.equal(landing.status, 302);
    assert.equal(landing.headers.get("location"), "/manage");
    const homeRedirect = await new Promise<{ status: number; location: string }>((resolve, reject) => {
      const req = httpRequest(
        { hostname: "127.0.0.1", port: httpPort, path: "/", headers: { Host: "jomaa.org" } },
        (res) => {
          res.resume();
          res.on("end", () => {
            resolve({ status: res.statusCode ?? 0, location: res.headers.location ?? "" });
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(homeRedirect.status, 302);
    assert.equal(homeRedirect.location, "/home");
    for (const [path, contentType] of [
      ["/home", "text/html"],
      ["/home/", "text/html"],
      ["/home/base.css", "text/css"],
      ["/home/style.css", "text/css"],
      ["/manage", "text/html"],
      ["/manage/health.js", "text/javascript"],
      ["/home/ui.css", "text/css"],
    ] as const) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 200);
      assert.ok(response.headers.get("content-type")?.startsWith(contentType));
      assert.ok((await response.text()).length > 0);
    }
    const homeHead = await fetch(origin + "/home", { method: "HEAD" });
    assert.equal(homeHead.status, 200);
    assert.equal(await homeHead.text(), "");
    const admin = ownerSession(accounts, "test-hub-password");
    assert.equal((await call("/api/devices")).status, 401);
    await accounts.join(accounts.createInvite().token, "guest", "a long enough password");
    const guest = accounts.createSession("guest");
    assert.equal((await call("/api/devices", "GET", undefined, guest)).status, 403, "accounts start without access");
    assert.equal((await call("/api/devices/enroll", "POST", { id: "x", name: "X" }, guest)).status, 403);
    accounts.setGrants("guest", [{ node: catalog.defaultNode, scopes: ["devices"] }]);
    assert.equal((await call("/api/devices", "GET", undefined, guest)).status, 200, "the devices scope grants access");
    const issued = await call("/api/devices/enroll", "POST", { id: "pico-api", name: "API Pico" }, admin);
    assert.equal(issued.status, 201);
    const token = issued.body["token"];
    assert.ok(typeof token === "string");
    assert.equal((await call("/api/devices", "GET", undefined, token)).status, 401);
    const ping = {
      bootId: fanReport.bootId,
      sequence: 0,
      firmware: "test/1",
      uptimeSeconds: 20,
      freeHeapBytes: 90000,
      status: "healthy",
    };
    const path = "/api/devices/pico-api/health";
    assert.equal((await call(path, "POST", ping, admin)).status, 401);
    assert.equal((await call(path, "POST", ping, token, true)).status, 426);
    assert.equal((await call(path, "POST", { ...ping, extra: "typo" }, token)).status, 400);
    assert.equal((await call(path, "POST", ping, token)).status, 201);
    assert.equal((await call(path, "POST", ping, token)).body["duplicate"], true);
    assert.equal(store.logs("pico-api").logs.length, 1);
    const wiring = wiringCatalog().defaults;
    const simulatePath = "/api/devices/picos/simulate";
    const sim = {
      transport: "esp8285",
      wiring: { ...wiring, sensor: { ...wiring.sensor, enabled: true }, fan: { ...wiring.fan, enabled: true } },
      temperature: 40,
      percent: 30,
      automatic: true,
      pwmInverted: false,
      sensorPowered: true,
      encoderPowered: false,
      encoderSteps: 0,
      fans: [{ pwm: 15, tach: 14, supplyVolts: 12, ratedVolts: 12, override: null }],
    };
    assert.equal((await call(simulatePath, "POST", sim, token)).status, 401);
    assert.equal(
      (await call(simulatePath, "POST", sim, admin, false, { Origin: "https://attacker.invalid" })).status,
      403,
    );
    assert.equal((await call(simulatePath, "POST", { ...sim, script: "unexpected" }, admin)).status, 400);
    assert.equal((await call(simulatePath, "POST", { ...sim, temperature: 9999 }, admin)).status, 400);
    assert.equal((await call(simulatePath, "POST", { ...sim, transport: "unknown" }, admin)).status, 400);
    const radioPins = { ...sim, wiring: { ...sim.wiring, sensor: { ...sim.wiring.sensor, sda: 0, scl: 1 } } };
    assert.equal((await call(simulatePath, "POST", radioPins, guest)).status, 400);
    assert.equal((await call(simulatePath, "POST", { ...radioPins, transport: "native" }, guest)).status, 200);
    const result = await call(simulatePath, "POST", sim, guest);
    assert.equal(result.status, 200);
    assert.equal(result.body["raw"], 640);
    assert.equal(result.body["temperature"], 40);
    assert.deepEqual(result.body["fans"], [
      {
        percent: 50,
        hz: 25000,
        pwm: 15,
        powered: true,
        rpm: 1200,
        motorRpm: 1200,
        signalPercent: 50,
        inverted: false,
        tach: { gpio: 14, pulses: 40, pulsesPerRevolution: 2, elapsedMilliseconds: 1000 },
      },
    ]);
    const reads = [
      { address: 24, register: 6, bytes: [0, 84] },
      { address: 24, register: 7, bytes: [4, 0] },
      { address: 24, register: 5, bytes: [2, 128] },
    ];
    assert.deepEqual(result.body["transfers"], [...reads, ...reads]);
    const channels = [
      { pwm: 15, tach: 14, supplyVolts: 12, ratedVolts: 12, override: 0 },
      { pwm: 12, tach: null, supplyVolts: 12, ratedVolts: 12, override: 75 },
    ];
    const custom = await call(simulatePath, "POST", { ...sim, fans: channels }, guest);
    assert.equal(custom.status, 200);
    assert.deepEqual(
      (custom.body["fans"] as { motorRpm: number }[]).map((f) => f.motorRpm),
      [0, 1800],
    );
    for (const override of [101, -1, 2.5, "50"])
      assert.equal(
        (await call(simulatePath, "POST", { ...sim, fans: [{ ...channels[0], override }] }, guest)).status,
        400,
      );
    assert.equal(
      (await call(simulatePath, "POST", { ...sim, fans: [channels[0], { ...channels[1], pwm: 15 }] }, guest)).status,
      400,
    );
    assert.equal(store.configurations.get("pico-api"), null);
    const configurationPath = "/api/devices/pico-api/configuration";
    const configurationReport = {
      features: ["wifi", "health", "mcp9808", "fan"],
      installId: "a".repeat(32),
      uniqueId: "0123456789abcdef",
      transport: "esp8285",
      appliedRevision: 0,
      wiring,
      celsius: null,
      sensorError: null,
    };
    assert.equal(
      (
        await call(configurationPath + "/report", "POST", configurationReport, admin, false, {
          "CF-Connecting-IP": "192.0.2.123",
        })
      ).status,
      401,
    );
    assert.equal((await call(configurationPath + "/report", "POST", configurationReport, token, true)).status, 426);
    assert.equal((await call(configurationPath + "/report", "POST", configurationReport, token)).status, 200);
    assert.equal((await call(configurationPath, "GET", undefined, token)).status, 401);
    assert.equal((await call(configurationPath, "PUT", wiring, token)).status, 401);
    assert.equal(
      (await call(configurationPath, "PUT", wiring, admin, false, { Origin: "https://attacker.invalid" })).status,
      403,
    );
    const expectedWiring = { "If-Match": `"${configurationReport.installId}.0"` };
    const configuration = await call(configurationPath, "PUT", wiring, admin, false, expectedWiring);
    assert.equal(configuration.status, 202);
    assert.equal(store.configurations.get("pico-api")?.revision, 1);
    const saved = store.configurations.get("pico-api");
    for (const headers of [expectedWiring, { "If-Match": `"${"b".repeat(32)}.1"` }, { "If-Match": "invalid" }]) {
      assert.equal((await call(configurationPath, "PUT", wiring, admin, false, headers)).status, 412);
      assert.deepEqual(store.configurations.get("pico-api"), saved);
    }
    await call(configurationPath + "/report", "POST", { ...configurationReport, appliedRevision: 1 }, token);
    assert.equal(store.configurations.get("pico-api")?.appliedRevision, 1);
    assert.equal((await call("/api/devices/picos", "GET", undefined, guest)).status, 200);

    const debugPath = "/api/devices/pico-api/debug";
    assert.equal((await call(debugPath, "POST", {}, token)).status, 401);
    assert.equal((await call(debugPath, "POST", {}, guest, false, { Origin: "https://attacker.invalid" })).status, 403);
    assert.equal((await call(debugPath, "GET", undefined, admin)).status, 405);
    assert.equal((await call(debugPath, "POST", {}, guest)).status, 200);
    const debugReport = async (debug?: unknown) =>
      call(configurationPath + "/report", "POST", { ...configurationReport, appliedRevision: 1, debug }, token);
    const session = (await debugReport()).body["debug"];
    assert.equal(typeof session, "string");
    const sample = [0, 50, 408, 25.5, null, 0, 25000, 2, 0, null];
    const batch = {
      session,
      bootId: ping.bootId,
      samples: [sample, [1, 100, null, null, "No response", 65535, 25000, 4, 1, null]],
    };
    const delayed = await call(configurationPath + "/report", "POST", { ...configurationReport, debug: batch }, token);
    assert.equal(delayed.status, 200);
    assert.equal(delayed.body["debug"], null);
    const changed = { ...wiring, sensor: { ...wiring.sensor, enabled: true, sda: 8, scl: 9 } };
    const conflicting = await call(
      configurationPath + "/report",
      "POST",
      { ...configurationReport, appliedRevision: 1, wiring: changed, debug: batch },
      token,
    );
    assert.equal(conflicting.status, 409);
    assert.deepEqual((await call(debugPath, "POST", {}, admin)).body["samples"], []);
    assert.equal((await debugReport({ ...batch, samples: [[0, 1]] })).status, 400);
    await debugReport({ ...batch, bootId: "old" });
    assert.deepEqual((await call(debugPath, "POST", {}, admin)).body["samples"], []);
    await debugReport(batch);
    await debugReport(batch);
    const observed = (await call(debugPath, "POST", {}, guest)).body;
    assert.equal(observed["rpm"], 1200);
    assert.deepEqual(observed["samples"], [
      {
        sequence: 0,
        elapsed: 50,
        raw: 408,
        celsius: 25.5,
        error: null,
        percent: 100,
        hz: 25000,
        edges: 2,
        level: 0,
        encoder: null,
      },
      {
        sequence: 1,
        elapsed: 100,
        raw: null,
        celsius: null,
        error: "No response",
        percent: 0,
        hz: 25000,
        edges: 4,
        level: 1,
        encoder: null,
      },
    ]);
    await debugReport({ ...batch, samples: [[4, 250, ...sample.slice(2)]] });
    assert.equal((await call(debugPath, "POST", {}, admin)).body["skipped"], 2);

    const fanPath = "/api/devices/pico-api/fan";
    assert.equal((await call(fanPath, "GET", undefined, admin)).status, 404);
    assert.equal((await call(fanPath + "/report", "POST", fanReport, admin)).status, 401);
    assert.equal((await call(fanPath + "/report", "POST", fanReport, token, true)).status, 426);
    assert.equal((await call(fanPath + "/report", "POST", fanReport, token)).status, 200);
    assert.equal((await call(fanPath, "GET", undefined, token)).status, 401);
    assert.equal((await call(fanPath, "GET", undefined, guest)).status, 200);
    assert.equal((await call(fanPath, "PUT", { percentSetting: 25 }, token)).status, 401);
    assert.equal(
      (await call(fanPath, "PUT", { percentSetting: 25 }, admin, false, { Origin: "https://attacker.invalid" })).status,
      403,
    );
    assert.equal((await call(fanPath, "PUT", { percentSetting: 101 }, admin)).status, 400);
    const requested = await call(fanPath, "PUT", { percentSetting: 25 }, admin);
    assert.equal(requested.status, 202);
    assert.equal(store.fan.get("pico-api").pending, true);
    await call(
      fanPath + "/report",
      "POST",
      {
        ...fanReport,
        sequence: 1,
        appliedRevision: store.fan.get("pico-api").revision,
        percentCurrent: 25,
      },
      token,
    );
    assert.equal(store.fan.get("pico-api").pending, false);
    const capture = {
      bootId: ping.bootId,
      sequence: 0,
      bus: 0,
      startUs: 0,
      endUs: 1000000,
      data: "a632001122",
      dropped: 0,
    };
    const capturePath = "/api/devices/pico-api/i2c";
    assert.equal((await call(capturePath, "POST", capture, admin)).status, 401);
    assert.equal((await call(capturePath, "POST", capture, token, true)).status, 426);
    assert.equal((await call(capturePath, "POST", capture, token)).status, 200);
    assert.equal((await call(capturePath, "POST", capture, token)).body["duplicate"], true);
    assert.equal((await call(capturePath, "GET", undefined, token)).status, 401);
    assert.equal((await call(capturePath, "GET", undefined, admin)).status, 200);
    assert.equal(store.i2c.logs("pico-api").logs[0]?.data, capture.data);
    const largeCaptures = 8;
    for (let sequence = 1; sequence <= largeCaptures; sequence++) {
      store.i2c.record("pico-api", {
        ...capture,
        sequence,
        startUs: sequence * 1000000,
        endUs: (sequence + 1) * 1000000,
        data: "aa".repeat(settings.i2c.maxDataBytes),
      });
    }
    let liveText = "";
    let snapshotReady: () => void = () => {};
    const snapshot = new Promise<void>((resolve) => {
      snapshotReady = resolve;
    });
    const liveDone = new Promise<void>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          servername: "localhost",
          ca,
          port,
          path: capturePath + "/events",
          headers: { Authorization: "Bearer " + guest },
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.on("data", (chunk: Buffer) => {
            liveText += chunk.toString();
            const start = liveText.indexOf("event: snapshot");
            if (start >= 0 && liveText.indexOf("\n\n", start) >= 0) snapshotReady();
          });
          res.on("end", resolve);
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end();
    });
    await snapshot;
    assert.match(liveText, /a632001122/);
    accounts.setGrants("guest", [{ node: catalog.defaultNode, scopes: [] }]);
    await call(
      capturePath,
      "POST",
      {
        ...capture,
        sequence: largeCaptures + 1,
        startUs: (largeCaptures + 1) * 1000000,
        endUs: (largeCaptures + 2) * 1000000,
        data: "ffeedd",
      },
      token,
    );
    await liveDone;
    assert.match(liveText, /event: denied/);
    assert.ok(!liveText.includes("ffeedd"), "revoked viewers receive no new raw bytes");
    assert.equal((await call("/api/devices/pico-api", "PATCH", { name: "Updated" }, admin)).status, 200);
    assert.equal(store.get("pico-api").name, "Updated");
    assert.equal(
      (
        await call("/api/devices/pico-api", "PATCH", { name: "Attack" }, admin, false, {
          Origin: "https://attacker.invalid",
        })
      ).status,
      403,
    );
    assert.equal((await call("/api/devices/pico-api/logs?limit=500", "GET", undefined, admin)).status, 400);
    secure.once("request", (incoming) => {
      incoming.once("data", () => {
        store.rotate("pico-api");
      });
    });
    assert.equal(
      (await call(path, "POST", ping, token)).status,
      401,
      "a rotated credential cannot finish an in-flight report",
    );
    assert.equal((await call("/api/devices/pico-api/revoke", "POST", {}, admin)).status, 200);
    assert.equal((await call(path, "POST", ping, token)).status, 401);
    assert.equal((await call(capturePath, "POST", { ...capture, sequence: 1 }, token)).status, 401);
    assert.equal(store.logs("pico-api").logs.length, 1);
    await assert.rejects(
      new Promise<void>((resolve, reject) => {
        const req = request({ hostname: "127.0.0.1", servername: "localhost", port, path: "/healthz" }, () => {
          resolve();
        });
        req.on("error", reject);
        req.end();
      }),
      /self.signed|certificate/i,
    );
  } finally {
    await Promise.all([close(secure), close(insecure)]);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("device inventory includes registered Matter nodes without issuing Pico credentials", async () => {
  const nodes: NodeSummary[] = [];
  const controller: MatterAdmin = {
    ...matter,
    ready: true,
    nodes: () => nodes,
    register: () => {
      nodes.push({
        lastSeen: null,
        uptimeSeconds: null,
        uptimeObservedAt: null,
        type: "Unknown",
        capabilities: ["Power"],
        nodeId: 42,
        available: true,
        isBridge: false,
        lightEndpoints: [1],
        vendor: "Acme",
        product: "Lamp",
        label: "Desk",
      });
      return Promise.resolve({ node_id: 42, available: true, is_bridge: false });
    },
  };
  const store = new HealthStore(":memory:");
  const accounts = new Accounts(":memory:");
  const server = httpServer(
    new Api(new Hub(), controller, "inventory-test-password", accounts, new Clicks(":memory:"), silentLog, {
      health: store,
      layoutPath: null,
      organization: null,
      secrets: null,
      picos: null,
    }).handle,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = {
    Authorization: `Bearer ${ownerSession(accounts, "inventory-test-password")}`,
    "Content-Type": "application/json",
  };
  try {
    for (const id of ["0", "01", "-1", "9007199254740992"]) {
      const response = await fetch(origin + "/api/matter/nodes/" + id, { method: "DELETE", headers });
      assert.equal(response.status, 400);
    }
    const registration = await fetch(origin + "/api/matter/register", {
      method: "POST",
      headers,
      body: JSON.stringify({ code: "12345678901", instanceName: "desk" }),
    });
    assert.equal(registration.status, 201);
    const response = await fetch(origin + "/api/devices", { headers });
    const inventory = (await response.json()) as {
      devices: unknown[];
      matterNodes: NodeSummary[];
      matterConnected: boolean;
    };
    assert.deepEqual(inventory.devices, []);
    assert.equal(inventory.matterConnected, true);
    assert.deepEqual(
      inventory.matterNodes,
      nodes.map((node) => ({ ...node, assignedType: null, groups: [], groupIds: [] })),
    );
    assert.equal(inventory.matterNodes[0]?.nodeId, 42);
    assert.deepEqual(store.list(), []);
  } finally {
    await close(server);
    store.close();
  }
});
