import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { wiringCatalog, type PicoWiring } from "../pico-wiring.js";
import { configurationMock } from "./pico-configuration-mock.js";
import { MockBrowser } from "./mock-browser.js";

test("Pico wiring board shows imaged features, saved connections and applies only supported wiring", async () => {
  const browser = await chromium.launch({
    channel: process.env["PICO_TEST_BROWSER_CHANNEL"] ?? "chrome",
    headless: true,
  });
  const site = await MockBrowser.open({
    browser,
    modules: [configurationMock({ pollMilliseconds: 500 })],
    path: "/manage/imaging",
    viewport: { width: 1440, height: 1000 },
  });
  const { page } = site;
  page.setDefaultTimeout(8000);
  const screenshotDirectory = process.env["PICO_SCREENSHOT_DIR"];
  const capture = async (name: string) => {
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/${name}.png`, fullPage: true });
  };
  try {
    await page.locator(`[data-target="wifi:office-pico"]`).click();
    await page.locator("#temperature-reading", { hasText: "23.25" }).waitFor();
    assert.equal(await page.locator(".pin-bank button").count(), 40);
    assert.ok(await page.getByRole("button", { name: "Pin 1, GP0, RADIO", exact: true }).isDisabled());
    await page.locator('#left-pins button[data-gpio="4"]').focus();
    await page.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/office-pico/configuration"));
    await page.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/office-pico/configuration"));
    assert.equal(await page.locator("#left-pins button:focus").getAttribute("data-gpio"), "4");
    await capture("desktop-unconfigured");
    assert.equal(await page.locator("#pico-list button").count(), 5);
    assert.equal(await page.locator("#pico-list [aria-pressed=true]").count(), 1);
    assert.doesNotMatch(await page.locator("#feature-status").innerText(), /\[x\]|\[ \]/i);
    await page.locator("#remove-sensor").click();
    await page.locator('[data-gpio="10"]').click();
    assert.match(await page.locator("#diagram-hint").innerText(), /I²C1 SDA/);
    await page.locator("#add-sensor").click();
    assert.equal(await page.locator('[data-gpio="10"]').getAttribute("data-wire"), "sda");
    await page.keyboard.press("Escape");
    await page.locator('[data-signal="sda"]').click();
    await page.locator("#disconnect").click();
    assert.equal(await page.locator("#wire-traces path").count(), 0);
    assert.ok(await page.locator("#sensor-settings").isHidden());
    const sda = page.locator('[data-signal="sda"]');
    await sda.click();
    assert.ok(await page.locator('[data-gpio="11"]').isDisabled());
    await page.locator('[data-gpio="10"]').click();
    assert.ok(await page.locator('[data-gpio="5"]').isDisabled());
    assert.ok(await page.locator("#save").isDisabled());
    await page.locator('[data-gpio="11"]').click();
    assert.equal(await page.locator("#bus").innerText(), "I²C1");
    assert.equal(await page.locator("#wire-traces .sensor-wire").count(), 2);
    assert.match((await page.locator("#fan-status").textContent()) ?? "", /Not configured/);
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
    await page.locator("#sensor-queued", { hasText: "Queued revision 1" }).waitFor();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-gpio="18"]').click();
    assert.match((await page.locator("#sensor-queued").textContent()) ?? "", /GP10/);
    assert.match((await page.locator("#sensor-draft").textContent()) ?? "", /GP18/);
    await capture("pending-and-draft");
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-gpio="10"]').click();
    await page.locator("#apply-status", { hasText: "Revision 1 applied" }).waitFor();
    assert.equal(await page.locator('[data-gpio="10"]').getAttribute("data-wire"), "sda");
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/desktop.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/mobile.png`, fullPage: true });
    for (const zoom of [1.2, 1]) {
      await page.evaluate(`document.documentElement.style.zoom = ${zoom}`);
      await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      assert.ok(
        await page.evaluate(`[...document.querySelectorAll('#wire-traces path')].every(path=>{
        const point=path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
        const pin=document.querySelector('.pin-bank [data-wire="'+path.dataset.wire+'"]').getBoundingClientRect();
        return Math.abs(point.y-pin.top-pin.height/2)<2 && Math.min(Math.abs(point.x-pin.left),Math.abs(point.x-pin.right))<2;
      })`),
      );
    }
    await page.locator('[data-signal="tach"]').click();
    await page.locator("#disconnect").click();
    assert.equal(await page.locator("#wire-traces .fan-wire").count(), 1);
    page.once("dialog", (dialog) => void dialog.dismiss());
    await page.locator('[data-target="wifi:sensor-pico"]').click();
    assert.equal(await page.locator("#pico-list [aria-pressed=true]").getAttribute("data-target"), "wifi:office-pico");
    await page.locator("#discard").click();
    await page.reload();
    await page.locator('[data-target="wifi:office-pico"][aria-pressed=true]').waitFor();
    await page.locator('[data-gpio="14"][data-wire="tach"]').waitFor();
    await page.locator(`[data-target="wifi:sensor-pico"]`).click();
    await page.locator("#sensor-fields").waitFor();
    assert.ok(await page.locator("#fan-fields").isHidden());
    assert.equal(await page.locator("[data-signal]:visible").count(), 2);
    assert.match((await page.locator("#fan-status").textContent()) ?? "", /Not imaged/);
    await capture("mobile-sensor-only");
    await page.locator(`[data-target="wifi:health-pico"]`).click();
    await page.locator("#features-empty").waitFor();
    assert.ok(await page.locator("#diagram-cell").isHidden());
    await capture("mobile-health-only");
    assert.ok(await page.locator("#save").isDisabled());
    await page.locator(`[data-target="wifi:old-pico"]`).click();
    await page.locator("#selection-status", { hasText: "Image this Pico with the current firmware" }).waitFor();
    assert.ok(await page.locator("#save").isDisabled());
    assert.match((await page.locator("#feature-status").textContent()) ?? "", /Unknown/);
    await capture("mobile-unknown");
    await page.locator(`[data-target="usb:runtime-usb"]`).click();
    await page.locator("#sensor-fields").waitFor();
    await page.locator("#add-fan").click();
    await page.locator('[data-signal="pwm"]').click();
    await page.locator('[data-gpio="22"]').click();
    await page.getByRole("button", { name: "Save connections", exact: true }).click();
    await page.locator("#apply-status", { hasText: "Connections saved on the Pico" }).waitFor();
    assert.match((await page.locator("#fan-status").textContent()) ?? "", /Configured/);
    assert.equal(site.network.requests.filter((request) => request.url.pathname.endsWith("/flash")).length, 0);
    await page.locator('[data-signal="pwm"]').click();
    await page.locator('[data-gpio="20"]').click();
    page.once("dialog", (dialog) => {
      void dialog.dismiss();
    });
    await page.getByRole("link", { name: "← Imaging" }).click();
    assert.equal(new URL(page.url()).pathname, "/manage/imaging");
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

test("USB imaging and failed inspection show the correct status and can be refreshed", async () => {
  const browser = await chromium.launch({
    channel: process.env["PICO_TEST_BROWSER_CHANNEL"] ?? "chrome",
    headless: true,
  });
  const site = await MockBrowser.open({
    browser,
    modules: [configurationMock({ activeRunId: "active-run" })],
    path: "/manage/imaging",
    viewport: { width: 390, height: 844 },
  });
  const { page } = site;
  page.setDefaultTimeout(8000);
  try {
    await page.locator(`[data-target="usb:runtime-usb"]`).click();
    await page.locator("#selection-status", { hasText: "A USB imaging operation is active" }).waitFor();
    assert.ok(await page.locator("#save").isDisabled());
    const directory = process.env["PICO_SCREENSHOT_DIR"];
    if (directory) await page.screenshot({ path: `${directory}/mobile-usb-imaging.png`, fullPage: true });
    site.network.use(configurationMock({ inspectionFailures: 1 }));
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await page.locator("#selection-status", { hasText: "USB inspection timed out" }).waitFor();
    assert.ok(await page.getByRole("button", { name: "Retry reading" }).isVisible());
    assert.ok(await page.locator("#save").isDisabled());
    await page.getByRole("button", { name: "Retry reading" }).click();
    await page.locator("#sensor-fields").waitFor();
    assert.match((await page.locator("#feature-status").textContent()) ?? "", /MCP9808/);
    site.network.use({
      name: "USB disconnected",
      routes: [{ method: "GET", path: "/api/picos", respond: () => ({ json: { targets: [], activeRunId: null } }) }],
    });
    await page.reload();
    await page.locator("#pico-list button").first().waitFor();
    assert.ok(await page.locator("#configuration").isHidden());
    assert.equal(await page.locator("#pico-list [aria-pressed=true]").count(), 0);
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
    path: "/manage/imaging",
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
    await page.locator(`[data-target="wifi:office-pico"]`).click();
    await page.locator("#sensor-fields").waitFor();
    await page.locator('[data-signal="sda"]').click();
    await page.locator('[data-gpio="8"]').click();
    site.network.use({
      name: "changed Pico image",
      routes: [
        {
          path: "/api/devices/office-pico/configuration",
          method: "GET",
          respond: () => {
            if (current.revision && reports++ > 0)
              current = { ...current, appliedRevision: current.revision, reportedWiring: current.wiring };
            return { json: { configuration: current } };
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
    await page.locator("#apply-status", { hasText: "Revision 1" }).waitFor();
    assert.doesNotMatch((await page.locator("#selection-status").textContent()) ?? "", /image changed/);
    await page.locator("#apply-status", { hasText: "Revision 1 applied" }).waitFor();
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
    assert.match((await page.locator("#sensor-draft").textContent()) ?? "", /not imaged.*GP12/);
    const directory = process.env["PICO_SCREENSHOT_DIR"];
    if (directory) await page.screenshot({ path: `${directory}/image-changed-draft.png`, fullPage: true });
    await page.getByRole("button", { name: "Discard draft" }).click();
    assert.doesNotMatch((await page.locator("#selection-status").textContent()) ?? "", /image changed/);
    assert.ok(await page.locator("#diagram-cell").isHidden());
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
                { id: "office-pico", name: "Office Pico", status: "online", ip: "192.0.2.10", configuration: current },
              ],
            },
          }),
        },
      ],
    });
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await page.locator("#sensor-fields").waitFor();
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
