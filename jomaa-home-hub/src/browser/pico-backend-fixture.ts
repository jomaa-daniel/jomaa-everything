import { settings } from "../settings.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { chromium, type Browser } from "playwright-core";
import { Accounts } from "../accounts.js";
import { hubApi } from "../hub-api.js";
import { Clicks } from "../clicks.js";
import { HealthStore } from "../health/store.js";
import { Hub } from "../hub.js";
import { parseJson } from "../json.js";
import { silentLog } from "../log.js";
import type { MatterAdmin } from "../matter/nodes.js";
import { catalog } from "../nodes.js";
import { imageSettings, PicoRuns, type PicoImager, type PicoState, type PicoTarget } from "../picos.js";
import { wiringCatalog, type PicoWiring } from "../pico-wiring.js";

const matter: MatterAdmin = {
  ready: false,
  nodes: () => [],
  discover: () => Promise.reject(new Error("Unexpected Matter discovery")),
  register: () => Promise.reject(new Error("Unexpected Matter registration")),
  rename: () => Promise.reject(new Error("Unexpected Matter rename")),
  commission: () => Promise.reject(new Error("Unexpected Matter commissioning")),
  setWiFiCredentials: () => Promise.resolve(),
  setThreadDataset: () => Promise.resolve(),
  removeNode: () => Promise.reject(new Error("Unexpected Matter removal")),
};

export const usbTarget: PicoTarget = {
  id: "runtime-usb-integration",
  name: "USB integration Pico",
  uniqueId: "fedcba9876543210",
  mode: "runtime",
  description: "Simulated USB Pico",
  available: true,
  unavailableReason: null,
};
export const wifiId = "wifi-integration";
const password = "pico integration owner password";
const initialWiring = (): PicoWiring => {
  const defaults = wiringCatalog().defaults;
  return { ...defaults, sensor: { ...defaults.sensor, enabled: true } };
};
const readFixture = (file: string): unknown => parseJson(readFileSync(file, "utf8"));

/** Stores the simulated Pico's image, wiring, credentials and user file on disk. */
class PicoFiles {
  constructor(
    readonly directory: string,
    features: string[],
  ) {
    mkdirSync(directory);
    this.write("image.json", { features, installId: "a".repeat(32) });
    this.write("wiring.json", { revision: 0, wiring: initialWiring() });
    this.write("device_config.json", {
      wifi_ssid: "Fixture network",
      wifi_password: "private-device-fixture",
      wifi_transport: "native",
    });
    writeFileSync(join(directory, "notes.txt"), "Keep this Pico file.");
  }
  write(name: string, value: unknown) {
    writeFileSync(join(this.directory, name), JSON.stringify(value));
  }
  get image() {
    return readFixture(join(this.directory, "image.json")) as { features: string[]; installId: string };
  }
  get connections() {
    return readFixture(join(this.directory, "wiring.json")) as { revision: number; wiring: PicoWiring };
  }
  state(): PicoState {
    const config = readFixture(join(this.directory, "device_config.json")) as {
      wifi_ssid: string;
      wifi_transport: "native";
    };
    return {
      features: this.image.features,
      wiring: this.connections.wiring,
      wifi: { ssid: config.wifi_ssid, transport: config.wifi_transport },
    };
  }
  savedFiles() {
    return ["device_config.json", "notes.txt"].map((name) => readFileSync(join(this.directory, name), "utf8"));
  }
}

/** Simulates USB operations at the production PicoImager boundary. */
class UsbPico implements PicoImager {
  configureCalls = 0;
  flashCalls = 0;
  moduleRestarts = 0;
  private pause: Promise<void> = Promise.resolve();
  private started: (() => void) | null = null;
  constructor(readonly files: PicoFiles) {}
  discover() {
    return Promise.resolve([usbTarget]);
  }
  catalog(): ReturnType<PicoImager["catalog"]> {
    return Promise.reject(new Error("Unexpected imaging catalog request"));
  }
  state(id: string) {
    assert.equal(id, usbTarget.id);
    return Promise.resolve(this.files.state());
  }
  holdNextSave() {
    let release!: () => void;
    this.pause = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      this.started = resolve;
    });
    return { started, release };
  }
  async configure(id: string, wiring: PicoWiring) {
    assert.equal(id, usbTarget.id);
    this.configureCalls++;
    this.started?.();
    await this.pause;
    this.files.write("wiring.json", { revision: 0, wiring });
    this.files.write("image.json", { ...this.files.image, installId: "c".repeat(32) });
    this.moduleRestarts++;
    return this.files.state();
  }
  flash(): Promise<void> {
    this.flashCalls++;
    return Promise.reject(new Error("Configuration must not flash a Pico"));
  }
}

class HttpsClient {
  constructor(
    readonly origin: string,
    private readonly ca: Buffer,
  ) {}
  post(path: string, value: unknown, token?: string): Promise<{ status: number; body: unknown }> {
    return new Promise((resolve, reject) => {
      const req = request(
        new URL(path, this.origin),
        {
          method: "POST",
          ca: this.ca,
          agent: false,
          headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("error", reject);
          res.on("end", () => {
            try {
              resolve({ status: res.statusCode ?? 0, body: parseJson(Buffer.concat(chunks).toString("utf8")) });
            } catch (error) {
              reject(error instanceof Error ? error : new Error(String(error)));
            }
          });
        },
      );
      req.setTimeout(10000, () => req.destroy(new Error("Fixture HTTPS request timed out")));
      req.on("error", reject);
      req.end(JSON.stringify(value));
    });
  }
}

/** Sends authenticated device reports through the real HTTPS API. */
class WifiPico {
  private token = "";
  moduleRestarts = 0;
  constructor(
    readonly files: PicoFiles,
    private readonly client: HttpsClient,
  ) {}
  firmwareCredentials() {
    const endpoint = new URL(this.client.origin);
    return {
      id: wifiId,
      token: this.token,
      hub_host: endpoint.hostname,
      hub_port: Number(endpoint.port),
      interval_seconds: 15,
      wifi_ssid: "Fixture network",
      wifi_password: "private-device-fixture",
      wifi_transport: "native",
      ca_file: "health_ca.der",
    };
  }
  async enroll(admin: string) {
    const issued = await this.client.post(
      "/api/devices/enroll",
      { id: wifiId, name: "Wi-Fi integration Pico", intervalSeconds: 15 },
      admin,
    );
    assert.equal(issued.status, 201);
    const value = issued.body as { token: string };
    assert.equal(typeof value.token, "string");
    this.token = value.token;
    const heartbeat = await this.client.post(
      `/api/devices/${wifiId}/health`,
      {
        bootId: "a".repeat(16),
        sequence: 0,
        firmware: "jomaa-pico-health/integration",
        uptimeSeconds: 1,
        freeHeapBytes: 128000,
        ip: "192.0.2.44",
        status: "healthy",
      },
      this.token,
    );
    assert.equal(heartbeat.status, 201);
    await this.report();
  }
  async report(claimedRevision = this.files.connections.revision) {
    const modules = this.files.image.features.map((id) => ({
      id,
      version: "c".repeat(64),
      enabled: true,
      revision: 0,
      config: { retrySeconds: 5, retryMaxSeconds: 60 },
      instanceId: "d".repeat(32),
      state: "running",
      error: null,
      ready: true,
      data: {},
    }));
    const moduleReport = await this.client.post(
      `/api/devices/${wifiId}/modules/report`,
      {
        installId: this.files.image.installId,
        bootId: "a".repeat(16),
        ip: "192.0.2.44",
        firmware: "jomaa-pico-health/integration",
        modules,
        lastUpdate: null,
        processedCommands: {},
        commandErrors: {},
      },
      this.token,
    );
    assert.equal(moduleReport.status, 200);
    const response = await this.client.post(
      `/api/devices/${wifiId}/configuration/report`,
      {
        features: this.files.image.features,
        installId: this.files.image.installId,
        uniqueId: "0123456789abcdef",
        transport: "native",
        appliedRevision: claimedRevision,
        wiring: this.files.connections.wiring,
        hardware: {
          pwm: this.files.connections.wiring.fan.enabled
            ? {
                gpio: this.files.connections.wiring.fan.pwm,
                tachGpio: this.files.connections.wiring.fan.tach,
                frequencyHz: 25000,
                dutyU16: 0,
              }
            : null,
          sensor: this.files.connections.wiring.sensor.enabled
            ? {
                bus: this.files.connections.wiring.sensor.bus,
                sda: this.files.connections.wiring.sensor.sda,
                scl: this.files.connections.wiring.sensor.scl,
                address: this.files.connections.wiring.sensor.address,
              }
            : null,
        },
        celsius: 24.5,
        sensorError: null,
      },
      this.token,
    );
    assert.equal(response.status, 200);
    const value = response.body as { ok: boolean; revision: number; wiring: PicoWiring };
    assert.equal(value.ok, true);
    return { revision: value.revision, wiring: value.wiring };
  }
  apply(command: { revision: number; wiring: PicoWiring }) {
    this.files.write("wiring.json", command);
    this.moduleRestarts++;
  }
  removeFanImage() {
    this.files.write("image.json", { features: ["health", "wifi", "mcp9808"], installId: "b".repeat(32) });
    this.files.write("wiring.json", {
      revision: 0,
      wiring: { ...this.files.connections.wiring, fan: { ...this.files.connections.wiring.fan, enabled: false } },
    });
  }
}

export async function openFixture(t: TestContext, viewport: { width: number; height: number }, accountLogin = false) {
  const directory = mkdtempSync(join(tmpdir(), "pico-integrated-"));
  const resources: { server?: Server; browser?: Browser; health?: HealthStore; accounts?: Accounts; clicks?: Clicks } =
    {};
  t.after(async () => {
    const { server, browser, health, accounts, clicks } = resources;
    try {
      await browser?.close();
    } finally {
      try {
        if (server) {
          const closing = new Promise<void>((resolve, reject) => {
            server.close((error) => {
              if (error) reject(error);
              else resolve();
            });
          });
          server.closeAllConnections();
          await closing;
        }
      } finally {
        health?.close();
        accounts?.close();
        clicks?.close();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });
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
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      join(directory, "key.pem"),
      "-out",
      join(directory, "cert.pem"),
    ],
    { stdio: "ignore" },
  );
  const ca = readFileSync(join(directory, "cert.pem"));
  const accounts = (resources.accounts = new Accounts(join(directory, "accounts.sqlite"), settings.accounts));
  const clicks = (resources.clicks = new Clicks(":memory:"));
  let clock = Date.now();
  let health = (resources.health = new HealthStore(join(directory, "health.sqlite")));
  health.now = () => clock;
  const usb = new UsbPico(new PicoFiles(join(directory, "usb"), ["health", "wifi", "mcp9808"]));
  const makeApi = () => {
    return hubApi({
      hub: new Hub(),
      matter: matter,
      password: password,
      accounts: accounts,
      log: silentLog,
      prefetch: { clicks: clicks, settings: settings.prefetch },
      tailscale: null,
      health: { store: health, i2c: settings.i2c, page: settings.health },
      layoutPath: null,
      organization: null,
      secrets: null,
      picos: new PicoRuns(usb, imageSettings(), null),
    });
  };
  let api = makeApi();
  const requests: { method: string; path: string; status: number }[] = [];
  const server = (resources.server = createServer(
    { key: readFileSync(join(directory, "key.pem")), cert: ca },
    (req, res) => {
      res.on("finish", () =>
        requests.push({
          method: req.method ?? "",
          path: new URL(req.url ?? "/", "https://fixture").pathname,
          status: res.statusCode,
        }),
      );
      api.handle(req, res);
    },
  ));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = new HttpsClient(origin, ca);
  const login = await client.post("/api/login", { password });
  assert.equal(login.status, 200);
  const wifi = new WifiPico(new PicoFiles(join(directory, "wifi"), ["health", "wifi", "mcp9808", "fan"]), client);
  await wifi.enroll((login.body as { token: string }).token);
  if (accountLogin) {
    const { token } = accounts.createInvite();
    await accounts.join(token, "pico-user", "pico integration guest password");
    accounts.setGrants("pico-user", [{ node: catalog.defaultNode, scopes: ["devices"] }]);
  }
  const browser = (resources.browser = await chromium.launch({
    channel: process.env["PICO_TEST_BROWSER_CHANNEL"] ?? "chrome",
    headless: true,
  }));
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
  const external: string[] = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });
  await page.goto(origin + "/manage/imaging");
  if (accountLogin) await page.locator("#username").fill("pico-user");
  await page.locator("#password").fill(accountLogin ? "pico integration guest password" : password);
  const signingIn = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/login",
  );
  await page.locator("#login-form button").click();
  const signedIn = await signingIn;
  assert.equal(signedIn.status(), 200, await signedIn.text());
  await page.locator("#pico-select").waitFor();
  return {
    page,
    origin,
    ca,
    client,
    advanceTime() {
      clock += 6000;
    },
    usb,
    wifi,
    requests,
    store() {
      return health;
    },
    restartBackend() {
      health.close();
      health = resources.health = new HealthStore(join(directory, "health.sqlite"));
      health.now = () => clock;
      api = makeApi();
    },
  };
}
