import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { chromium, type Browser } from "playwright-core";
import { Accounts } from "../accounts.js";
import { Api } from "../api.js";
import { Clicks } from "../clicks.js";
import { HealthStore } from "../health/store.js";
import { Hub } from "../hub.js";
import { parseJson } from "../json.js";
import { silentLog } from "../log.js";
import type { MatterAdmin } from "../matter/nodes.js";
import { catalog } from "../nodes.js";
import { imageSettings, PicoRuns, type PicoImager, type PicoState, type PicoTarget } from "../picos.js";
import { configurationTag } from "../pico-pins.js";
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

const usbTarget: PicoTarget = {
  id: "runtime-usb-integration",
  name: "USB integration Pico",
  uniqueId: "fedcba9876543210",
  mode: "runtime",
  description: "Simulated USB Pico",
  available: true,
  unavailableReason: null,
};
const wifiId = "wifi-integration";
const wifiUniqueId = "0123456789abcdef";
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
  connected = true;
  legacy = false;
  configureCalls = 0;
  flashCalls = 0;
  restarts = 0;
  private pause: Promise<void> = Promise.resolve();
  private started: (() => void) | null = null;
  constructor(readonly files: PicoFiles) {}
  discover() {
    return Promise.resolve(this.connected ? [usbTarget] : []);
  }
  catalog(): ReturnType<PicoImager["catalog"]> {
    return Promise.reject(new Error("Unexpected imaging catalog request"));
  }
  state(id: string) {
    assert.equal(id, usbTarget.id);
    return Promise.resolve(this.legacy ? { features: ["health", "wifi"], wifi: null } : this.files.state());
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
    this.restarts++;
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
  restarts = 0;
  debugSession: string | null = null;
  constructor(
    readonly files: PicoFiles,
    private readonly client: HttpsClient,
  ) {}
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
  async report(claimedRevision = this.files.connections.revision, samples?: unknown[]) {
    const response = await this.client.post(
      `/api/devices/${wifiId}/configuration/report`,
      {
        features: this.files.image.features,
        installId: this.files.image.installId,
        uniqueId: wifiUniqueId,
        transport: "native",
        appliedRevision: claimedRevision,
        debug: samples ? { session: this.debugSession, bootId: "a".repeat(16), samples } : undefined,
        wiring: this.files.connections.wiring,
        celsius: 24.5,
        sensorError: null,
      },
      this.token,
    );
    assert.equal(response.status, 200);
    const value = response.body as { ok: boolean; revision: number; wiring: PicoWiring; debug: string | null };
    this.debugSession = value.debug;
    assert.equal(value.ok, true);
    return { revision: value.revision, wiring: value.wiring };
  }
  apply(command: { revision: number; wiring: PicoWiring }) {
    this.files.write("wiring.json", command);
    this.restarts++;
  }
  removeFanImage() {
    this.files.write("image.json", {
      features: this.files.image.features.filter((feature) => feature !== "fan"),
      installId: "b".repeat(32),
    });
    this.files.write("wiring.json", {
      revision: 0,
      wiring: { ...this.files.connections.wiring, fan: { ...this.files.connections.wiring.fan, enabled: false } },
    });
  }
}

async function openFixture(t: TestContext, viewport: { width: number; height: number }, accountLogin = false) {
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
  const accounts = (resources.accounts = new Accounts(join(directory, "accounts.sqlite")));
  const clicks = (resources.clicks = new Clicks(":memory:"));
  let health = (resources.health = new HealthStore(join(directory, "health.sqlite")));
  const usb = new UsbPico(new PicoFiles(join(directory, "usb"), ["health", "wifi", "mcp9808"]));
  const makeApi = () => {
    return new Api(new Hub(), matter, password, accounts, clicks, silentLog, {
      health,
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
  const wifi = new WifiPico(
    new PicoFiles(join(directory, "wifi"), ["health", "wifi", "mcp9808", "fan", "encoder", "ws2815"]),
    client,
  );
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
  await page.goto(origin + "/debug");
  if (accountLogin) await page.locator("#username").fill("pico-user");
  await page.locator("#password").fill(accountLogin ? "pico integration guest password" : password);
  const signingIn = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/login",
  );
  await page.locator("#login-form button").click();
  const signedIn = await signingIn;
  assert.equal(signedIn.status(), 200, await signedIn.text());
  await page.locator("#pico-list button").first().waitFor();
  return {
    page,
    origin,
    usb,
    wifi,
    requests,
    store() {
      return health;
    },
    restartBackend() {
      health.close();
      health = resources.health = new HealthStore(join(directory, "health.sqlite"));
      api = makeApi();
    },
  };
}

test("Browser saves USB wiring through the real backend and preserves installed features and files", async (t) => {
  const fixture = await openFixture(t, { width: 1440, height: 1000 }, true);
  const { page, usb, origin } = fixture;
  await page.locator(`[data-target="${usbTarget.uniqueId}"]`).click();
  await page.locator("#sensor-fields").waitFor();
  assert.ok(await page.locator("#fan-fields").isHidden());
  assert.ok(await page.locator("#add-fan").isHidden());
  const originalFiles = usb.files.savedFiles();
  const originalFeatures = usb.files.image.features;
  await page.locator('[data-signal="sda"]').click();
  await page.locator('[data-signal="sda"]').click();
  await page.locator('[data-gpio="8"]').click();
  const held = usb.holdNextSave();
  t.after(held.release);
  const savedResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname === `/api/picos/${usbTarget.id}/configuration`,
  );
  await page.getByRole("button", { name: "Save connections", exact: true }).click();
  try {
    await Promise.race([
      held.started,
      savedResponse.then((response) => {
        throw new Error(`USB save returned HTTP ${response.status()} before reaching the Pico`);
      }),
    ]);
    assert.ok(await page.locator("#pico-list button").first().isDisabled());
    const concurrent = await page.request.put(origin + `/api/picos/${usbTarget.id}/configuration`, {
      data: usb.files.connections.wiring,
    });
    assert.equal(concurrent.status(), 409);
    assert.equal(usb.configureCalls, 1);
  } finally {
    held.release();
  }
  assert.equal((await savedResponse).status(), 200);
  await page.locator("#apply-status", { hasText: "Saved" }).waitFor();
  assert.equal(usb.files.connections.wiring.sensor.sda, 8);
  assert.equal(usb.restarts, 1);
  assert.equal(usb.flashCalls, 0);
  assert.deepEqual(usb.files.savedFiles(), originalFiles);
  assert.deepEqual(usb.files.image.features, originalFeatures);
  const desired = usb.files.connections.wiring;
  const unsupported = await page.request.put(origin + `/api/picos/${usbTarget.id}/configuration`, {
    data: { ...desired, fan: { ...desired.fan, enabled: true } },
  });
  assert.equal(unsupported.status(), 400);
  assert.match(await unsupported.text(), /not imaged/);
  assert.equal(usb.configureCalls, 1);
  const invalidBus = await page.request.put(origin + `/api/picos/${usbTarget.id}/configuration`, {
    data: { ...desired, sensor: { ...desired.sensor, scl: 7 } },
  });
  assert.equal(invalidBus.status(), 400);
  assert.equal(usb.configureCalls, 1);
  assert.deepEqual(usb.files.connections.wiring, desired);
  await page.goto("about:blank");
  fixture.restartBackend();
  await page.goto(origin + "/debug");
  await page.locator(`[data-target="${usbTarget.uniqueId}"][aria-pressed=true]`).waitFor();
  await page.locator("#sensor-fields").waitFor();
  assert.equal(await page.locator('[data-gpio="8"]').getAttribute("data-wire"), "sda");
  assert.deepEqual(usb.files.savedFiles(), originalFiles);
  assert.ok(
    fixture.requests.some(
      (entry) =>
        entry.path === `/api/picos/${usbTarget.id}/configuration` && entry.method === "PUT" && entry.status === 200,
    ),
  );
});

test("Browser queues Wi-Fi wiring in the real backend until the mocked Pico applies and reports it", async (t) => {
  const fixture = await openFixture(t, { width: 390, height: 844 });
  const { page, wifi, origin } = fixture;
  const image = wifi.files.image;
  wifi.files.write("image.json", {
    ...image,
    installId: "d".repeat(32),
    features: [...image.features, "i2c", "button"],
  });
  await wifi.report();
  await page.locator(`[data-target="${wifiUniqueId}"]`).click();
  await page.locator("#sensor-fields").waitFor();
  await page.locator("#add-fan:enabled").waitFor();
  await page.locator('[data-signal="sda"]').click();
  await page.locator('[data-signal="sda"]').click();
  await page.locator('[data-gpio="8"]').click();
  await page.locator("#add-fan").click();
  await page.locator('[data-signal="pwm"]').click();
  assert.ok(await page.locator('[data-gpio="4"]').isEnabled());
  assert.ok(await page.locator('[data-gpio="6"]').isDisabled());
  const before = fixture.store().configurations.get(wifiId);
  assert.ok(before);
  const reserved = await page.request.put(origin + `/api/devices/${wifiId}/configuration`, {
    data: {
      ...before.wiring,
      sensor: { ...before.wiring.sensor, sda: 8 },
      fan: { ...before.wiring.fan, enabled: true, pwm: 6 },
    },
  });
  assert.equal(reserved.status(), 400);
  assert.match(await reserved.text(), /raw I²C logging pins/);
  assert.deepEqual(fixture.store().configurations.get(wifiId), before);
  await page.locator('[data-gpio="22"]').click();
  await page.locator("#open-simulator").click();
  await page.locator("#add-encoder").click();
  await page.locator('[data-signal="clk"]').click();
  assert.ok(await page.locator('[data-gpio="22"]').isDisabled());
  await page.locator('[data-gpio="18"]').click();
  await page.locator('[data-signal="dt"]').click();
  await page.locator('[data-gpio="19"]').click();
  await page.locator('[data-port="encoder-power"]').click();
  await page.locator('[data-source="36"]').click();
  await page.locator('[data-port="encoder-ground"]').click();
  await page.locator('[data-source="38"]').click();
  await page.getByRole("button", { name: "Turn counterclockwise" }).click();
  await page.locator("#encoder-fields .sim-output", { hasText: "Position -1" }).waitFor();
  const encoder = page.locator("#encoder-fields");
  const clickSwitch = encoder.getByRole("button", { name: "Click SW" });
  assert.ok(await clickSwitch.isDisabled());
  assert.deepEqual(
    (await encoder.locator(".terminal").allTextContents()).map((text) => text.trim()),
    ["GND", "+", "SW", "DT", "CLK"],
  );
  await encoder.locator('[data-signal="sw"]').click();
  assert.ok(await page.locator('[data-gpio="18"]').isDisabled());
  await page.locator('[data-gpio="26"]').click();
  await clickSwitch.click();
  await encoder.locator(".sim-output", { hasText: "Position -1 · SW 1 click" }).waitFor();
  await page.locator("#pin-value-26", { hasText: "Level 1" }).waitFor();
  await page.locator('path[data-wire="sw"] + .signal-flow[data-direction="in"]').waitFor({ state: "attached" });
  await page.locator("#add-strip").click();
  await page.locator('[data-signal="data"]').click();
  await page.locator('[data-gpio="20"]').click();
  await page.locator("#strip-pixels").fill("37");
  await page.locator("#strip-color").fill("#d72946");
  await page.locator("#strip-reading", { hasText: "Connect strip power and common ground" }).waitFor();
  await page.locator('[data-add="supply"]').click();
  const supply = page.locator('.extra[data-kind="supply"]');
  await supply.locator(".grip").click();
  await supply.locator('[data-setting="volts"]').fill("12");
  await supply.getByRole("button", { name: "Done" }).click();
  await supply.locator('[data-source][data-kind="external"]').click();
  await page.locator("#strip-power").click();
  await supply.locator('[data-source][data-kind="return"]').click();
  await page.locator('[data-port="strip-ground"]').click();
  await supply.locator('[data-port$="-common-ground"]').click();
  await page.locator('[data-source="28"]').click();
  await page.locator("#strip-reading", { hasText: "37 pixels · #d72946" }).waitFor();
  await encoder.locator(".grip").click();
  const action = encoder.getByRole("combobox", { name: "Encoder SW action" });
  assert.equal(await action.inputValue(), "");
  await action.selectOption({ label: "WS2815 RGB strip" });
  await encoder.getByRole("button", { name: "Done" }).click();
  await clickSwitch.click();
  await page.locator("#strip-reading", { hasText: "37 pixels · #000000" }).waitFor();
  await clickSwitch.click();
  await page.locator("#strip-reading", { hasText: "37 pixels · #d72946" }).waitFor();
  await encoder.locator(".sim-output", { hasText: "Position -1 · SW 2 clicks" }).waitFor();
  await page.locator("#add-button").click();
  await page.locator('[data-signal="gpio"]').click();
  await page.locator('[data-gpio="21"]').click();
  await page.locator('[data-port="button-ground"]').click();
  await page.locator('[data-source="23"]').click();
  const buttonPart = page.locator("#button-fields");
  const settings = buttonPart.locator(".part-settings");
  await buttonPart.locator(".grip").click();
  const target = settings.getByRole("combobox", { name: "Button target", exact: true });
  assert.equal(await target.inputValue(), "fan");
  await target.selectOption({ label: "WS2815 RGB strip" });
  const screenshotDirectory = process.env["PICO_SCREENSHOT_DIR"];
  if (screenshotDirectory) await settings.screenshot({ path: join(screenshotDirectory, "button-target.png") });
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Click button", exact: true }).click();
  await page.locator("#strip-reading", { hasText: "37 pixels · #000000" }).waitFor();
  await page.locator("#button-fields .sim-output", { hasText: "Strip off" }).waitFor();
  if (screenshotDirectory) await buttonPart.screenshot({ path: join(screenshotDirectory, "button-strip-off.png") });
  await page.getByRole("button", { name: "Click button", exact: true }).click();
  await page.locator("#strip-reading", { hasText: "37 pixels · #d72946" }).waitFor();
  await page.locator("#button-fields .sim-output", { hasText: "Strip enabled" }).waitFor();
  if (screenshotDirectory) {
    await page.locator("#encoder-fields").screenshot({ path: join(screenshotDirectory, "encoder.png") });
    await page.locator("#strip-fields").screenshot({ path: join(screenshotDirectory, "ws2815.png") });
  }
  assert.equal(fixture.store().configurations.get(wifiId)?.revision, 0);
  await page.locator("#open-simulator").click();
  const writing = page.waitForRequest(
    (request) => request.method() === "PUT" && request.url() === origin + `/api/devices/${wifiId}/configuration`,
  );
  await page.getByRole("button", { name: "Save connections", exact: true }).click();
  assert.equal(await (await writing).headerValue("if-match"), configurationTag(before));
  await page.locator("#apply-status", { hasText: "Saving to Pico" }).waitFor();
  const queued = fixture.store().configurations.get(wifiId);
  assert.ok(queued);
  assert.equal(queued.revision, 1);
  assert.equal(queued.appliedRevision, 0);
  assert.equal(queued.wiring.sensor.sda, 8);
  assert.equal(queued.reportedWiring.sensor.sda, 4);
  assert.equal(queued.wiring.fan.pwm, 22);
  assert.deepEqual(queued.wiring.encoder, { enabled: true, clk: 18, dt: 19, sw: 26, target: "strip" });
  assert.deepEqual(queued.wiring.strip, { enabled: true, data: 20, pixels: 37, color: "#d72946" });
  assert.deepEqual(queued.wiring.button, { gpio: 21, target: "strip" });
  assert.equal(queued.reportedWiring.fan.enabled, false);
  assert.equal(wifi.files.connections.wiring.sensor.sda, 4);
  const command = await wifi.report();
  assert.deepEqual(command, { revision: 1, wiring: queued.wiring });
  await wifi.report(command.revision);
  assert.equal(fixture.store().configurations.get(wifiId)?.appliedRevision, 0);
  assert.match((await page.locator("#apply-status").textContent()) ?? "", /Saving to Pico/);
  await page.evaluate("document.getElementById('apply-status').textContent = 'Waiting for confirmation'");
  wifi.apply(command);
  await wifi.report();
  await page.locator("#apply-status", { hasText: "Saved" }).waitFor();
  await page.locator('path[data-wire="data"] + .signal-flow[data-direction="out"]').waitFor({ state: "attached" });
  assert.equal(fixture.store().configurations.get(wifiId)?.appliedRevision, 1);
  assert.equal(await page.locator('[data-gpio="8"]').getAttribute("data-wire"), "sda");
  assert.equal(await page.locator('[data-gpio="22"]').getAttribute("data-wire"), "pwm");
  assert.equal(await page.locator('[data-gpio="18"]').getAttribute("data-wire"), "clk");
  assert.equal(await page.locator('[data-gpio="19"]').getAttribute("data-wire"), "dt");
  assert.equal(await page.locator('[data-gpio="26"]').getAttribute("data-wire"), "sw");
  assert.equal(await page.locator('[data-gpio="20"]').getAttribute("data-wire"), "data");
  await buttonPart.locator(".grip").click();
  assert.equal(await target.inputValue(), "strip");
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  assert.equal(wifi.restarts, 1);
  await page.goto("about:blank");
  fixture.restartBackend();
  const persisted = fixture.store().configurations.get(wifiId);
  assert.ok(persisted);
  assert.equal(persisted.revision, 1);
  assert.equal(persisted.appliedRevision, 1);
  assert.deepEqual(persisted.wiring, command.wiring);
  await page.goto(origin + "/debug");
  await page.locator(`[data-target="${wifiUniqueId}"][aria-pressed=true]`).waitFor();
  await page.locator("#sensor-fields").waitFor();
  assert.equal(await page.locator('[data-gpio="8"]').getAttribute("data-wire"), "sda");
  assert.equal(await page.locator('[data-gpio="22"]').getAttribute("data-wire"), "pwm");
  wifi.removeFanImage();
  await wifi.report();
  await page.locator("#fan-fields").waitFor({ state: "hidden" });
  assert.ok(await page.locator("#fan-fields").isHidden());
  const unsupported = await page.request.put(origin + `/api/devices/${wifiId}/configuration`, {
    data: { ...wifi.files.connections.wiring, fan: { ...wifi.files.connections.wiring.fan, enabled: true } },
  });
  assert.equal(unsupported.status(), 400);
  assert.match(await unsupported.text(), /not imaged/);
  assert.equal(fixture.store().configurations.get(wifiId)?.revision, 0);
  assert.ok(
    fixture.requests.some(
      (entry) =>
        entry.path === `/api/devices/${wifiId}/configuration/report` && entry.method === "POST" && entry.status === 200,
    ),
  );
  assert.ok(
    fixture.requests.some(
      (entry) =>
        entry.path === `/api/devices/${wifiId}/configuration` && entry.method === "PUT" && entry.status === 202,
    ),
  );
});

test("A replacement image cannot acknowledge a save for the previous installation", async (t) => {
  const fixture = await openFixture(t, { width: 1440, height: 1000 });
  const { page, wifi } = fixture;
  await page.locator(`[data-target="${wifiUniqueId}"]`).click();
  await page.locator("#sensor-fields").waitFor();
  await page.locator('[data-signal="sda"]').click();
  await page.locator('[data-signal="sda"]').click();
  await page.locator('[data-gpio="8"]').click();
  await page.locator("#save").click();
  await page.locator("#apply-status", { hasText: "Saving to Pico" }).waitFor();
  const queued = fixture.store().configurations.get(wifiId);
  assert.ok(queued);
  wifi.files.write("image.json", { ...wifi.files.image, installId: "f".repeat(32) });
  wifi.apply(queued);
  await wifi.report();
  await page.locator("#refresh").click();
  await page.locator("#apply-status", { hasText: "Saving to Pico" }).waitFor({ state: "hidden" });
  assert.equal(await page.locator("#apply-status").textContent(), "");
  assert.equal(await page.locator('[data-gpio="8"]').getAttribute("data-wire"), "sda");
});

test("Live debugging shows buffered MCP9808, PWM and rotary encoder samples without changing wiring", async (t) => {
  const fixture = await openFixture(t, { width: 390, height: 844 }, true);
  const { page, wifi, requests } = fixture;
  const wiring = wifi.files.connections.wiring;
  wiring.fan.enabled = true;
  wiring.encoder.enabled = true;
  wiring.encoder.sw = 26;
  const queued = fixture.store().configurations.write(wifiId, wiring);
  wifi.apply({ revision: queued.revision, wiring });
  await wifi.report();
  assert.equal(wifi.debugSession, null);
  await page.locator(`[data-target="${wifiUniqueId}"]`).click();
  await page.locator("#debug-toggle:enabled").waitFor();
  const first = page.waitForResponse((r) => r.url().endsWith("/debug"));
  await page.locator("#debug-toggle").click();
  assert.equal((await first).status(), 200);
  assert.equal(await page.locator(".signal-flow").count(), 0);
  await wifi.report();
  assert.ok(wifi.debugSession);
  await wifi.report(queued.revision, [
    [0, 50, 408, 25.5, null, 0, 25000, 0, 1, { position: -3, clk: 1, dt: 1, sw: 1, clicks: 0 }],
    [1, 100, 409, 25.5625, null, 0, 25000, 2, 0, { position: -2, clk: 0, dt: 1, sw: 0, clicks: 0 }],
  ]);
  await page.locator("#debug-temperature", { hasText: "25.56" }).waitFor();
  const tachPulse = page.locator('path[data-wire="tach"] + .signal-flow[data-direction="in"]');
  const clockPulse = page.locator('path[data-wire="scl"] + .signal-flow[data-direction="out"]');
  await tachPulse.waitFor({ state: "attached" });
  await clockPulse.waitFor({ state: "attached" });
  assert.equal(await page.locator('path[data-wire="sda"] + .signal-flow + .signal-flow').count(), 1);
  assert.equal(await page.locator('path[data-wire="dt"] + .signal-flow').count(), 0);
  assert.match(await page.locator("#debug-register").innerText(), /0x0199/);
  assert.match(await page.locator("#debug-rpm").innerText(), /1200 RPM/);
  assert.match(await page.locator("#debug-duty").innerText(), /100% duty/);
  assert.equal(await page.locator("#debug-encoder-position").innerText(), "Position -2");
  assert.equal(await page.locator("#debug-encoder-levels").innerText(), "CLK 0 / DT 1 / SW 0 · 0 clicks");
  assert.match(await page.locator("#debug-encoder-pins").innerText(), /SW GP26/);
  await page.locator('path[data-wire="sw"] + .signal-flow[data-direction="in"]').waitFor({ state: "attached" });
  await page.locator("#debug-details summary").click();
  await page.locator("#debug-rows tr").nth(1).waitFor();
  assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
  const directory = process.env["PICO_SCREENSHOT_DIR"];
  if (directory) await page.locator("#debug-panel").screenshot({ path: join(directory, "live-phone.png") });
  await wifi.report(queued.revision, [
    [2, 150, null, null, "No response", 0, 25000, 2, 0, { position: -2, clk: 0, dt: 1, sw: 1, clicks: 1 }],
  ]);
  await page.locator("#debug-temperature", { hasText: "No response" }).waitFor();
  await page.locator("#debug-encoder-levels", { hasText: "SW 1 · 1 click" }).waitFor();
  await page.locator('path[data-wire="sw"] + .signal-flow').waitFor({ state: "detached" });
  await clockPulse.waitFor({ state: "detached" });
  await tachPulse.waitFor({ state: "detached" });
  await wifi.report(queued.revision, [
    [3, 200, null, null, "No response", 0, 25000, 2, 0, { position: -2, clk: 0, dt: 1, sw: 1, clicks: 1 }],
  ]);
  await page.locator("#debug-stats", { hasText: "4 samples" }).waitFor();
  assert.equal(await page.locator(".signal-flow").count(), 0);
  await page.locator("#debug-toggle").click();
  assert.ok(await page.locator("#debug-view").isHidden());
  await page.locator("#debug-toggle").click();
  await page.locator(`[data-target="${usbTarget.uniqueId}"]`).click();
  await page.locator("#debug-panel").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#debug-toggle").getAttribute("aria-pressed"), "false");
  assert.equal(requests.filter((r) => r.method === "PUT").length, 0);
  assert.equal(wifi.restarts, 1);
});

test("Simulator runs the real Pico drivers on virtual signals without writing to USB or Wi-Fi", async (t) => {
  const { page, requests, wifi, usb } = await openFixture(t, { width: 1380, height: 1200 });
  const before = wifi.files.savedFiles();
  const simulation = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/picos/simulate"));
  await page.locator("#open-simulator").click();
  const reply = await simulation;
  assert.equal(reply.status(), 200, await reply.text());
  await page.locator("#sim-reading", { hasText: "40 °C" }).waitFor();
  assert.ok(await page.locator("#save").isHidden());
  assert.ok(await page.locator("#debug-panel").isHidden());
  await page.locator("#fan-fields .sim-output", { hasText: "1200 RPM" }).waitFor();
  assert.equal(await page.locator("#fan-fields .rotor.spinning").count(), 1);
  await page.locator('path[data-wire="pwm"] + .signal-flow[data-direction="out"]').waitFor({ state: "attached" });
  await page.locator('path[data-wire="tach"] + .signal-flow[data-direction="in"]').waitFor({ state: "attached" });
  const screenshotDirectory = process.env["PICO_SCREENSHOT_DIR"];
  if (screenshotDirectory) {
    await page.locator("#board-scroll").screenshot({ path: join(screenshotDirectory, "data-flow.png") });
  }
  await page.locator('.extra[data-kind="supply"] [data-port][data-kind="GND"]').click();
  await page.locator("#fan-fields .sim-output", { hasText: "Missing common ground" }).waitFor();
  assert.doesNotMatch(await page.locator("#sim-fans").innerText(), /RPM/);
  await page.locator('.extra[data-kind="supply"] [data-port][data-kind="GND"]').click();
  await page.locator('[data-source="8"]').click();
  await page.locator("#fan-fields .sim-output", { hasText: "1200 RPM" }).waitFor();
  assert.equal(await page.locator("#fan-fields .rotor.spinning").count(), 1);
  await page.locator('[data-splice="vdd"]').press("Enter");
  await page.locator('[data-mode="parallel"]').click();
  await page.locator('[data-source="36"]').click();
  await page.locator("#sim-reading", { hasText: "No response" }).waitFor();
  await page.locator('[data-source="36"]').click();
  await page.locator('.extra[data-rail="3V3"] [data-port]').click();
  await page.locator("#sim-reading", { hasText: "40 °C" }).waitFor();
  await page.locator('.extra[data-rail="3V3"] .erase').click();
  await page.locator("#sim-temp").fill("60");
  await page.locator("#fan-fields .sim-output", { hasText: "2400 RPM" }).waitFor();
  await page.locator("#sim-temp").fill("-10.5");
  await page.locator("#sim-reading", { hasText: "0x1F58" }).waitFor();
  assert.equal(await page.locator("#sim-command").innerText(), "0% PWM");
  assert.equal(await page.locator("#fan-fields .rotor.spinning").count(), 0);
  await page.locator('[data-port="vdd"]').click();
  await page.locator("#sim-reading", { hasText: "No response" }).waitFor();
  assert.equal(await page.locator("#sim-command").innerText(), "100% PWM");
  await page.locator("#sim-mode").selectOption("manual");
  await page.locator("#sim-duty").fill("100");
  await page.locator("#sim-polarity").selectOption("inverted");
  await page.locator("#fan-fields .sim-output", { hasText: /^0% at fan.*· 0 RPM/ }).waitFor();
  assert.equal(await page.locator("#fan-fields .rotor.spinning").count(), 0);
  assert.equal(await page.locator("#sim-command").innerText(), "100% PWM");
  await page.locator("#sim-polarity").selectOption("normal");
  await page.locator("#fan-fields .sim-output", { hasText: /^100% at fan.*· 2400 RPM/ }).waitFor();
  const supply = page.locator(".extra[data-kind=supply]");
  await supply.locator(".grip").click();
  await supply.locator("[data-setting=volts]").fill("6");
  await supply.getByRole("button", { name: "Done", exact: true }).click();
  await page.locator("#fan-fields .sim-output", { hasText: /^100% at fan.*· 1200 RPM · tach 1200/ }).waitFor();
  await page.locator("#sim-duty").fill("50");
  await page.locator("#fan-fields .sim-output", { hasText: /^50% at fan.*· 600 RPM · tach 600/ }).waitFor();
  await supply.locator(".grip").click();
  await supply.locator("[data-setting=volts]").fill("12");
  await supply.getByRole("button", { name: "Done", exact: true }).click();
  await page.locator("#sim-duty").fill("25");
  await page.locator("#fan-fields .sim-output", { hasText: "600 RPM" }).waitFor();
  assert.equal(await page.locator("#fan-fields .rotor.spinning").count(), 1);
  await page.locator("#add-button").click();
  await page.locator('[data-signal="gpio"]').click();
  await page.locator('[data-gpio="22"]').click();
  assert.ok(await page.locator("#press-button").isDisabled());
  await page.locator('[data-port="button-ground"]').click();
  await page.locator('[data-source="28"]').click();
  await page.locator("#press-button").click();
  await page.locator("#button-fields .sim-output", { hasText: "Fan paused" }).waitFor();
  await page.locator("#fan-fields .sim-output", { hasText: /^0% at fan.*· 0 RPM/ }).waitFor();
  assert.equal(await page.locator("#sim-command").innerText(), "25% PWM");
  assert.equal(await page.locator("#fan-fields .rotor.spinning").count(), 0);
  if (screenshotDirectory) {
    await page.locator("#board-scroll").screenshot({ path: join(screenshotDirectory, "button-paused.png") });
  }
  await page.locator("#press-button").click();
  await page.locator("#button-fields .sim-output", { hasText: "Fan PWM enabled" }).waitFor();
  await page.locator("#fan-fields .sim-output", { hasText: /^25% at fan.*· 600 RPM/ }).waitFor();
  await page.locator("#remove-button").click();
  await page.locator('[data-splice="fan-power"]').press("Enter");
  await page.locator('[data-mode="switch"]').click();
  await page.locator("#fan-fields .sim-output", { hasText: "Stopped" }).waitFor();
  assert.equal(await page.locator("#fan-fields .rotor.spinning").count(), 0);
  await page.locator(".toggle").click();
  await page.locator("#fan-fields .sim-output", { hasText: "600 RPM" }).waitFor();
  assert.equal(await page.locator("#fan-fields .rotor.spinning").count(), 1);
  await page.locator('[data-port="vdd"]').click();
  await page.locator('[data-source="36"]').click();
  await page.locator("#sim-temp").fill("45");
  await page.locator("#sim-mode").selectOption("auto");
  await page.locator("#sim-reading", { hasText: "45 °C" }).waitFor();
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await page.locator("#simulator").screenshot({ path: join(dir, "simulator.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate("document.documentElement.scrollWidth<=innerWidth"));
  if (dir) await page.screenshot({ path: join(dir, "sim-phone.png"), fullPage: true });
  await page.locator("#sim-mode").selectOption("manual");
  await page.locator("#sim-duty").fill("33");
  await page.reload();
  await page.locator("#simulator").waitFor();
  await page.locator("#fan-fields .sim-output", { hasText: "792 RPM" }).waitFor();
  assert.equal(await page.locator("#sim-temp").inputValue(), "45");
  assert.equal(await page.locator("#sim-mode").inputValue(), "manual");
  assert.equal(await page.locator("#sim-duty").inputValue(), "33");
  assert.doesNotMatch(await page.locator("#notice").innerText(), /Loading/);
  await page.locator("#remove-sensor").click();
  await page.locator("#add-sensor").click();
  await page.locator('[data-signal="sda"]').click();
  await page.locator('[data-gpio="8"]').click();
  await page.locator("#remove-sensor").click();
  await page.locator("#sim-reading", { hasText: "No sensor" }).waitFor();
  await page.locator("#fan-fields .sim-output", { hasText: "792 RPM" }).waitFor();
  await page.locator("#remove-fan").click();
  await page.locator("#add-fan").click();
  await page.locator('[data-signal="tach"]').click();
  await page.locator('[data-gpio="14"]').click();
  await page.locator('[data-add="boost"]').click();
  await page.locator('.extra[data-kind="boost"]').waitFor();
  await page.locator("#sim-state", { hasText: "Ran jomaa-pico-health" }).waitFor();
  await page.locator("#remove-fan").click();
  await page.locator("#sim-run").click();
  await page.locator("#sim-state", { hasText: "Ran jomaa-pico-health" }).waitFor();
  await page.locator(`[data-target="${wifiUniqueId}"]`).click();
  await page.locator("#sensor-fields").waitFor();
  assert.ok(await page.locator("#simulator").isHidden());
  assert.equal(await page.locator(".extra").count(), 0);
  assert.ok(await page.locator("#save").isDisabled());
  assert.deepEqual(wifi.files.savedFiles(), before);
  assert.equal(usb.configureCalls, 0);
  assert.equal(wifi.restarts, 0);
  assert.equal(requests.filter((r) => r.method === "PUT" || r.path.endsWith("/flash")).length, 0);
});

test("Virtual GPIOs report actual sensor registers, per-pin PWM and tach feedback and drive a wired OLED", async (t) => {
  const { page, requests, usb, wifi } = await openFixture(t, { width: 1480, height: 1200 });
  await page.locator("#open-simulator").click();
  await page.locator("#pin-value-14", { hasText: "1200 RPM" }).waitFor();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.locator("#sim-oled-example").click();
  const oled = page.locator(".screen-command");
  await oled.getByText("Live readings", { exact: true }).first().waitFor();
  assert.match(await oled.innerText(), /MN096-12864-4G.*0x3C/);
  const panel = page.locator("#pin-monitor");
  const sensor = page.locator("#pin-value-4");
  assert.match(await sensor.innerText(), /0x0280/);
  assert.match(await sensor.innerText(), /OLED/);
  assert.equal(await page.locator('[data-gpio="15"]').getAttribute("data-sample"), "50%");
  await panel.locator("summary").click();
  assert.match(await panel.innerText(), /0x18 · reg 0x05 → 0x02 0x80/);
  await panel.locator("summary").click();
  const pins = page.locator("#pin-outputs form");
  await pins.getByRole("spinbutton").fill("25");
  await pins.getByRole("button", { name: "Send", exact: true }).click();
  await page.locator("#pin-value-14", { hasText: "600 RPM" }).waitFor();
  assert.match(await page.locator("#pin-value-14").innerText(), /20 pulses/);
  assert.equal(await page.locator('[data-gpio="15"]').getAttribute("data-sample"), "25%");
  assert.match((await oled.locator("canvas").getAttribute("aria-label")) ?? "", /600 RPM/);
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await panel.screenshot({ path: join(dir, "monitor.png") });
  await oled.locator("textarea").fill("Fan test\nPico ready");
  await oled.getByText("Send text").click();
  await oled.getByText("Text sent").waitFor();
  const pixels = () =>
    page.evaluate(`(() => {
    const screen=document.querySelector(".oled-pixels");
    return screen.getContext("2d").getImageData(0,0,screen.width,screen.height).data.filter((v,i)=>i%4===2 && v===255).length;
  })()`);
  const written = await pixels();
  assert.ok(written);
  assert.ok(
    await page.evaluate(
      'document.querySelector(".screen-command canvas").toDataURL()===document.querySelector(".oled-pixels").toDataURL()',
    ),
  );
  if (dir) await page.locator("#canvas").screenshot({ path: join(dir, "oled.png") });
  await page.reload();
  await oled.getByText("Text sent").waitFor();
  assert.equal(await oled.locator("textarea").inputValue(), "Fan test\nPico ready");
  assert.equal(await oled.locator("canvas").getAttribute("aria-label"), "Fan test\nPico ready");
  assert.ok(await pixels());
  assert.match(await page.locator("#pin-value-14").innerText(), /600 RPM/);
  await oled.getByText("Clear").click();
  await oled.getByText("Screen cleared").waitFor();
  const blank = await pixels();
  assert.equal(blank, 0);
  await oled.getByRole("button", { name: "Live readings" }).click();
  await oled.locator("small", { hasText: "Live readings" }).waitFor();
  await pins.getByText("Follow default").click();
  await page.locator("#pin-value-14", { hasText: "1200 RPM" }).waitFor();
  const screen = page.locator(".extra[data-kind=oled]");
  await screen.locator(".grip").click();
  await screen.locator("select").selectOption("0x3D");
  await screen.getByText("Done").click();
  await oled.locator("strong", { hasText: "0x3D" }).waitFor();
  await screen.locator("[data-kind=scl]").click();
  await oled.getByText("Connect SDA and SCL").waitFor();
  assert.equal(await pixels(), blank);
  await screen.locator("[data-kind=scl]").click();
  await page.locator("[data-trunk=scl] [data-source]").click();
  await oled.locator("small", { hasText: "Live readings" }).waitFor();
  await screen.locator("[data-kind=GND]").click();
  await oled.getByText("Connect 3V3 and GND").waitFor();
  assert.equal(await pixels(), blank);
  assert.ok(await oled.getByText("Send text").isDisabled());
  await screen.locator('[data-kind="3V3"]').click();
  await page.locator("[data-add=pot]").click();
  const pot = page.locator(".extra[data-kind=pot]");
  await pot.locator('[data-kind="3V3"]').click();
  await page.locator('[data-rail="3V3"] [data-source$="-branch"]').click();
  await pot.locator('[data-kind="GND"]').click();
  await page.locator('[data-source="13"]').click();
  await pot.locator('[data-kind="analog"]').click();
  await page.locator('[data-gpio="26"]').click();
  await page.locator("#pin-value-26", { hasText: "1.65 V" }).waitFor();
  await pot.locator(".grip").click();
  await pot.locator("input[type=range]").fill("100");
  await pot.getByText("Done").click();
  await page.locator("#pin-value-26", { hasText: "3.30 V" }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate("document.documentElement.scrollWidth<=innerWidth"));
  await page.locator(`[data-target="${wifiUniqueId}"]`).click();
  await page.locator("#sensor-fields").waitFor();
  assert.ok(await panel.isHidden());
  assert.equal(await page.locator(".pin-bank [data-sample]").count(), 0);
  assert.equal(usb.configureCalls, 0);
  assert.equal(wifi.restarts, 0);
  assert.equal(requests.filter((r) => r.method === "PUT" || r.path.endsWith("/flash")).length, 0);
});

test("A Pico without wiring firmware remains simulatable after it is disconnected", async (t) => {
  const { page, usb, requests } = await openFixture(t, { width: 1440, height: 1000 });
  usb.legacy = true;
  const board = page.locator(`[data-target="${usbTarget.uniqueId}"]`);
  await board.click();
  await page.locator("#selection-status", { hasText: "Image this Pico with the current firmware" }).waitFor();
  assert.ok(await page.locator("#pico-board").isVisible());
  const start = page.getByRole("button", { name: "Simulate board", exact: true });
  const stop = page.getByRole("button", { name: "Stop simulation", exact: true });
  await start.click();
  await page.locator("#add-sensor").click();
  for (const [signal, pin] of [
    ["sda", 4],
    ["scl", 5],
  ]) {
    await page.locator(`[data-signal="${signal}"]`).click();
    await page.locator(`[data-gpio="${pin}"]`).click();
  }
  await page.locator('[data-port="vdd"]').click();
  await page.locator('[data-source="36"]').click();
  await page.locator('[data-port="sensor-ground"]').click();
  await page.locator('[data-source="3"]').click();
  await page.locator("#pin-value-4", { hasText: "40 °C" }).waitFor();
  usb.connected = false;
  await page.locator("#selection-status", { hasText: "Disconnected" }).waitFor();
  assert.equal(await board.getAttribute("aria-pressed"), "true");
  assert.match(await board.innerText(), /Disconnected/);
  await page.locator("#sim-temp").fill("52");
  await page.locator("#pin-value-4", { hasText: "52 °C" }).waitFor();
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await page.screenshot({ path: join(dir, "disconnected-pico.png"), fullPage: true });
  await stop.click();
  assert.ok(await page.locator("#sensor-fields").isHidden());
  await page.reload();
  await page.locator("#selection-status", { hasText: "Disconnected" }).waitFor();
  await start.click();
  await page.locator("#pin-value-4", { hasText: "52 °C" }).waitFor();
  assert.ok(await page.locator("#save").isHidden());
  assert.equal(usb.configureCalls, 0);
  assert.equal(usb.flashCalls, 0);
  assert.equal(requests.filter((request) => request.method === "PUT").length, 0);
});

test("Simulate board runs the selected Pico's unsaved wiring in place and never applies edits", async (t) => {
  const fixture = await openFixture(t, { width: 1480, height: 1150 });
  const { page, usb, wifi, requests } = fixture;
  const before = wifi.files.savedFiles();
  const target = page.locator(`[data-target="${wifiUniqueId}"]`);
  await target.click();
  await page.locator("#sensor-fields").waitFor();
  const pin = (gpio: number) => page.locator(`[data-gpio="${gpio}"]`);
  const signal = (key: string) => page.locator(`[data-signal="${key}"]`);
  const port = (key: string) => page.locator(`[data-port="${key}"]`);
  await signal("sda").click();
  await signal("sda").click();
  await pin(0).click();
  await port("vdd").click();
  await page.locator('[data-source="36"]').click();
  await port("sensor-ground").click();
  await page.locator('[data-source="3"]').click();
  await page.locator("#add-fan").click();
  await signal("pwm").click();
  await pin(22).click();
  await page.locator('[data-add="supply"]').click();
  const supply = page.locator(".extra[data-kind=supply]");
  const volts = String(wiringCatalog().simulation.exampleFanVolts);
  for (const part of [supply, page.locator("#fan-fields")]) {
    await part.locator(".grip").click();
    await part.locator("[data-setting=volts]").fill(volts);
    await part.getByRole("button", { name: "Done", exact: true }).click();
  }
  const lead = async (kind: string, terminal: string) => {
    await supply.locator(`[data-kind="${kind}"]`).click();
    await port(terminal).click();
  };
  await lead("external", "fan-power");
  await lead("return", "fan-ground");
  await supply.locator('[data-kind="GND"]').click();
  await page.locator('[data-source="8"]').click();
  await page.locator("#format-layout").click();
  await supply.locator(".grip").press("ArrowRight");
  const position = async () => {
    const board = await page.locator("#canvas").boundingBox();
    const part = await supply.boundingBox();
    assert.ok(board && part);
    return { x: part.x - board.x, y: part.y - board.y };
  };
  const beforePosition = await position();
  const originalId = await supply.getAttribute("id");
  const zoom = await page.locator("#zoom-reset").innerText();
  const start = page.getByRole("button", { name: "Simulate board", exact: true });
  const stop = page.getByRole("button", { name: "Stop simulation", exact: true });
  await start.click();
  await page.locator("#pin-value-0", { hasText: "40 °C" }).waitFor();
  await page.locator("#pin-value-22", { hasText: "50%" }).waitFor();
  assert.equal(await target.getAttribute("aria-pressed"), "true");
  assert.equal(await supply.getAttribute("id"), originalId);
  const during = await position();
  assert.ok(
    Math.abs(during.x - beforePosition.x) < 2 && Math.abs(during.y - beforePosition.y) < 2,
    JSON.stringify({ beforePosition, during }),
  );
  assert.equal(await page.locator("#zoom-reset").innerText(), zoom);
  assert.ok(await page.locator("#save").isHidden());
  assert.ok(await page.locator("#debug-toggle").isHidden());
  assert.ok(await page.locator("#sim-example").isHidden());
  assert.ok(await page.locator("#refresh").isEnabled());
  await page.locator("#sim-temp").fill("60");
  await page.locator("#pin-value-22", { hasText: /(?:^|\D)0%/ }).waitFor();
  await page.locator("#sim-polarity").selectOption("normal");
  await page.locator("#pin-value-22", { hasText: "100%" }).waitFor();
  await signal("tach").click();
  await pin(14).click();
  await page.locator("#pin-value-14", { hasText: "2400 RPM" }).waitFor();
  await page.locator('[data-add="pot"]').click();
  await stop.click();
  assert.ok(await page.locator("#simulator").isHidden());
  assert.ok(await page.locator("#save").isEnabled());
  assert.equal(await pin(0).getAttribute("data-wire"), "sda");
  assert.equal(await pin(14).getAttribute("data-wire"), "tach");
  assert.equal(await pin(22).getAttribute("data-wire"), "pwm");
  assert.equal(await page.locator(".extra[data-kind=pot]").count(), 1);
  await start.click();
  await page.locator("#sim-polarity").selectOption("normal");
  await page.locator("#pin-value-14", { hasText: "2400 RPM" }).waitFor();
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await page.screenshot({ path: join(dir, "inline.png"), fullPage: true });
  await stop.click();
  await page.locator("#discard").click();
  await page.locator(`[data-target="${usbTarget.uniqueId}"]`).click();
  await page.locator("#sensor-fields").waitFor();
  await start.click();
  await page.locator("#sim-reading", { hasText: "No response" }).waitFor();
  assert.equal(await page.locator(".extra").count(), 0);
  assert.ok(await page.locator("#add-fan").isHidden());
  await page.locator("#add-strip").click();
  await signal("data").click();
  await pin(20).click();
  await page.locator("#strip-pixels").fill("37");
  await page.locator("#strip-color").fill("#d72946");
  await page.locator('[data-add="supply"]').click();
  await supply.locator(".grip").click();
  await supply.locator('[data-setting="volts"]').fill("12");
  await supply.getByRole("button", { name: "Done" }).click();
  await lead("external", "strip-power");
  await lead("return", "strip-ground");
  await supply.locator('[data-kind="GND"]').click();
  await page.locator('[data-source="8"]').click();
  await page.locator("#strip-reading", { hasText: "37 pixels · #d72946" }).waitFor();
  if (dir) await page.locator("#strip-fields").screenshot({ path: join(dir, "ws2815-board-simulation.png") });
  await stop.click();
  assert.ok(await page.locator("#save").isHidden());
  assert.ok(await page.locator("#add-strip").isHidden());
  assert.equal(await pin(20).getAttribute("data-wire"), "");
  await start.click();
  await page.locator("#add-strip").click();
  await signal("data").click();
  await pin(20).click();
  await page.locator("#strip-reading", { hasText: "Connect strip power and common ground" }).waitFor();
  await stop.click();
  assert.equal(fixture.store().configurations.get(wifiId)?.revision, 0);
  assert.deepEqual(wifi.files.savedFiles(), before);
  assert.equal(usb.configureCalls, 0);
  assert.equal(wifi.restarts, 0);
  assert.equal(requests.filter((r) => r.method === "PUT" || r.path.endsWith("/flash")).length, 0);
});

test("Home opens Pico Debug and a shared board only allows switches and voltage changes for its recipient", async (t) => {
  const { page, origin, requests, usb, wifi } = await openFixture(t, { width: 1480, height: 1150 });
  await page.goto(origin + "/home");
  await page.locator(".home-links").getByRole("link", { name: "Pico Debug" }).click();
  await page.waitForURL(origin + "/debug");
  await page.locator("#open-simulator").click();
  await page.locator("#sim-fans", { hasText: "1200 RPM" }).waitFor();
  await page.locator('[data-splice="fan-power"]').press("Enter");
  await page.locator('[data-mode="switch"]').click();
  await page.locator(".extra[data-kind=supply] .grip").click();
  await page.locator(".extra[data-kind=supply] [data-setting=volts]").fill("12");
  await page.locator(".extra[data-kind=supply] [data-setting=amps]").fill("2");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.locator("#format-layout").click();
  await page.route(
    "**/api/accounts",
    (route) => route.fulfill({ status: 503, json: { error: "Directory unavailable" } }),
    { times: 1 },
  );
  await page.locator("#share-board").click();
  await page.locator("#share-status", { hasText: "Directory unavailable" }).waitFor();
  assert.ok(await page.locator("#create-board-link").isDisabled());
  await page.locator("#create-share").dispatchEvent("submit");
  await page.locator("#close-sharing").click();
  assert.equal(requests.filter((r) => r.method === "POST" && r.path === "/api/pico-boards").length, 0);
  await page.locator("#share-board").click();
  await page.locator("#create-board-link").click();
  await page.locator("#board-url").waitFor();
  const invite = await page.locator("#board-url").inputValue();
  assert.ok(invite.startsWith(origin + "/join#"));
  await page.locator("#close-sharing").click();
  const browser = page.context().browser();
  assert.ok(browser);
  const viewer = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1460, height: 1120 } });
  viewer.setDefaultTimeout(8000);
  const errors: string[] = [];
  viewer.on("pageerror", (error) => errors.push(error.message));
  const calls: string[] = [];
  viewer.on("request", (req) => calls.push(new URL(req.url()).pathname));
  await viewer.goto(invite);
  await viewer.locator("#username").fill("viewer");
  await viewer.locator("#password").fill("shared board guest password");
  await viewer.locator("#confirm").fill("shared board guest password");
  await viewer.locator("#join-form button").click();
  await viewer.getByRole("button", { name: /Sign in to Pico Debug/ }).click();
  await viewer.locator("#sim-state", { hasText: "Shared simulation" }).waitFor();
  assert.ok(await viewer.locator("#parts-drawer").isHidden());
  assert.ok(await viewer.locator("#share-board").isHidden());
  assert.ok(await viewer.locator("#save").isHidden());
  assert.ok(await viewer.locator(".erase").first().isHidden());
  assert.ok(await viewer.locator("[data-port=fan-power]").isDisabled());
  assert.equal(await viewer.locator("[data-splice],#pin-outputs form,.terminal:enabled").count(), 0);
  assert.equal(await viewer.locator(".extra").count(), 2);
  await viewer.locator(".toggle").click();
  await viewer.locator("#sim-fans", { hasText: "1200 RPM" }).waitFor();
  const supply = viewer.locator(".extra[data-kind=supply]");
  await supply.locator(".grip").click();
  assert.ok(await supply.locator("[data-setting=amps]").isDisabled());
  await supply.locator("[data-setting=volts]").fill("9");
  await supply.getByRole("button", { name: "Done" }).click();
  await supply.locator(".reading", { hasText: "9 V" }).waitFor();
  await viewer.locator("#sim-fans", { hasText: "900 RPM" }).waitFor();
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  await viewer.locator("#sim-state", { hasText: "Shared simulation" }).waitFor();
  if (dir) await viewer.screenshot({ path: join(dir, "shared-debug.png") });
  assert.equal(await page.locator(".toggle").getAttribute("aria-pressed"), "false");
  assert.match(await page.locator(".extra[data-kind=supply]").innerText(), /12 V/);
  await viewer.reload();
  await viewer.locator("#sim-state", { hasText: "Shared simulation" }).waitFor();
  assert.equal(await viewer.locator(".toggle").getAttribute("aria-pressed"), "false");
  assert.match(await supply.innerText(), /12 V/);
  assert.equal(calls.filter((path) => path.startsWith("/api/devices") || path.startsWith("/api/picos")).length, 0);
  const auth = viewer.request;
  assert.equal((await auth.get(origin + "/api/devices/picos")).status(), 403);
  assert.equal((await auth.post(origin + "/api/pico-boards", { data: {} })).status(), 403);
  const collection = origin + "/api/pico-boards";
  const copies = (await (await auth.get(collection)).json()) as { boards: { id: string }[] };
  assert.ok(copies.boards[0]);
  const copy = collection + "/" + copies.boards[0].id;
  assert.equal((await auth.put(copy, { data: { wiring: {} } })).status(), 405);
  assert.equal((await auth.delete(copy)).status(), 403);
  await page.locator("#share-board").click();
  await page.locator("#board-recipient").selectOption("viewer");
  await page.locator("#create-board-link").click();
  await page.locator("#board-url").waitFor();
  const link = await page.locator("#board-url").inputValue();
  assert.ok(link.startsWith(origin + "/debug?board="));
  await viewer.goto(link);
  await viewer.locator("#sim-state", { hasText: "Shared simulation" }).waitFor();
  const id = new URL(link).searchParams.get("board");
  assert.ok(id);
  const direct = collection + "/" + id;
  const other = await browser.newPage({ ignoreHTTPSErrors: true });
  assert.equal((await other.request.get(direct)).status(), 401);
  const created = await page.request.post(origin + "/api/invites", {
    data: { grants: [{ node: catalog.defaultNode, scopes: ["pico"] }] },
  });
  const { token } = (await created.json()) as { token: string };
  const credentials = { username: "another", password: "different account password" };
  assert.equal((await other.request.post(origin + "/api/join", { data: { token, ...credentials } })).status(), 201);
  assert.equal((await other.request.post(origin + "/api/login", { data: credentials })).status(), 200);
  assert.equal((await other.request.get(direct)).status(), 404);
  await other.close();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.locator("#board-access button").first().click();
  await page.locator("#share-status", { hasText: "Sharing revoked" }).waitFor();
  assert.equal((await auth.get(direct)).status(), 404);
  assert.equal((await auth.get(copy)).status(), 200);
  await page.request.put(origin + "/api/accounts/viewer/grants", { data: { grants: [] } });
  assert.equal((await auth.get(copy)).status(), 403);
  assert.deepEqual(errors, []);
  assert.equal(usb.configureCalls, 0);
  assert.equal(wifi.restarts, 0);
  assert.equal(requests.filter((r) => r.path.endsWith("/configuration") && r.method === "PUT").length, 0);
  await viewer.close();
});
