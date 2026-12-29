import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type Locator } from "playwright-core";
import { simulate } from "../health/pico-simulator.js";
import { wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import { configurationMock } from "./pico-configuration-mock.js";
import { MockBrowser } from "./mock-browser.js";

async function editPart(part: Locator, values: Record<string, string>) {
  await part.locator(".grip").click();
  for (const [key, value] of Object.entries(values)) await part.locator(`[data-setting="${key}"]`).fill(value);
  await part.getByRole("button", { name: "Done" }).click();
}

test("Pico wiring board shows imaged features, saved connections and applies only supported wiring", async () => {
  const browser = await chromium.launch({
    channel: process.env["PICO_TEST_BROWSER_CHANNEL"] ?? "chrome",
    headless: true,
  });
  let officeOnline = true;
  const site = await MockBrowser.open({
    browser,
    modules: [configurationMock({ pollMilliseconds: 500, officeOnline: () => officeOnline })],
    path: "/debug",
    viewport: { width: 1440, height: 1000 },
  });
  const { page } = site;
  page.setDefaultTimeout(8000);
  const screenshotDirectory = process.env["PICO_SCREENSHOT_DIR"];
  const capture = async (name: string) => {
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/${name}.png`, fullPage: true });
  };
  try {
    await page.locator(`[data-target="0123456789abcdef"]`).click();
    await page.locator("#temperature-reading", { hasText: "23.25" }).waitFor();
    assert.equal(await page.locator(".pin-bank button").count(), 40);
    assert.ok(await page.getByRole("button", { name: "Pin 1, GP0, RADIO", exact: true }).isDisabled());
    await page.locator('#left-pins button[data-gpio="4"]:enabled').focus();
    await page.waitForResponse((response) => new URL(response.url()).pathname === "/api/devices/picos");
    await page.waitForRequest((request) => new URL(request.url()).pathname === "/api/devices/picos");
    assert.equal(await page.locator("#left-pins button:focus").getAttribute("data-gpio"), "4");
    await capture("desktop-unconfigured");
    assert.equal(await page.getByRole("list", { name: "Picos", exact: true }).getByRole("listitem").count(), 4);
    const office = page.getByRole("button", { name: "Office Pico USB · Wi-Fi", exact: true });
    assert.equal(await office.count(), 1);
    assert.equal(await office.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#pico-list button").count(), 4);
    await page.getByRole("button", { name: "Start debug", exact: true }).waitFor();
    assert.equal(site.network.requests.filter((r) => r.url.pathname === "/api/picos/runtime-usb/state").length, 0);
    assert.equal(await page.locator("#pico-list [aria-pressed=true]").count(), 1);
    assert.equal(await page.locator(".feature-summary").count(), 0);
    await page.locator("#remove-sensor").click();
    await page.locator('[data-gpio="10"]').click();
    assert.match(await page.locator("#diagram-hint").innerText(), /I²C1 SDA/);
    await page.locator("#add-sensor").click();
    await page.locator('[data-signal="sda"]').click();
    assert.equal(await page.locator('[data-gpio="10"]').getAttribute("data-wire"), "sda");
    await page.keyboard.press("Escape");
    await page.locator('[data-signal="sda"]').click();
    assert.equal(await page.locator("#wire-traces path[data-wire]").count(), 0);
    assert.ok(await page.locator("#sensor-settings").isHidden());
    const sda = page.locator('[data-signal="sda"]');
    await sda.click();
    assert.ok(await page.locator('[data-gpio="11"]').isDisabled());
    await page.locator('[data-gpio="10"]').click();
    await page.locator('[data-signal="scl"]').click();
    assert.ok(await page.locator('[data-gpio="5"]').isDisabled());
    assert.ok(await page.locator("#save").isDisabled());
    await page.locator('[data-gpio="11"]').click();
    assert.equal(await page.locator("#bus").innerText(), "I²C1");
    assert.equal(await page.locator("#wire-traces .sensor-wire").count(), 2);
    assert.ok(await page.locator("#add-fan").isVisible());
    await page.locator("#add-fan").click();
    await page.locator('[data-signal="pwm"]').click();
    assert.ok(await page.locator('[data-gpio="10"]').isDisabled());
    assert.ok(await page.locator("#save").isDisabled());
    await capture("choose-output");
    await page.locator("#cancel-wire").click();
    await page.locator('[data-signal="pwm"]').dragTo(page.locator('[data-gpio="22"]'));
    await page.locator('[data-gpio="14"]').click();
    await page.locator('[data-signal="tach"]').click();
    assert.equal(await page.locator("#wire-traces .fan-wire").count(), 2);

    await page.getByRole("button", { name: "Save connections", exact: true }).click();
    await page.locator("#apply-status", { hasText: "Saving to Pico" }).waitFor();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-gpio="18"]').click();
    assert.equal(await page.locator('[data-gpio="18"]').getAttribute("data-wire"), "sda");
    assert.ok(await page.locator("#discard").isVisible());
    await capture("pending-and-draft");
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-gpio="10"]').click();
    await page.locator("#apply-status", { hasText: "Saved" }).waitFor();
    assert.equal(await page.locator('[data-gpio="10"]').getAttribute("data-wire"), "sda");
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/desktop.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/mobile.png`, fullPage: true });
    for (const zoom of [1.2, 1]) {
      await page.evaluate(`document.documentElement.style.zoom = ${zoom}`);
      await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      assert.ok(
        await page.evaluate(`[...document.querySelectorAll('#wire-traces path[data-wire]')].every(path=>{
        const point=path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
        const pin=document.querySelector('.pin-bank [data-wire="'+path.dataset.wire+'"]').getBoundingClientRect();
        return Math.abs(point.y-pin.top-pin.height/2)<2 && Math.min(Math.abs(point.x-pin.left),Math.abs(point.x-pin.right))<2;
      })`),
      );
    }
    await page.locator('[data-signal="tach"]').click();
    assert.equal(await page.locator("#wire-traces .fan-wire").count(), 1);
    page.once("dialog", (dialog) => void dialog.dismiss());
    await page.locator('[data-target="1111111111111111"]').click();
    assert.equal(await page.locator("#pico-list [aria-pressed=true]").getAttribute("data-target"), "0123456789abcdef");
    await page.locator("#discard").click();
    await page.reload();
    await page.locator('[data-target="0123456789abcdef"][aria-pressed=true]').waitFor();
    await page.locator('[data-gpio="14"][data-wire="tach"]').waitFor();
    await page.locator(`[data-target="1111111111111111"]`).click();
    await page.locator("#sensor-fields").waitFor();
    assert.ok(await page.locator("#fan-fields").isHidden());
    assert.equal(await page.locator("[data-signal]:visible").count(), 2);
    assert.ok(await page.locator("#add-fan").isHidden());
    await capture("mobile-sensor-only");
    await page.locator(`[data-target="2222222222222222"]`).click();
    await page.locator("#features-empty").waitFor();
    assert.ok(await page.locator("#pico-board").isVisible());
    assert.ok(await page.locator("#parts-drawer").isHidden());
    await capture("mobile-health-only");
    assert.ok(await page.locator("#save").isDisabled());
    await page.getByRole("button", { name: "Pico awaiting firmware USB · Wi-Fi", exact: true }).click();
    await page.locator("#selection-status", { hasText: "Image this Pico with the current firmware" }).waitFor();
    assert.ok(await page.locator("#save").isDisabled());
    assert.ok(await page.getByRole("group", { name: "Canvas zoom" }).isVisible());
    assert.equal(await page.locator(".feature-summary").count(), 0);
    const imaging = page.getByRole("link", { name: "Open Pico Imaging" });
    await imaging.waitFor();
    assert.equal(await imaging.getAttribute("href"), "/manage#imaging");
    await capture("mobile-unknown");
    await page.getByRole("button", { name: "Simulate board" }).waitFor();
    officeOnline = false;
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await page.getByRole("button", { name: "Office Pico USB", exact: true }).click();
    await page.locator("#sensor-fields").waitFor();
    await page.locator("#add-fan").click();
    await page.locator('[data-signal="pwm"]').click();
    await page.locator('[data-gpio="22"]').click();
    await page.getByRole("button", { name: "Save connections", exact: true }).click();
    await page.locator("#apply-status", { hasText: "Saved" }).waitFor();
    assert.ok(await page.locator("#add-fan").isHidden());
    assert.equal(site.network.requests.filter((request) => request.url.pathname.endsWith("/flash")).length, 0);
    assert.equal(
      site.network.requests.filter(
        (r) => r.method === "PUT" && r.url.pathname === "/api/picos/runtime-usb/configuration",
      ).length,
      1,
    );
    await page.locator('[data-signal="pwm"]').click();
    await page.locator('[data-signal="pwm"]').click();
    await page.locator('[data-gpio="20"]').click();
    page.once("dialog", (dialog) => {
      void dialog.dismiss();
    });
    await page.locator("header > a[href='/home']").click();
    assert.equal(new URL(page.url()).pathname, "/debug");
    page.once("dialog", (dialog) => {
      void dialog.dismiss();
    });
    await page.getByRole("button", { name: "Sign out" }).click();
    assert.ok(await page.locator("#workspace").isVisible());
    await page.getByRole("button", { name: "Discard draft" }).click();
    assert.equal(await page.locator('[data-gpio="22"]').getAttribute("data-wire"), "pwm");
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.locator("#login-section").waitFor();
    assert.ok(await page.locator("#workspace").isHidden());
    await page.locator("#password").fill("password");
    await page.locator("#login-form button").click();
    await page.locator("#pico-list button").first().waitFor();
    assert.equal(await page.locator("#pico-list [aria-pressed=true]").count(), 0);
  } finally {
    await site.close();
    await browser.close();
  }
});

test("Disconnected Pico edits survive reload and wait for an explicit save on reconnect", async (t) => {
  let online = false;
  const site = await MockBrowser.open({
    path: "/debug",
    viewport: { width: 1440, height: 1000 },
    modules: [configurationMock({ officeOnline: () => online, officeUsb: () => false })],
  });
  t.after(() => site.close());
  site.network.use({
    name: "Pico simulator",
    routes: [
      {
        method: "POST",
        path: "/api/devices/picos/simulate",
        respond: async ({ body }) => ({ json: await simulate(body) }),
      },
    ],
  });
  const { page } = site;
  const office = page.locator('[data-target="0123456789abcdef"]');
  const writes = () => site.network.requests.filter((request) => request.method === "PUT");
  const pin = page.locator('[data-gpio="22"]');
  const save = page.getByRole("button", { name: "Save connections", exact: true });
  await office.click();
  await page.locator("#selection-status", { hasText: "Disconnected" }).waitFor();
  assert.ok(await page.locator("#debug-toggle").isHidden());
  await page.locator("#add-fan").click();
  await page.locator('[data-signal="pwm"]').dragTo(pin);
  await page.locator('[data-add="supply"]').click();
  await page.locator('[data-port="fan-power"]').click();
  await page.locator('.extra[data-kind="supply"] [data-source][data-kind="external"]').click();
  await page.locator("#selection-status", { hasText: "Draft saved in this browser" }).waitFor();
  assert.equal(await pin.getAttribute("data-wire"), "pwm");
  assert.ok(await save.isDisabled());
  await page.evaluate('document.getElementById("wiring-form").requestSubmit()');
  await page.getByRole("button", { name: "Refresh devices" }).click();
  await page.locator('[data-target="1111111111111111"]').click();
  assert.ok(await page.locator("#fan-fields").isHidden());
  await office.click();
  await page.reload();
  await page.locator('[data-gpio="22"][data-wire="pwm"]').waitFor();
  assert.equal(await page.locator("#wire-traces .power-wire").count(), 1);
  assert.ok(await save.isDisabled());
  await page.getByRole("button", { name: "Simulate board", exact: true }).click();
  await page.locator("#sim-reading", { hasText: "No response" }).waitFor();
  const sensorPins = await page.locator("#sensor-fields .terminal").allTextContents();
  assert.deepEqual(
    sensorPins.map((label) => label.trim()),
    ["VDD", "GND", "SCL", "SDA"],
  );
  assert.equal(await pin.getAttribute("data-wire"), "pwm");
  await page.getByRole("button", { name: "Stop simulation", exact: true }).click();
  await page.locator("#selection-status", { hasText: "Draft saved in this browser" }).waitFor();
  assert.equal(await pin.getAttribute("data-wire"), "pwm");
  const directory = process.env["PICO_SCREENSHOT_DIR"];
  if (directory) await page.screenshot({ path: directory + "/offline-wiring-draft.png", fullPage: true });
  online = true;
  await page.locator("#save:enabled").waitFor();
  assert.equal(await pin.getAttribute("data-wire"), "pwm");
  assert.equal(writes().length, 0);
  await save.click();
  await page.locator("#apply-status", { hasText: "Saved" }).waitFor();
  assert.deepEqual(
    writes().map((request) => request.url.pathname),
    ["/api/devices/office-pico/configuration"],
  );
  online = false;
  await page.locator("#selection-status", { hasText: "Disconnected" }).waitFor();
  await pin.click();
  await page.locator("#discard").click();
  await page.reload();
  await page.locator('[data-gpio="22"][data-wire="pwm"]').waitFor();
  assert.ok(await page.locator("#discard").isHidden());
  assert.equal(writes().length, 1);
});

test("A USB swap updates both boards without refreshing or discarding the selected board's draft", async (t) => {
  let swapped = false;
  const site = await MockBrowser.open({
    path: "/debug",
    viewport: { width: 1440, height: 1000 },
    modules: [configurationMock({ officeOnline: () => false, officeUsb: () => !swapped, oldUsb: () => swapped })],
  });
  t.after(() => site.close());
  const { page } = site;
  const office = page.locator('[data-target="0123456789abcdef"]');
  const replacement = page.locator('[data-target="fedcba9876543210"]');
  await office.click();
  const sda = page.locator('[data-signal="sda"]');
  await sda.click();
  await sda.click();
  const pin = page.locator('[data-gpio="8"]');
  await pin.click();
  swapped = true;
  await page.getByRole("button", { name: "Pico awaiting firmware USB · Wi-Fi", exact: true }).waitFor();
  await page.getByRole("button", { name: "Office Pico Disconnected", exact: true }).waitFor();
  assert.equal(await office.getAttribute("aria-pressed"), "true");
  assert.equal(await replacement.getAttribute("aria-pressed"), "false");
  assert.equal(await pin.getAttribute("data-wire"), "sda");
  assert.ok(await page.locator("#save").isDisabled());
  await page.locator("#add-fan").click();
  await page.locator('[data-signal="pwm"]').click();
  await page.locator('[data-gpio="22"]').click();
  assert.equal(await page.locator('[data-gpio="22"]').getAttribute("data-wire"), "pwm");
  assert.ok(await page.locator("#save").isDisabled());
  await page.getByRole("button", { name: "Discard draft" }).click();
  await replacement.click();
  await page.locator('[data-target="fedcba9876543210"][aria-pressed="true"]').waitFor();
  await page.locator("#selection-status", { hasText: "Image this Pico with the current firmware" }).waitFor();
  for (let poll = 0; poll < 2; poll++)
    await page.waitForResponse((response) => new URL(response.url()).pathname === "/api/picos");
  assert.equal(site.network.requests.filter((request) => request.url.pathname.endsWith("/state")).length, 2);
  assert.equal(site.network.requests.filter((request) => request.method === "PUT").length, 0);
});

test("USB imaging and failed inspection show the correct status and can be refreshed", async () => {
  const browser = await chromium.launch({
    channel: process.env["PICO_TEST_BROWSER_CHANNEL"] ?? "chrome",
    headless: true,
  });
  const site = await MockBrowser.open({
    browser,
    modules: [configurationMock({ activeRunId: "active-run", officeOnline: () => false })],
    path: "/debug",
    viewport: { width: 390, height: 844 },
  });
  const { page } = site;
  page.setDefaultTimeout(8000);
  try {
    await page.locator(`[data-target="0123456789abcdef"]`).click();
    await page.locator("#selection-status", { hasText: "A USB imaging operation is active" }).waitFor();
    assert.ok(await page.locator("#save").isDisabled());
    const directory = process.env["PICO_SCREENSHOT_DIR"];
    if (directory) await page.screenshot({ path: `${directory}/mobile-usb-imaging.png`, fullPage: true });
    site.network.use(configurationMock({ inspectionFailures: 1, officeOnline: () => false }));
    await page.locator("#selection-status", { hasText: "USB inspection timed out" }).waitFor();
    assert.ok(await page.getByRole("button", { name: "Retry reading" }).isVisible());
    assert.ok(await page.locator("#save").isDisabled());
    await page.getByRole("button", { name: "Retry reading" }).click();
    await page.locator("#sensor-fields").waitFor();
    assert.equal(await page.locator(".feature-summary").count(), 0);
    site.network.use({
      name: "USB disconnected",
      routes: [{ method: "GET", path: "/api/picos", respond: () => ({ json: { targets: [], activeRunId: null } }) }],
    });
    await page.reload();
    await page.locator("#pico-list button").first().waitFor();
    const unavailable = page.getByRole("button", { name: "Office Pico Disconnected", exact: true });
    await unavailable.waitFor();
    assert.equal(await unavailable.getAttribute("aria-pressed"), "true");
    await page.locator("#selection-status", { hasText: "Disconnected" }).waitFor();
  } finally {
    await site.close();
    await browser.close();
  }
});

test("An image change keeps a draft visible and clears the warning on save or discard", async () => {
  const browser = await chromium.launch({
    channel: process.env["PICO_TEST_BROWSER_CHANNEL"] ?? "chrome",
    headless: true,
  });
  const site = await MockBrowser.open({
    browser,
    modules: [configurationMock({ pollMilliseconds: 300 })],
    path: "/debug",
    viewport: { width: 390, height: 844 },
  });
  const { page } = site;
  page.setDefaultTimeout(8000);
  const defaults = wiringCatalog().defaults;
  const pins: PicoWiring = { ...defaults, sensor: { ...defaults.sensor, enabled: true } };
  let current = {
    installId: "b".repeat(32),
    features: ["wifi", "health", "mcp9808"],
    uniqueId: "0123456789abcdef",
    transport: "esp8285",
    revision: 0,
    appliedRevision: 0,
    wiring: pins,
    reportedWiring: pins,
    celsius: 24,
    sensorError: null,
  };
  let reports = 0;
  try {
    await page.locator(`[data-target="0123456789abcdef"]`).click();
    await page.locator("#sensor-fields").waitFor();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-gpio="8"]').click();
    site.network.use({
      name: "changed Pico image",
      routes: [
        {
          path: "/api/devices/picos",
          method: "GET",
          respond: () => {
            if (current.revision && reports++ > 0)
              current = { ...current, appliedRevision: current.revision, reportedWiring: current.wiring };
            return {
              json: {
                ...wiringCatalog(),
                pollMilliseconds: 300,
                devices: [
                  {
                    id: "office-pico",
                    name: "Office Pico",
                    uniqueId: current.uniqueId,
                    status: "online",
                    configuration: current,
                  },
                ],
              },
            };
          },
        },
        {
          path: "/api/devices/office-pico/configuration",
          method: "PUT",
          respond: ({ body }) => {
            reports = 0;
            current = { ...current, revision: current.revision + 1, wiring: body as PicoWiring };
            return { status: 202, json: { configuration: current } };
          },
        },
      ],
    });
    await page.locator("#selection-status", { hasText: "The Pico image changed" }).waitFor();
    assert.equal(await page.locator('[data-gpio="8"]').getAttribute("data-wire"), "sda");
    assert.ok(await page.locator("#fan-fields").isHidden());
    await page.getByRole("button", { name: "Save connections", exact: true }).click();
    await page.locator("#apply-status", { hasText: "Saving to Pico" }).waitFor();
    assert.doesNotMatch((await page.locator("#selection-status").textContent()) ?? "", /image changed/);
    await page.locator("#apply-status", { hasText: "Saved" }).waitFor();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-gpio="12"]').click();
    current = {
      ...current,
      installId: "c".repeat(32),
      features: ["wifi", "health"],
      revision: 0,
      appliedRevision: 0,
      wiring: defaults,
      reportedWiring: defaults,
    };
    await page.locator("#selection-status", { hasText: "The Pico image changed" }).waitFor();
    assert.ok(await page.locator("#save").isDisabled());
    assert.ok(await page.getByRole("button", { name: "Discard draft" }).isEnabled());
    assert.ok(await page.locator("#discard").isVisible());
    const directory = process.env["PICO_SCREENSHOT_DIR"];
    if (directory) await page.screenshot({ path: `${directory}/image-changed-draft.png`, fullPage: true });
    await page.getByRole("button", { name: "Discard draft" }).click();
    assert.doesNotMatch((await page.locator("#selection-status").textContent()) ?? "", /image changed/);
    assert.ok(await page.locator("#pico-board").isVisible());
    assert.ok(await page.locator("#parts-drawer").isHidden());
    current = {
      ...current,
      installId: "d".repeat(32),
      features: ["wifi", "health", "mcp9808"],
      wiring: pins,
      reportedWiring: pins,
    };
    site.network.use({
      name: "fresh Pico inventory",
      routes: [
        {
          path: "/api/devices/picos",
          method: "GET",
          respond: () => ({
            json: {
              ...wiringCatalog(),
              pollMilliseconds: 300,
              devices: [
                {
                  id: "office-pico",
                  name: "Office Pico",
                  uniqueId: current.uniqueId,
                  status: "online",
                  ip: "192.0.2.10",
                  configuration: current,
                },
              ],
            },
          }),
        },
      ],
    });
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await page.locator("#sensor-fields").waitFor();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-gpio="8"]').click();
    current = { ...current, installId: "e".repeat(32) };
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await page.locator("#selection-status", { hasText: "The Pico image changed" }).waitFor();
    assert.equal(await page.locator('[data-gpio="8"]').getAttribute("data-wire"), "sda");
    await page.getByRole("button", { name: "Discard draft" }).click();
  } finally {
    await site.close();
    await browser.close();
  }
});

test("Power wires and movable parts stay on the drawing for one Pico", async (t) => {
  let officeOnline = true;
  const site = await MockBrowser.open({
    modules: [configurationMock({ officeOnline: () => officeOnline })],
    path: "/debug",
    viewport: { width: 1380, height: 1160 },
  });
  t.after(() => site.close());
  const { page } = site;
  page.setDefaultTimeout(6000);
  const source = (pin: number | string) => page.locator(`[data-source="${pin}"]`);
  const port = (id: string) => page.locator(`[data-port="${id}"]`);
  const gpio = (pin: number) => page.locator(`[data-gpio="${pin}"]`);
  const signal = (name: string) => page.locator(`[data-signal="${name}"]`);
  const drawn = page.locator("#wire-traces .power-wire");
  const sensor = page.locator("#sensor-fields");
  const office = page.locator('[data-target="0123456789abcdef"]');
  await office.click();
  await sensor.waitFor();
  await gpio(4).click();
  assert.equal(await gpio(4).getAttribute("data-wire"), "");
  assert.equal(await page.locator("#canvas [aria-pressed=true]").count(), 0);
  await gpio(4).click();
  assert.equal(await gpio(4).getAttribute("aria-pressed"), "true");
  await signal("sda").click();
  assert.equal(await gpio(4).getAttribute("data-wire"), "sda");
  await port("vdd").click();
  assert.equal(await page.locator(".pin-bank button.eligible").count(), 1);
  assert.ok(await gpio(8).isDisabled());
  assert.ok(await source(3).isDisabled());
  await source(36).click();
  await source(3).click();
  await port("sensor-ground").click();
  assert.equal(await drawn.count(), 2);
  await source(36).click();
  assert.equal(await drawn.count(), 1);
  await source(36).dragTo(port("vdd"));
  assert.equal(await drawn.count(), 2);
  await port("sensor-ground").click();
  assert.equal(await drawn.count(), 1);
  await port("sensor-ground").click();
  await source(8).click();
  assert.ok(await page.locator("#save").isDisabled());
  const wire = page.locator('#wire-traces [data-wire="sda"]');
  const initialPath = await wire.getAttribute("d");
  const handle = sensor.locator(".grip");
  await handle.scrollIntoViewIfNeeded();
  const before = await handle.boundingBox();
  assert.ok(before);
  const x = before.x + before.width / 2,
    y = before.y + before.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 100, { steps: 8 });
  assert.notEqual(await wire.getAttribute("d"), initialPath);
  await page.mouse.up();
  const after = await handle.boundingBox();
  assert.ok(after && Math.abs(after.x - before.x - 40) < 2 && Math.abs(after.y - before.y - 100) < 2);
  assert.ok(await page.locator("#save").isDisabled());
  const position = await sensor.getAttribute("style");
  officeOnline = false;
  await page.getByRole("button", { name: "Refresh devices" }).click();
  const usbOnly = page.getByRole("button", { name: "Office Pico USB", exact: true });
  await usbOnly.waitFor();
  assert.equal(await usbOnly.getAttribute("aria-pressed"), "true");
  await sensor.waitFor();
  assert.ok(await sensor.getAttribute("style"));
  assert.equal(await drawn.count(), 2);
  await page.locator('[data-target="1111111111111111"]').click();
  await sensor.waitFor();
  assert.equal(await drawn.count(), 0);
  officeOnline = true;
  await page.getByRole("button", { name: "Refresh devices" }).click();
  await page.getByRole("button", { name: "Office Pico USB · Wi-Fi", exact: true }).click();
  await sensor.waitFor();
  assert.equal(await drawn.count(), 2);
  await page.reload();
  await sensor.waitFor();
  assert.equal(await sensor.getAttribute("style"), position);
  assert.equal(await drawn.count(), 2);
  await page.locator("#add-fan").click();
  await page.locator('[data-add="supply"]').click();
  await port("fan-power").click();
  assert.equal(await page.locator(".pin-bank button:enabled").count(), 0);
  assert.equal(await page.locator("#canvas .eligible").count(), 1);
  assert.equal(await page.locator("#supply").count(), 0);
  const supply = page.locator('.extra[data-kind="supply"]');
  await supply.locator('[data-source][data-kind="external"]').click();
  await port("fan-ground").click();
  assert.ok(await source(8).isDisabled());
  assert.ok(await source(18).isDisabled());
  await supply.locator('[data-source][data-kind="return"]').click();
  await source(38).click();
  await supply.locator('[data-port][data-kind="GND"]').click();
  assert.equal(await page.locator("#power-guide").count(), 0);
  assert.equal(await drawn.count(), 5);
  await signal("pwm").click();
  await gpio(15).click();
  await gpio(14).click();
  await signal("tach").click();
  for (const part of [page.locator("#pico-board"), page.locator("#fan-fields"), supply]) {
    const grip = part.locator(".grip");
    const prior = await part.getAttribute("style");
    await grip.press("ArrowDown");
    assert.notEqual(await part.getAttribute("style"), prior);
  }
  await page.locator("#reset-layout").click();
  assert.equal(await drawn.count(), 5);
  assert.equal(await page.locator("#wire-traces path[data-wire]").count(), 9);
  assert.ok(!(await sensor.getAttribute("style")));
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await page.locator("#canvas").screenshot({ path: dir + "/power.png" });
  await page.setViewportSize({ width: 360, height: 1600 });
  assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
  if (dir) await page.locator("#canvas").screenshot({ path: dir + "/power-phone.png" });
  assert.equal(site.network.requests.filter((r) => r.method === "PUT").length, 0);
  await page.locator("#save").click();
  await page.locator("#apply-status", { hasText: "Saved" }).waitFor();
  const body = site.network.requests.find((r) => r.method === "PUT")?.body as PicoWiring;
  assert.deepEqual(Object.keys(body).sort(), ["encoder", "fan", "sensor", "strip"]);
  assert.deepEqual(body.fan, { enabled: true, pwm: 15, tach: 14 });
});

test("Terminals face the Pico and wires turn on grid dots when parts cross the board", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1440, height: 1450 },
  });
  t.after(() => site.close());
  const { page } = site;
  await page.locator('[data-target="0123456789abcdef"]').click();
  await page.locator("#add-fan").click();
  for (const [signal, pin] of [
    ["pwm", 15],
    ["tach", 14],
  ]) {
    await page.locator(`[data-signal="${signal}"]`).click();
    await page.locator(`[data-gpio="${pin}"]`).click();
  }
  const board = page.locator("#canvas");
  await board.scrollIntoViewIfNeeded();
  const move = async (name: string, side: string) => {
    const part = page.locator("#" + name);
    const handle = await part.locator(".grip").boundingBox(),
      box = await board.boundingBox(),
      size = await part.boundingBox();
    assert.ok(handle && box && size);
    const from = handle.x + handle.width / 2,
      y = handle.y + handle.height / 2;
    await page.mouse.move(from, y);
    await page.mouse.down();
    await page.mouse.move(box.x + (side === "left" ? box.width - size.width / 2 - 25 : size.width / 2 + 25), y, {
      steps: 6,
    });
    assert.equal(await part.getAttribute("data-side"), side);
    await page.mouse.up();
  };
  await move("fan-fields", "right");
  await move("sensor-fields", "left");
  const check = async () => {
    assert.equal(await page.locator("#wire-traces path[data-wire]").count(), 4);
    assert.ok(
      await page.evaluate(`[...document.querySelectorAll("#wire-traces path[data-wire]")].every(path=>{
    const signal=path.dataset.wire;
    const port=document.querySelector('[data-signal="'+signal+'"]');
    const rect=port.getBoundingClientRect();
    const left=port.closest(".part").dataset.side==="left";
    const dot=getComputedStyle(port,"::after");
    const start=path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
    const pitch=parseFloat(getComputedStyle(document.querySelector("#canvas")).getPropertyValue("--pitch"));
    const d=path.getAttribute("d");
    const bends=[...d.matchAll(/[HV]([0-9.]+)/g)].slice(0,-2);
    return parseFloat(left?dot.left:dot.right)<0 && Math.abs(start.x-(left?rect.left:rect.right))<2 &&
      !/[CQ]/.test(d)&&bends.length>0&&bends.every(m=>Math.abs(Number(m[1])/pitch%1-0.5)<0.01);
   })`),
    );
  };
  await check();
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await board.screenshot({ path: dir + "/swapped.png" });
  await page.locator("#discard").click();
  await page.reload();
  await page.locator("#sensor-fields").waitFor();
  assert.equal(await page.locator("#sensor-fields").getAttribute("data-side"), "left");
});

test("Zoom, board ratings and compatible diagram terminals persist without changing GPIO settings", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1440, height: 1200 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(7000);
  await p.locator('[data-target="0123456789abcdef"]').click();
  await p.locator("#sensor-fields").waitFor();
  const width = (await p.locator("#pico-board").boundingBox())?.width;
  await p.locator("#zoom-out").click();
  await p.locator("#zoom-out").click();
  assert.ok(width && ((await p.locator("#pico-board").boundingBox())?.width ?? 0) < width);

  for (const type of ["pd", "buck", "switch", "fan", "boost", "oled", "pot", "supply"])
    await p.locator(`[data-add="${type}"]`).click();
  const part = (type: string) => p.locator(`.extra[data-kind="${type}"]`);
  const port = (type: string, key: string) => part(type).locator(`[data-port][data-kind="${key}"]`);
  const output = (type: string) => part(type).locator("[data-source][data-kind=external]");
  const set = async (type: string, v: string, a: string) => {
    await editPart(part(type), { volts: v, amps: a });
  };
  assert.ok(
    await p.evaluate(`[...document.querySelectorAll("#parts-drawer button, #wire-menu button, #canvas .part")].every(owner=>{
    const icon=owner.querySelector(".part-icon");
    return icon && icon.getAttribute("aria-hidden")==="true" &&
      [...icon.querySelectorAll("use")].every(layer=>document.querySelector(layer.getAttribute("href"))) &&
      (!owner.offsetWidth || icon.getBBox().width>0);
  })`),
  );
  const transform = (selector: string) =>
    p.evaluate(`getComputedStyle(document.querySelector('${selector}')).transform`);
  const open = await transform(".extra .switch-thumb");
  const middle = await transform(".extra .knob-mark");
  await editPart(part("pot"), { position: "90" });
  const turned = await transform(".extra .knob-mark");
  assert.notEqual(turned, middle);
  await set("pd", "20", "3");
  await set("buck", "24", "1");
  await output("pd").click();
  assert.ok(await output("supply").isDisabled());
  await port("buck", "external").click();
  assert.match(await part("buck").innerText(), /must be lower/);
  await set("buck", "12", "1");
  await set("fan", "5", "2");
  await output("buck").click();
  await port("switch", "external").click();
  await output("switch").click();
  await port("fan", "external").click();
  assert.match(await part("fan").innerText(), /Switch open/);
  await part("switch").locator(".toggle").click();
  assert.match(await part("fan").innerText(), /voltage mismatch/);
  assert.match(await part("fan").innerText(), /current rating/);
  await set("fan", "12", "0.5");
  assert.doesNotMatch(await part("fan").innerText(), /mismatch|exceeds/);
  await port("pot", "analog").click();
  assert.ok(await p.locator("[data-gpio='12']").isDisabled());
  await p.locator("[data-gpio='26']").click();
  await port("oled", "sda").click();
  await p.locator("[data-gpio='6']").click();
  await port("oled", "scl").click();
  assert.ok(await p.locator("[data-gpio='9']").isDisabled());
  await p.locator("[data-gpio='7']").click();
  assert.match(await part("oled").innerText(), /I²C1/);
  await p.reload();
  await part("fan").waitFor();
  await p.locator("#sensor-fields").waitFor();
  assert.notEqual(await transform(".extra .switch-thumb"), open);
  assert.equal(await transform(".extra .knob-mark"), turned);
  assert.equal(await part("fan").locator("[data-setting=amps]").inputValue(), "0.5");
  assert.equal(await p.locator("#zoom-reset").innerText(), "67%");
  assert.match(await part("fan").innerText(), /12 V/);
  assert.equal(await p.locator("#wire-traces path[data-wire]").count(), 8);
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await p.locator("#canvas").screenshot({ path: dir + "/extras.png" });
  await part("switch").locator(".erase").click();
  assert.match(await part("fan").innerText(), /Connect input power/);
  assert.ok(await p.locator("#save").isDisabled());
  assert.equal(site.network.requests.filter((r) => r.method === "PUT").length, 0);
});

test("Series insertion preserves the path and a parallel splice adds another load", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1360, height: 1200 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(7000);
  await p.locator('[data-target="0123456789abcdef"]').click();

  for (const type of ["supply", "fan", "fan", "oled"]) await p.locator(`[data-add="${type}"]`).click();
  const fans = p.locator('.extra[data-kind="fan"]');
  const supply = p.locator('.extra[data-kind="supply"]');
  await editPart(supply, { volts: "12", amps: "1" });
  for (const f of await fans.all()) {
    await editPart(f, { volts: "12", amps: "0.75" });
  }
  const load = fans.first().locator('[data-port][data-kind="external"]');
  await supply.locator('[data-source][data-kind="external"]').click();
  await load.click();
  const key = await load.getAttribute("data-port");
  await p.locator(`[data-splice="${key}"]`).press("Enter");
  await p.locator('[data-mode="switch"]').click();
  assert.match(await fans.first().innerText(), /Switch open/);
  await p.locator(".toggle").click();
  assert.match(await fans.first().innerText(), /12 V/);
  await p.locator(`[data-splice="${key}"]`).press("Enter");
  await p.locator("[data-mode=parallel]").click();
  const split = p.locator(".extra[data-kind=parallel]").first();
  await split.locator('[data-source$="-branch"]').click();
  assert.ok(await split.locator("[data-port]").isDisabled());
  await fans.last().locator('[data-port][data-kind="external"]').click();
  const firstReturn = fans.first().locator('[data-port][data-kind="return"]');
  const secondReturn = fans.last().locator('[data-port][data-kind="return"]');
  await supply.locator('[data-source][data-kind="return"]').click();
  await firstReturn.click();
  assert.match(await supply.innerText(), /0.75 A fan load/);
  await p.locator(`[data-splice="${await firstReturn.getAttribute("data-port")}"]`).press("Enter");
  await p.locator("[data-mode=parallel]").click();
  await p.locator('[data-rail="return"] [data-source$="-branch"]').click();
  await secondReturn.click();
  assert.match(await supply.innerText(), /1.5 A fan load.*Over current/);
  await secondReturn.click();
  assert.match(await supply.innerText(), /0.75 A fan load/);
  assert.doesNotMatch(await supply.innerText(), /Over current/);
  await p.locator(".toggle").click();
  assert.match(await fans.last().innerText(), /Switch open/);
  await p.locator('[data-splice="sda"]').press("Enter");
  await p.locator("[data-mode=parallel]").click();
  await p.locator("[data-trunk=sda] [data-source]").click();
  await p.locator(".extra[data-kind=oled] [data-kind=sda]").click();
  await p.reload();
  await p.locator("[data-trunk=sda]").waitFor();
  await p.locator("#sensor-fields").waitFor();
  assert.equal(await p.locator("#wire-traces path[data-wire]").count(), 10);
  assert.match(await fans.first().innerText(), /Switch open/);
  await split.locator(".erase").click();
  assert.match(await fans.first().innerText(), /Switch open/);
  assert.match(await fans.last().innerText(), /Connect input power/);
  assert.ok(await p.locator("#save").isDisabled());
});

test("An unknown signal in a stored splice leaves the Pico wiring usable without a write", async (t) => {
  const site = await MockBrowser.open({ modules: [configurationMock()], path: "/debug" });
  t.after(() => site.close());
  const { page } = site;
  await page.locator('[data-target="0123456789abcdef"]').click();
  await page.locator('[data-splice="sda"]').press("Enter");
  await page.locator("[data-mode=parallel]").click();
  await page.locator("[data-trunk=sda]").waitFor();
  await page.evaluate(`(() => {
    const key = Object.keys(localStorage).find(key => key.includes('diagram'));
    const drawing = JSON.parse(localStorage.getItem(key));
    drawing.items[0].signal = "unknown-signal";
    localStorage.setItem(key, JSON.stringify(drawing));
  })()`);
  await page.reload();
  await page.locator("#sensor-fields").waitFor();
  assert.equal(await page.locator("[data-trunk]").count(), 0);
  assert.equal(await page.locator('[data-gpio="4"]').getAttribute("data-wire"), "sda");
  await page.locator('[data-signal="sda"]').click();
  assert.ok(await page.locator("#discard").isVisible());
  assert.equal(site.network.requests.filter(({ method }) => method === "PUT").length, 0);
});

test("Parts stay within reach while editing an incomplete circuit", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1230, height: 700 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(6000);
  await p.locator('[data-target="0123456789abcdef"]').click();
  await p.locator("#add-fan").click();
  assert.ok(await p.locator("#save").isDisabled());
  assert.equal(await p.locator("#supply, #connections, #power-guide, #fan-guide, #save-description").count(), 0);
  await p.locator('[data-add="buck"]').click();
  await p.locator(".extra[data-kind=buck]").waitFor();
  assert.ok(await p.locator("#save").isDisabled());
  for (const width of [1230, 768, 390]) {
    await p.setViewportSize({ width, height: 700 });
    let drawerTop;
    for (const distance of [160, 420]) {
      await p.evaluate(
        `document.getElementById('diagram-cell').scrollIntoView();document.getElementById('board-scroll').scrollTop=${distance}`,
      );
      await p.evaluate("new Promise(resolve=>requestAnimationFrame(()=>resolve(true)))");
      const box = await p.locator("#parts-drawer").boundingBox();
      const canvas = await p.locator("#board-scroll").boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height < 700);
      assert.ok(canvas && box.x + box.width < canvas.x);
      drawerTop ??= box.y;
      assert.equal(box.y, drawerTop);
      assert.equal(await p.evaluate("document.getElementById('board-scroll').scrollTop"), distance);
    }
    const drawerWidths = await p.evaluate<{ scroll: number; visible: number }>(`
      (() => {
        const drawer = document.getElementById("parts-drawer");
        return { scroll: drawer.scrollWidth, visible: drawer.clientWidth };
      })()
    `);
    assert.ok(
      drawerWidths.scroll <= drawerWidths.visible,
      `Parts tray overflows at ${width}px: ${JSON.stringify(drawerWidths)}`,
    );
    assert.ok(await p.evaluate("document.documentElement.scrollWidth<=innerWidth"));
  }
  const screenshotDirectory = process.env["PICO_SCREENSHOT_DIR"];
  if (screenshotDirectory)
    await p.locator("#diagram-cell").screenshot({ path: screenshotDirectory + "/mobile-parts-left.png" });
  await p.locator('[data-add="supply"]').click();
  assert.equal(await p.locator('.extra[data-kind="supply"]').count(), 1);
  assert.equal(site.network.requests.filter((r) => r.method === "PUT").length, 0);
  await p.locator("#discard").click();
});

test("Clicking the wire itself opens a small menu there and inserts a joint", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1280, height: 860 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(6000);
  await p.locator('[data-target="0123456789abcdef"]').click();
  await p.locator('[data-splice="sda"]').waitFor();
  for (const width of [1280, 390]) {
    await p.setViewportSize({ width, height: 860 });
    if (width === 390) await p.locator("#zoom-out").click();
    await p.evaluate(
      "document.querySelector('[data-signal=sda]').scrollIntoView({block:'center',inline:'center',behavior:'instant'})",
    );
    await p.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    const point = await p.evaluate<{ x: number; y: number }>(`(()=>{
    const path=document.querySelector('[data-splice="sda"]');
    for(let distance=4;distance<path.getTotalLength();distance+=4){
      const p=path.getPointAtLength(distance).matrixTransform(path.getScreenCTM());
      if(document.elementFromPoint(p.x,p.y)===path)return {x:p.x,y:p.y};
    }
    throw Error("No clickable point on wire")
   })()`);
    if (width === 390) {
      const session = await p.context().newCDPSession(p);
      await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    } else await p.mouse.click(point.x, point.y);
    await p.locator("#wire-menu").waitFor();
    const menu = await p.locator("#wire-menu").boundingBox();
    assert.ok(menu && menu.x >= 0 && menu.x + menu.width <= width && menu.y + menu.height <= 860);
    assert.ok(await p.locator("[data-mode=series]").isVisible());
    assert.ok(await p.locator("[data-mode=parallel]").isVisible());
    assert.ok(await p.locator("[data-mode=buck]").isHidden());
    const dir = process.env["PICO_SCREENSHOT_DIR"];
    if (dir) await p.screenshot({ path: `${dir}/menu-${width}.png` });
    if (width === 1280) await p.keyboard.press("Escape");
    else await p.locator("[data-mode=series]").click();
    await p.locator("#wire-menu").waitFor({ state: "hidden" });
  }
  await p.locator('[data-trunk="sda"]').waitFor();
  assert.ok(await p.locator("#save").isHidden());
});

test("Format arranges a split supply, fan and buck and preserves Pico power and GPIO wiring", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1440, height: 1200 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(6000);
  await p.locator('[data-target="0123456789abcdef"]').click();
  await p.locator("#remove-sensor").click();
  await p.locator("#add-fan").click();
  for (const [signal, pin] of [
    ["tach", 14],
    ["pwm", 15],
  ]) {
    await p.locator(`[data-signal="${signal}"]`).click();
    await p.locator(`[data-gpio="${pin}"]`).click();
  }
  for (const type of ["supply", "buck"]) await p.locator(`[data-add="${type}"]`).click();
  const supply = p.locator(".extra[data-kind=supply]");
  const buck = p.locator(".extra[data-kind=buck]");
  await editPart(supply, { volts: "12", amps: "3" });
  for (const [rail, fan] of [
    ["external", "fan-power"],
    ["return", "fan-ground"],
  ]) {
    const input = buck.locator(`[data-port][data-kind="${rail}"]`);
    await supply.locator(`[data-source][data-kind="${rail}"]`).click();
    await input.click();
    await p.locator(`[data-splice="${await input.getAttribute("data-port")}"]`).press("Enter");
    await p.locator("[data-mode=parallel]").click();
    await p.locator(`[data-rail="${rail}"] [data-source$="-branch"]`).click();
    await p.locator(`[data-port="${fan}"]`).click();
  }
  const format = p.getByRole("button", { name: "Format", exact: true });
  const board = p.locator("#canvas");
  const wires = board.locator("path[data-wire]");
  await format.click();
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await board.screenshot({ path: dir + "/formatted.png" });
  assert.equal(await wires.count(), 8);
  assert.equal(await board.locator(".flow").count(), 6);
  assert.equal(await board.locator(".rotor.spinning").count(), 1);
  const boxes = async () =>
    Promise.all(
      (await board.locator(".part:visible,#pico-board").all()).map(async (part) => {
        const box = await part.boundingBox();
        assert.ok(box);
        return box;
      }),
    );
  const positions = await boxes();
  assert.equal(positions.length, 6);
  for (const a of positions)
    for (const b of positions)
      if (a !== b)
        assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
  assert.ok(
    await p.evaluate(`[...document.querySelectorAll("[data-rail] .grip")].every(n=>n.scrollWidth<=n.clientWidth+1)`),
  );
  assert.equal(await buck.locator('[data-port][data-kind="external"]').getAttribute("data-side"), "left");
  assert.equal(await p.locator('[data-port="fan-power"]').getAttribute("data-side"), "left");
  assert.equal(await p.locator('[data-signal="pwm"]').getAttribute("data-side"), "right");
  const fanPower = await p.locator('[data-port="fan-power"]').boundingBox();
  const fanReturn = await p.locator('[data-port="fan-ground"]').boundingBox();
  assert.ok(fanPower && fanReturn && fanPower.y < fanReturn.y);
  await format.click();
  assert.deepEqual(await boxes(), positions);
  const vsys = p.getByRole("button", { name: "Pin 39, VSYS", exact: true });
  const output = buck.locator("[data-source][data-kind=external]");
  await editPart(buck, { volts: "9" });
  await output.click();
  assert.ok(await vsys.isDisabled());
  await output.click();
  await editPart(buck, { volts: "5" });
  await output.click();
  await vsys.click();
  await p.locator('[data-source="38"]').click();
  await buck.locator("[data-source][data-kind=return]").click();
  await format.click();
  assert.equal(await wires.count(), 10);
  assert.equal(await board.locator(".flow").count(), 8);
  if (dir) await board.screenshot({ path: dir + "/powered.png" });
  await editPart(buck, { volts: "12" });
  assert.match(await p.locator("#vsys-warning").innerText(), /outside/);
  await editPart(buck, { volts: "5" });
  assert.ok(await p.locator("#vsys-warning").isHidden());
  await p.locator("#reset-layout").click();
  assert.equal(await wires.count(), 10);
  await format.click();
  await p.locator("#discard").click();
  await p.reload();
  await p.locator("#canvas.formatted").waitFor();
  assert.equal(await vsys.getAttribute("data-wire"), "vsys");
  assert.equal(await p.locator('[data-source="38"]').getAttribute("data-wire"), "pin-38-ground");
  await vsys.click();
  assert.equal(await vsys.getAttribute("data-wire"), "");
});

test("Power flows from a supply through a buck converter to the Pico", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1440, height: 1000 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(7000);
  await p.locator('[data-target="0123456789abcdef"]').click();
  await p.locator("#remove-sensor").click();
  await p.locator('[data-add="supply"]').click();
  await p.locator('[data-add="buck"]').click();
  const supply = p.locator(".extra[data-kind=supply]");
  const buck = p.locator(".extra[data-kind=buck]");
  await editPart(supply, { volts: "12", amps: "3" });
  await editPart(buck, { volts: "5", amps: "2" });
  for (const kind of ["external", "return"]) {
    await supply.locator(`[data-source][data-kind="${kind}"]`).click();
    await buck.locator(`[data-port][data-kind="${kind}"]`).click();
  }
  await buck.locator('[data-source][data-kind="external"]').click();
  await p.getByRole("button", { name: "Pin 39, VSYS", exact: true }).click();
  await p.locator('[data-source="38"]').click();
  await buck.locator('[data-source][data-kind="return"]').click();
  const canvas = p.locator("#canvas");
  const pulses = canvas.locator(".flow");
  assert.equal(await pulses.count(), 4);
  await p.getByRole("button", { name: "Format", exact: true }).click();
  assert.equal(await pulses.count(), 4);
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  const picoBox = await p.locator("#pico-board").boundingBox();
  const buckBox = await buck.boundingBox();
  const supplyBox = await supply.boundingBox();
  assert.ok(picoBox && buckBox && supplyBox);
  assert.ok(picoBox.x + picoBox.width < buckBox.x);
  assert.ok(buckBox.x + buckBox.width < supplyBox.x);
  await editPart(buck, { amps: "8" });
  assert.match(await buck.locator(".reading").innerText(), /Input power limits available output/);
  assert.equal(await pulses.count(), 4);
  const vsysFlow = 'path[data-wire="vsys"] + .flow';
  assert.equal(await canvas.locator(vsysFlow).count(), 1);
  assert.equal(
    await p.evaluate(
      `document.querySelector(${JSON.stringify(vsysFlow)}).getAnimations().some(animation => animation.playState === "running")`,
    ),
    true,
  );
  if (dir) await canvas.screenshot({ path: dir + "/buck-pico.png" });
  await p.locator('[data-source="38"]').click();
  assert.equal(await canvas.locator(vsysFlow).count(), 0);
  assert.equal(await pulses.count(), 2);
});

test("Power pulses follow a switched buck and boost circuit and only the fan blades spin", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1440, height: 1200 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(7000);
  await p.locator('[data-target="0123456789abcdef"]').click();
  for (const kind of ["supply", "buck", "boost", "fan"]) await p.locator(`[data-add="${kind}"]`).click();
  const part = (kind: string) => p.locator(`.extra[data-kind="${kind}"]`);
  const socket = (kind: string, role: string, rail: string) =>
    part(kind).locator(`[data-${role}][data-kind="${rail}"]`);
  for (const [from, to] of [
    ["supply", "buck"],
    ["buck", "boost"],
    ["boost", "fan"],
  ] as const) {
    for (const rail of ["external", "return"]) {
      await socket(from, "source", rail).click();
      await socket(to, "port", rail).click();
    }
  }
  const pulses = p.locator("#wire-traces .flow");
  const fan = part("fan").locator(".rotor.spinning");
  assert.equal(await fan.count(), 1);
  assert.equal(await pulses.count(), 6);
  const input = socket("buck", "port", "external");
  await p.locator(`[data-splice="${await input.getAttribute("data-port")}"]`).press("Enter");
  await p.locator("[data-mode=switch]").click();
  assert.equal(await fan.count(), 0);
  assert.equal(await pulses.count(), 0);
  await p.locator(".toggle").click();
  assert.equal(await fan.count(), 1);
  assert.equal(await pulses.count(), 7);
  assert.equal(await p.locator('.flow[data-direction="return"]').count(), 3);
  const moves = await p.evaluate(`(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const sample = () => [".rotor.spinning .blades",".flow[data-direction=supply]",".flow[data-direction=return]"].map(selector=>{
      const style=getComputedStyle(document.querySelector(selector));
      return [style.transform,style.strokeDashoffset];
    });
    const first=sample();
    for(let i=0;i<30;i++){
      await frame();
      if(sample().every(([transform,offset],index)=>transform!==first[index][0] || offset!==first[index][1])) return true;
    }
    return false;
  })()`);
  assert.equal(moves, true);
  await p.locator("#format-layout").click();
  assert.ok(
    await p.evaluate(
      'document.querySelector("#wire-traces").getAnimations({subtree:true}).every(animation=>animation.startTime===0)',
    ),
  );
  assert.equal(await p.evaluate('getComputedStyle(document.querySelector(".rotor.spinning")).transform'), "none");
  await p.emulateMedia({ reducedMotion: "reduce" });
  assert.ok(
    await p.evaluate(
      '[...document.querySelectorAll(".rotor.spinning .blades,.flow")].every(el=>getComputedStyle(el).animationName==="none")',
    ),
  );
  await socket("buck", "port", "return").click();
  assert.equal(await fan.count(), 0);
  assert.equal(await pulses.count(), 0);
});

test("Dragging the grid pans the entire drawing and dragging a component moves only that part", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1440, height: 1050 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(6000);
  await p.locator('[data-target="0123456789abcdef"]').click();
  await p.locator("#sensor-fields").waitFor();
  await p.locator('[data-add="buck"]').click();
  await p.locator("#format-layout").click();
  await p.locator("#board-scroll").scrollIntoViewIfNeeded();
  const box = async (selector: string) => {
    const rect = await p.locator(selector).boundingBox();
    assert.ok(rect);
    return rect;
  };
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + dx, y + dy, { steps: 6 });
    await p.mouse.up();
  };
  const buck = ".extra[data-kind=buck] .part-icon";
  const board = await box("#canvas");
  const pico = await box("#pico-board");
  const initial = await box(buck);
  const path = await p.locator("#wire-traces [data-wire=sda]").getAttribute("d");
  await drag(board.x + 25, board.y + 40, 84, 54);
  for (const [selector, before] of [
    [buck, initial],
    ["#pico-board", pico],
  ] as const) {
    const after = await box(selector);
    assert.ok(
      Math.abs(after.x - before.x - 84) < 2 && Math.abs(after.y - before.y - 54) < 2,
      JSON.stringify({ before, after }),
    );
  }
  assert.equal(await p.locator("#wire-traces [data-wire=sda]").getAttribute("d"), path);
  await p.locator("#center-view").click();
  await p.locator("#zoom-out").click();
  await p.locator("#board-scroll").scrollIntoViewIfNeeded();
  const start = await box(buck);
  const other = await box("#pico-board");
  await drag(start.x + start.width / 2, start.y + start.height / 2, 59, -36);
  const end = await box(buck);
  assert.ok(Math.abs(end.x - start.x - 59) < 2 && Math.abs(end.y - start.y + 36) < 2, JSON.stringify({ start, end }));
  assert.deepEqual(await box("#pico-board"), other);
  assert.equal(await p.locator(".part-settings:popover-open").count(), 0);
  await editPart(p.locator(".extra[data-kind=buck]"), { volts: "5" });
  assert.equal(await p.locator("#canvas .eligible").count(), 0);
  assert.equal(site.network.requests.filter((r) => r.method === "PUT").length, 0);
});

test("A wired sensor can cross every layout edge, and the slide switch moves without changing state", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1460, height: 1300 },
  });
  t.after(() => site.close());
  const p = site.page;
  p.setDefaultTimeout(7000);
  await p.locator('[data-target="0123456789abcdef"]').click();
  await p.locator("#sensor-fields").waitFor();
  await p.locator('[data-add="switch"]').click();
  await p.locator("#format-layout").click();
  await p.locator("#zoom-out").click();
  await p.locator("#board-scroll").scrollIntoViewIfNeeded();
  const box = async (selector: string) => {
    const rect = await p.locator(selector).boundingBox();
    assert.ok(rect);
    return rect;
  };
  const move = async (selector: string, x: number, y: number) => {
    const before = await box(selector);
    await p.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await p.mouse.down();
    await p.mouse.move(x, y, { steps: 6 });
    await p.mouse.up();
    const after = await box(selector);
    assert.ok(
      Math.abs(after.x + after.width / 2 - x) < 2 && Math.abs(after.y + after.height / 2 - y) < 2,
      JSON.stringify({ before, after, x, y }),
    );
  };
  const grid = await box("#canvas");
  const sensor = "#sensor-fields .grip";
  const verifyWire = async () => {
    assert.ok(
      await p.evaluate(`(()=>{
 const path=document.querySelector('#wire-traces [data-wire=sda]');
 const port=document.querySelector('[data-signal=sda]').getBoundingClientRect();
 const point=path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
 return Math.abs(point.y-port.top-port.height/2)<2 && Math.min(Math.abs(point.x-port.left),Math.abs(point.x-port.right))<2;
 })()`),
    );
  };
  await move(sensor, grid.x + 24, grid.y + 24);
  const top = await box("#sensor-fields");
  assert.ok(top.x < grid.x && top.y < grid.y);
  await verifyWire();
  await move(sensor, grid.x + grid.width - 28, grid.y + grid.height - 32);
  const bottom = await box("#sensor-fields");
  assert.ok(bottom.x + bottom.width > grid.x + grid.width && bottom.y + bottom.height > grid.y + grid.height);
  await verifyWire();
  const slide = ".extra[data-kind=switch]";
  const button = p.locator(slide + " .toggle");
  const dir = process.env["PICO_SCREENSHOT_DIR"];
  if (dir) await p.locator(slide).screenshot({ path: dir + "/slide-off.png" });
  await button.click();
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  await p.evaluate('Promise.all(document.querySelector(".toggle").getAnimations({subtree:true}).map(a=>a.finished))');
  if (dir) await p.locator(slide).screenshot({ path: dir + "/slide-on.png" });
  const lever = await box(slide + " .switch-thumb");
  const body = await box(slide + " .slide-switch");
  assert.ok(lever.x > body.x + body.width / 2 && lever.x + lever.width < body.x + body.width);
  await move(slide + " .grip", body.x + body.width, body.y + body.height + 48);
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  await button.click();
  assert.equal(await button.getAttribute("aria-pressed"), "false");
  await p.reload();
  await p.locator("#sensor-fields").waitFor();
  const restored = await box("#sensor-fields");
  const area = await box("#canvas");
  assert.ok(restored.x + restored.width > area.x + area.width && restored.y + restored.height > area.y + area.height);
  await verifyWire();
});

test("Zoom scales the full drawing around the viewport center without rearranging parts", async (t) => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1500, height: 1100 },
  });
  t.after(() => site.close());
  const p = site.page;
  await p.locator('[data-target="0123456789abcdef"]').click();
  await p.locator("#sensor-fields").waitFor();
  await p.locator("#add-fan").click();
  for (const kind of ["supply", "buck", "switch", "boost"]) await p.locator(`[data-add="${kind}"]`).click();
  const measure = () =>
    p.evaluate<number[][]>(`(()=>{
 const view=document.querySelector("#board-scroll");
 const box=view.getBoundingClientRect();
 return [...document.querySelectorAll("#pico-board,.part:not([hidden])")].map(part=>{
 const rect=part.getBoundingClientRect();
 return [rect.left+rect.width/2-box.left-view.clientWidth/2,rect.top+rect.height/2-box.top-view.clientHeight/2,rect.width,rect.height];
 });
 })()`);
  for (const formatted of [false, true]) {
    if (formatted) await p.locator("#format-layout").click();
    await p.locator("#zoom-reset").click();
    await p.locator(".extra[data-kind=supply] .grip").press("ArrowRight");
    await p.locator("#center-view").click();
    const initial = await measure();
    for (const step of ["out", "out", "out", "out", "out", "reset", "in", "in", "reset"]) {
      await p.locator("#zoom-" + step).click();
      const scale = parseInt(await p.locator("#zoom-reset").innerText()) / 100;
      const current = await measure();
      assert.equal(current.length, initial.length);
      initial.forEach((part, i) => {
        part.forEach((value, j) => {
          const actual = current[i]?.[j];
          assert.ok(
            actual !== undefined && Math.abs(actual - value * scale) < 2,
            JSON.stringify({ formatted, scale, i, j, actual, expected: value * scale }),
          );
        });
      });
      assert.ok(
        await p.evaluate(`(()=>{
      const path=document.querySelector('#wire-traces [data-wire=sda]');
      const point=path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
      const pin=document.querySelector('.pin-bank [data-wire=sda]').getBoundingClientRect();
      return Math.abs(point.y-pin.top-pin.height/2)<2 && Math.min(Math.abs(point.x-pin.left),Math.abs(point.x-pin.right))<2;
    })()`),
      );
    }
  }
});

test("an invalid stored Pico address cannot become a writable draft after reconnecting", async (t) => {
  let online = false;
  const site = await MockBrowser.open({
    path: "/debug",
    modules: [configurationMock({ officeOnline: () => online, officeUsb: () => false })],
  });
  t.after(() => site.close());
  const { page } = site;
  await page.locator('[data-target="0123456789abcdef"]').click();
  await page.locator("#selection-status", { hasText: "Disconnected" }).waitFor();
  await page.locator("#add-fan").click();
  await page.locator('[data-signal="pwm"]').click();
  await page.locator('[data-gpio="22"]').click();
  await page.locator("#selection-status", { hasText: "Draft saved in this browser" }).waitFor();
  const original = await page.evaluate<{ wiring: PicoWiring }>(`(() => {
    const key = Object.keys(localStorage).find(k=>k.includes('"draft"'));
    return JSON.parse(localStorage.getItem(key));
  })()`);
  const { sensor, fan, strip, encoder } = original.wiring;
  const restore = async (change: object) => {
    const saved = { ...original, wiring: { ...original.wiring, ...change } };
    await page.evaluate(`(() => {
      const key = Object.keys(localStorage).find(k=>k.includes('"draft"'));
      localStorage.setItem(key,${JSON.stringify(JSON.stringify(saved))});
    })()`);
    await page.reload();
    await page.locator("#debug-toggle").waitFor();
  };
  online = true;
  for (const invalid of [
    { sensor: { ...sensor, address: 0 } },
    { sensor: { ...sensor, unexpected: true } },
    { sensor: { ...sensor, bus: 1 - sensor.bus } },
    { strip: { ...strip, pixels: null } },
    { fan: { ...fan, enabled: false, pwm: null } },
    { encoder: { ...encoder, sw: 10, target: "strip" } },
  ]) {
    await restore(invalid);
    await page.locator("#sensor-fields").waitFor();
    assert.ok(await page.locator("#save").isDisabled(), JSON.stringify(invalid));
    assert.ok(await page.locator("#fan-fields").isHidden(), JSON.stringify(invalid));
    assert.equal(await page.locator('[data-gpio="4"]').getAttribute("data-wire"), "sda");
  }
  await restore({ fan: { ...fan, pwm: null } });
  await page.locator("#fan-fields").waitFor();
  assert.ok(await page.locator("#save").isDisabled());
  await page.locator('[data-signal="pwm"]').click();
  await page.locator('[data-gpio="22"]').click();
  assert.ok(await page.locator("#save").isEnabled());
  assert.equal(site.network.requests.filter((x) => x.method === "PUT").length, 0);
});

test("restored simulator pin conflicts stop requests until the wiring is repaired", async (t) => {
  const site = await MockBrowser.open({ path: "/debug", modules: [configurationMock()] });
  t.after(() => site.close());
  const path = "/api/devices/picos/simulate";
  site.network.use({
    name: "Pico simulator",
    routes: [{ path, method: "POST", respond: async ({ body }) => ({ json: await simulate(body) }) }],
  });
  const { page } = site;
  const requests = () => site.network.requests.filter((request) => request.url.pathname === path).length;
  await page.locator("#open-simulator").click();
  const ran = page.locator("#sim-state", { hasText: "Ran " });
  await ran.waitFor();
  const initial = requests();
  const catalog = wiringCatalog();
  for (const [pwm, problem] of [
    [catalog.defaults.fan.tach, "separate GPIO"],
    [catalog.reserved[0], "radio pins"],
  ] as const) {
    await page.evaluate(`(()=>{
      const key=Object.keys(localStorage).find(k=>k.includes('"diagram"')&&k.includes('"simulator"'));
      const saved=JSON.parse(localStorage.getItem(key));
      saved.wiring.fan.pwm=${pwm};
      localStorage.setItem(key,JSON.stringify(saved));
    })()`);
    await page.reload();
    await page.locator("#sim-state", { hasText: problem }).waitFor();
    assert.equal(requests(), initial);
  }
  await page.locator('[data-signal="pwm"]').click();
  await page.locator('[data-signal="pwm"]').click();
  await page.locator(`[data-gpio="${catalog.defaults.fan.pwm}"]`).click();
  await ran.waitFor();
  assert.ok(requests() > initial);
});
