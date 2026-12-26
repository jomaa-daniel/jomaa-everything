import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { Accounts } from "../accounts.js";
import { Clicks } from "../clicks.js";
import { Api } from "../api.js";
import { HealthStore } from "../health/store.js";
import { Hub } from "../hub.js";
import { Organization } from "../organization.js";
import { silentLog } from "../log.js";
import type { MatterAdmin } from "../matter/nodes.js";
import {
  ImageCommand,
  imageSettings,
  PicoError,
  PicoRuns,
  type PicoImager,
  type PicoState,
  type WifiSettings,
} from "../picos.js";
import { serve } from "../testing.js";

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

await test("Imaging tab selects installed Pico functions, reuses saved Wi-Fi and resumes runs on desktop and mobile", async () => {
  const settings = { ...imageSettings(), pollMilliseconds: 30 };
  const screenshotDirectory = process.env["PICO_SCREENSHOT_DIR"] ?? "/tmp";
  const catalog = await new ImageCommand(settings).catalog();
  const target = {
    id: "runtime-fixture",
    name: "Pico 5303284720e42a9c",
    uniqueId: "5303284720e42a9c",
    mode: "runtime" as const,
    description: "MicroPython over USB",
    available: true,
    unavailableReason: null,
  };
  let finish: () => void = () => {
    throw new Error("No active image");
  };
  let flashes = 0;
  let selected: string[] = [];
  let selectedWifi: WifiSettings | null = null;
  let installed: PicoState = { features: [], wifi: null };
  let events: unknown[] = [];
  let completeInspection!: () => void;
  const inspection = new Promise<void>((resolve) => {
    completeInspection = resolve;
  });
  let failFirstInspection = true;
  const imager: PicoImager = {
    discover: () => Promise.resolve([target]),
    catalog: () => Promise.resolve(catalog),
    state: async () => {
      if (failFirstInspection) {
        failFirstInspection = false;
        await inspection;
        throw new PicoError(503, "Could not read installed settings");
      }
      return installed;
    },
    flash: async (_id, request, emit) => {
      flashes++;
      selected = request.features;
      selectedWifi = request.wifi;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      for (const event of events) emit(event);
      installed = {
        features: request.features,
        wifi: request.wifi && { ssid: request.wifi.ssid, transport: request.wifi.transport },
      };
    },
  };
  const store = new HealthStore(":memory:");
  const accounts = new Accounts(":memory:");
  const clicks = new Clicks(":memory:");
  const organization = new Organization(":memory:");
  const password = "pico browser owner password";
  store.enroll({ id: "existing-health", name: "Existing device" });
  const deviceId = `pico-${target.uniqueId}`;
  const deviceName = "Bedroom fan controller";
  store.enroll({ id: deviceId, name: deviceName });
  store.record(deviceId, {
    bootId: "b".repeat(16),
    sequence: 1,
    firmware: "jomaa-pico-health/1.0.0",
    uptimeSeconds: 10,
    freeHeapBytes: 12000,
    status: "healthy",
  });
  const runs = new PicoRuns(imager, settings, null);
  const origin = await serve(
    new Api(new Hub(), matter, password, accounts, clicks, silentLog, {
      health: store,
      layoutPath: null,
      organization,
      secrets: null,
      picos: runs,
    }).handle,
  );
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const deviceButton = page.getByRole("button", { name: `${deviceName} USB · MicroPython`, exact: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(origin + "/manage");
    assert.equal(await page.title(), "Devices · Jomaa Home");
    assert.ok(await page.locator("#usb-picos").isHidden());
    await page.locator("#password").fill(password);
    await page.locator("#login-form button").click();
    await page.getByRole("tab", { name: "Imaging" }).waitFor();
    assert.match((await page.locator("#assignment-rows").textContent()) ?? "", /Existing device/);
    assert.ok(await page.locator("#usb-picos").isHidden());
    await page.getByRole("tab", { name: "Imaging" }).click();
    assert.ok(await page.locator("#devices-panel").isHidden());
    assert.ok(await page.locator("#imaging-panel #usb-picos").isVisible());
    assert.equal(new URL(page.url()).hash, "#imaging");
    await deviceButton.waitFor();
    await deviceButton.click();
    const panel = page.locator("#pico-panel");
    const versionHistory = panel.getByRole("table", { name: "Image version history" });
    const versionRows = versionHistory.locator("tbody tr");
    await panel.getByText("Reading installed settings…").waitFor();
    assert.equal(await panel.locator("#pico-panel-title").textContent(), `Image ${deviceName}`);
    assert.equal(await panel.locator("#pico-identity").textContent(), target.uniqueId);
    assert.ok(await panel.locator("#pico-panel-loading").isVisible());
    assert.ok(await panel.locator("#pico-history").isHidden());
    assert.ok(await versionHistory.isHidden());
    assert.ok(await page.locator("#pico-form").isHidden());
    assert.ok(await panel.getByRole("button", { name: "Close imaging panel" }).isVisible());
    assert.ok(await page.locator("#pico-panel-title:focus").isVisible());
    completeInspection();
    await panel.getByText("Could not read installed settings").waitFor();
    await panel.getByText("No dashboard images yet.").waitFor();
    assert.ok(await panel.locator("#pico-panel-loading").isHidden());
    assert.ok(await page.locator("#pico-form").isHidden());
    await panel.getByRole("button", { name: "Retry" }).click();
    await page.getByRole("checkbox", { name: /Health check/ }).waitFor();
    const listBox = await page.locator(".pico-card").boundingBox();
    const box = await panel.boundingBox();
    assert.ok(listBox && box);
    assert.ok(Math.abs(box.y - listBox.y) < 2 && box.x >= listBox.x + listBox.width);
    assert.ok(box.x + box.width <= 1280);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(await deviceButton.getAttribute("aria-pressed"), "true");
    assert.ok(await page.locator("#pico-flash").isDisabled());
    await page.getByRole("checkbox", { name: /I²C raw logging/ }).check();
    await page.getByRole("checkbox", { name: /PWM fan control/ }).check();
    await page.getByRole("checkbox", { name: /MCP9808 temperature monitor/ }).check();
    assert.ok(await page.getByRole("checkbox", { name: /Health check/ }).isChecked());
    assert.ok(await page.getByRole("checkbox", { name: /^Wi-Fi/ }).isChecked());
    assert.equal(await page.locator("#pico-radio").inputValue(), catalog.defaultWifiTransport);
    for (const feature of catalog.features) await page.getByRole("checkbox", { name: feature.label }).check();
    assert.equal(await page.locator("#pico-features input:checked").count(), catalog.features.length);
    assert.ok(await page.locator("#pico-flash").isEnabled());
    for (const name of ["Temperature reading", "MCP9808 temperature monitor", "Rotary encoder", "WS2815 RGB strip"])
      await page.getByRole("checkbox", { name, exact: true }).uncheck();
    await page.getByRole("checkbox", { name: /^Wi-Fi/ }).uncheck();
    assert.ok(!(await page.getByRole("checkbox", { name: /Health check/ }).isChecked()));
    assert.ok(!(await page.getByRole("checkbox", { name: /I²C raw logging/ }).isChecked()));
    assert.ok(!(await page.getByRole("checkbox", { name: /PWM fan control/ }).isChecked()));
    const button = page.getByRole("checkbox", { name: "Momentary button" });
    assert.ok(!(await button.isChecked()));
    await button.check();
    assert.ok(await page.locator("#pico-flash").isDisabled());
    await page.locator("#pico-panel-status", { hasText: "Select an output for Momentary button" }).waitFor();
    await button.uncheck();
    const encoder = page.getByRole("checkbox", { name: "Rotary encoder" });
    await encoder.check();
    assert.ok(!(await page.getByRole("checkbox", { name: /^Wi-Fi/ }).isChecked()));
    assert.ok(await page.locator("#pico-flash").isEnabled());
    await encoder.uncheck();
    const strip = page.getByRole("checkbox", { name: "WS2815 RGB strip" });
    await strip.check();
    await button.check();
    assert.ok(!(await page.getByRole("checkbox", { name: /^Wi-Fi/ }).isChecked()));
    assert.ok(await page.locator("#pico-flash").isEnabled());
    await strip.uncheck();
    assert.ok(!(await button.isChecked()));
    await page.getByRole("checkbox", { name: /Temperature reading/ }).check();
    page.once("dialog", (dialog) => {
      void dialog.dismiss();
    });
    await page.locator("#pico-flash").click();
    assert.equal(flashes, 0);
    page.once("dialog", (dialog) => {
      assert.match(dialog.message(), /Flash Bedroom fan controller \(5303284720e42a9c\)/);
      assert.match(dialog.message(), /erases every file/);
      void dialog.accept();
    });
    await page.locator("#pico-flash").click();
    await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
    assert.deepEqual(selected, ["temperature"]);
    assert.equal(flashes, 1);
    assert.ok(await page.getByRole("checkbox", { name: /Temperature reading/ }).isDisabled());
    await page.locator("#pico-close").click();
    await deviceButton.click();
    await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
    assert.equal(flashes, 1);
    events = [
      {
        type: "check",
        check: { feature: "temperature", status: "passed", message: "Started", evidence: { bootId: "a".repeat(32) } },
      },
      { type: "result", status: "passed", message: "The Pico started with all selected software" },
    ];
    finish();
    await page.locator("#pico-run-status.success").waitFor();
    assert.match((await page.locator("#pico-checks").textContent()) ?? "", /Temperature reading · installed/);
    assert.ok(await versionRows.first().getByRole("cell", { name: "Temperature reading", exact: true }).isVisible());
    assert.ok(await versionRows.first().getByRole("cell", { name: "Installed", exact: true }).isVisible());
    await page.screenshot({ path: join(screenshotDirectory, "imaging-temperature-desktop.png"), fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".page-status #notice").waitFor();
    const mobileBox = await panel.boundingBox();
    const mobileListBox = await page.locator(".pico-card").boundingBox();
    assert.ok(mobileBox && mobileListBox && mobileBox.x >= 0 && mobileBox.x + mobileBox.width <= 390);
    assert.ok(mobileBox.y >= mobileListBox.y + mobileListBox.height);
    assert.ok(await page.locator("#pico-close").isVisible());
    await page.screenshot({ path: join(screenshotDirectory, "imaging-temperature-mobile.png"), fullPage: false });
    await page.keyboard.press("Escape");
    assert.ok(await panel.isHidden());
    assert.equal(await page.locator(".pico-target:focus").getAttribute("data-target-id"), target.id);
    assert.equal(await deviceButton.getAttribute("aria-pressed"), "false");
    await deviceButton.click();
    await page.locator("#pico-run-status.success").waitFor();
    await page.getByRole("checkbox", { name: /Temperature reading/ }).uncheck();
    await page.getByRole("checkbox", { name: /PWM fan control/ }).check();
    await page.getByRole("checkbox", { name: /MCP9808 temperature monitor/ }).check();
    assert.ok(await page.getByRole("checkbox", { name: /Health check/ }).isChecked());
    assert.ok(await page.getByRole("checkbox", { name: /^Wi-Fi/ }).isChecked());
    await page.locator("#pico-ssid").fill("test-network");
    await page.locator("#pico-password").fill("private-fixture");
    page.once("dialog", (dialog) => {
      void dialog.accept();
    });
    await page.locator("#pico-flash").click();
    await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
    assert.deepEqual(selected, ["health", "wifi", "fan", "mcp9808"]);
    events = [
      ...selected.map((feature) => ({
        type: "check",
        check: { feature, status: "passed", message: "Started", evidence: { bootId: "b".repeat(32) } },
      })),
      { type: "result", status: "passed", message: "The Pico started with all selected software" },
    ];
    finish();
    await page.locator("#pico-run-status.success").waitFor();
    const result = page.getByRole("region", { name: "Installation results" });
    assert.match((await result.textContent()) ?? "", /MCP9808 temperature monitor · installed/);
    await result.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshotDirectory, "imaging-mcp9808-mobile.png"), fullPage: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await result.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshotDirectory, "imaging-mcp9808-desktop.png"), fullPage: false });
    await page.locator("#pico-close").click();
    installed.features = ["wifi", "temperature"];
    await deviceButton.click();
    await page.getByRole("checkbox", { name: /Use saved Wi-Fi settings/ }).waitFor();
    assert.ok(await page.getByRole("checkbox", { name: /^Wi-Fi/ }).isChecked());
    assert.ok(await page.getByRole("checkbox", { name: /Temperature reading/ }).isChecked());
    assert.ok(!(await page.getByRole("checkbox", { name: /PWM fan control/ }).isChecked()));
    assert.ok(await page.locator("#pico-use-saved").isChecked());
    assert.ok(await page.locator("#pico-wifi-fields").isHidden());
    assert.equal(await page.locator("#pico-password").inputValue(), "");
    assert.equal(await page.locator("#pico-ssid").inputValue(), "test-network");
    await page.locator("#pico-use-saved").uncheck();
    assert.ok(await page.locator("#pico-wifi-fields").isVisible());
    await page.locator("#pico-ssid").fill("different-network");
    await page.locator("#pico-password").fill("replacement-fixture");
    await page.locator("#pico-use-saved").check();
    await page.screenshot({ path: join(screenshotDirectory, "imaging-saved-wifi-desktop.png"), fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(screenshotDirectory, "imaging-saved-wifi-mobile.png"), fullPage: false });
    page.once("dialog", (dialog) => {
      void dialog.accept();
    });
    await page.locator("#pico-flash").click();
    await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
    assert.deepEqual(selected, ["wifi", "temperature"]);
    assert.deepEqual(selectedWifi, { ssid: "test-network", password: null, transport: catalog.defaultWifiTransport });
    events = [{ type: "result", status: "failed", message: "Fixture stopped" }];
    finish();
    await page.locator("#pico-run-status.pico-error").waitFor();
    assert.equal(await versionRows.count(), 3);
    assert.ok(
      await versionRows.first().getByRole("cell", { name: "Wi-Fi, Temperature reading", exact: true }).isVisible(),
    );
    assert.ok(await versionRows.first().getByRole("cell", { name: "Failed", exact: true }).isVisible());
    assert.ok(
      await versionRows
        .nth(1)
        .getByRole("cell", { name: /PWM fan control/ })
        .isVisible(),
    );
    await page.getByRole("tab", { name: /^Devices/ }).click();
    assert.ok(await page.locator("#usb-picos").isHidden());
    await page.getByRole("tab", { name: "Imaging" }).click();
    assert.ok(await page.locator("#usb-picos").isVisible());
    await page.reload();
    await deviceButton.waitFor();
    assert.equal(await page.getByRole("tab", { name: "Imaging" }).getAttribute("aria-selected"), "true");
    await deviceButton.click();
    await page.setViewportSize({ width: 320, height: 844 });
    const renamed = "upstairs".repeat(10);
    store.update(deviceId, { name: renamed });
    await page.getByRole("button", { name: "Refresh USB" }).click();
    const renamedButton = page.getByRole("button", { name: `${renamed} USB · MicroPython`, exact: true });
    await renamedButton.waitFor();
    assert.equal(await renamedButton.getAttribute("aria-pressed"), "true");
    assert.equal(await panel.locator("#pico-panel-title").textContent(), `Image ${renamed}`);
    assert.equal(await panel.locator("#pico-identity").textContent(), target.uniqueId);
    assert.equal(
      await page.evaluate(`(() => {
        const title = document.getElementById("pico-panel-title");
        return title.scrollWidth <= title.clientWidth && document.documentElement.scrollWidth <= innerWidth;
      })()`),
      true,
    );
    await page.locator("#logout").click();
    await page.locator("#usb-picos").waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    store.close();
    accounts.close();
    clicks.close();
    organization.close();
  }
});
