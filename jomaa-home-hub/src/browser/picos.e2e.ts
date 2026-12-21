import { settings as hubSettings } from "../settings.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { Accounts } from "../accounts.js";
import { Clicks } from "../clicks.js";
import { hubApi } from "../hub-api.js";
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
  const catalog = await new ImageCommand(settings).catalog();
  const target = {
    id: "runtime-fixture",
    name: "Jerry USB Pico",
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
      for (const check of [
        {
          feature: "health",
          status: "passed",
          message: "Reported",
          evidence: { deviceId: "pico-fan", bootId: "a".repeat(16), reports: 3 },
        },
        {
          feature: "wifi",
          status: "passed",
          message: "Connected",
          evidence: { transport: request.wifi?.transport, ip: "192.0.2.1" },
        },
        {
          feature: "ota",
          status: "passed",
          message: "Ready",
          evidence: { installId: "a".repeat(32), bootId: "a".repeat(16) },
        },
      ])
        emit({ type: "check", check });
      for (const event of events) emit(event);
      installed = {
        features: request.features,
        wifi: request.wifi && { ssid: request.wifi.ssid, transport: request.wifi.transport },
      };
    },
  };
  const store = new HealthStore(":memory:");
  const accounts = new Accounts(":memory:", hubSettings.accounts);
  const clicks = new Clicks(":memory:");
  const organization = new Organization(":memory:");
  const password = "pico browser owner password";
  store.enroll({ id: "existing-health", name: "Existing device" });
  const runs = new PicoRuns(imager, settings, null);
  const origin = await serve(
    hubApi({
      hub: new Hub(),
      matter: matter,
      password: password,
      accounts: accounts,
      log: silentLog,
      prefetch: { clicks: clicks, settings: hubSettings.prefetch },
      tailscale: null,
      health: { store: store, i2c: hubSettings.i2c, page: hubSettings.health },
      layoutPath: null,
      organization: organization,
      secrets: null,
      picos: runs,
    }).handle,
  );
  const browser = await chromium.launch({
    channel: process.env["PICO_TEST_BROWSER_CHANNEL"] ?? "chrome",
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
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
    await page.getByRole("button", { name: /Jerry USB Pico/ }).waitFor();
    await page.getByRole("button", { name: /Jerry USB Pico/ }).click();
    const panel = page.locator("#pico-panel");
    const versionHistory = panel.getByRole("table", { name: "Image version history" });
    const versionRows = versionHistory.locator("tbody tr");
    await panel.getByText("Reading installed settings…").waitFor();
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
    await page.getByRole("checkbox", { name: /Temperature reading/ }).waitFor();
    assert.equal(await page.getByRole("checkbox", { name: /Health check|^Wi-Fi|Over-the-air/ }).count(), 0);
    const listBox = await page.locator(".pico-card").boundingBox();
    const box = await panel.boundingBox();
    assert.ok(listBox && box);
    assert.ok(Math.abs(box.y - listBox.y) < 2 && box.x >= listBox.x + listBox.width);
    assert.ok(box.x + box.width <= 1280);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(await page.getByRole("button", { name: /Jerry USB Pico/ }).getAttribute("aria-pressed"), "true");
    assert.ok(await page.locator("#pico-flash").isDisabled());
    await page.getByRole("checkbox", { name: /I²C raw logging/ }).check();
    await page.getByRole("checkbox", { name: /PWM fan control/ }).check();
    assert.equal(await page.locator("#pico-radio").inputValue(), catalog.defaultWifiTransport);
    await page.getByRole("checkbox", { name: /I²C raw logging/ }).uncheck();
    await page.getByRole("checkbox", { name: /PWM fan control/ }).uncheck();
    assert.ok(await page.locator("#pico-flash").isDisabled());
    await page.locator("#pico-ssid").fill("test-network");
    await page.locator("#pico-password").fill("private-fixture");
    await page.getByRole("checkbox", { name: /Temperature reading/ }).check();
    page.once("dialog", (dialog) => {
      void dialog.dismiss();
    });
    await page.locator("#pico-flash").click();
    assert.equal(flashes, 0);
    page.once("dialog", (dialog) => {
      assert.match(dialog.message(), /erases every file/);
      void dialog.accept();
    });
    await page.locator("#pico-flash").click();
    await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
    assert.deepEqual(selected, ["health", "wifi", "temperature", "ota"]);
    assert.equal(flashes, 1);
    assert.ok(await page.getByRole("checkbox", { name: /Temperature reading/ }).isDisabled());
    await page.locator("#pico-close").click();
    await page.getByRole("button", { name: /Jerry USB Pico/ }).click();
    await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
    assert.equal(flashes, 1);
    events = [
      {
        type: "check",
        check: { feature: "temperature", status: "passed", message: "Observed Celsius", evidence: { celsius: 24.5 } },
      },
      { type: "result", status: "passed", message: "Startup and selected functionality verified" },
    ];
    finish();
    await page.locator("#pico-run-status.success").waitFor();
    assert.match((await page.locator("#pico-checks").textContent()) ?? "", /24.5/);
    assert.ok(
      await versionRows
        .first()
        .getByRole("cell", { name: /Temperature reading/ })
        .isVisible(),
    );
    assert.ok(await versionRows.first().getByRole("cell", { name: "Verified", exact: true }).isVisible());
    await page.screenshot({ path: "/tmp/jomaa-picos-desktop.png", fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".page-status #notice").waitFor();
    const mobileBox = await panel.boundingBox();
    const mobileListBox = await page.locator(".pico-card").boundingBox();
    assert.ok(mobileBox && mobileListBox && mobileBox.x >= 0 && mobileBox.x + mobileBox.width <= 390);
    assert.ok(mobileBox.y >= mobileListBox.y + mobileListBox.height);
    assert.ok(await page.locator("#pico-close").isVisible());
    await page.screenshot({ path: "/tmp/jomaa-picos-mobile.png", fullPage: false });
    await page.keyboard.press("Escape");
    assert.ok(await panel.isHidden());
    assert.equal(await page.locator(".pico-target:focus").getAttribute("data-target-id"), target.id);
    assert.equal(await page.getByRole("button", { name: /Jerry USB Pico/ }).getAttribute("aria-pressed"), "false");
    await page.getByRole("button", { name: /Jerry USB Pico/ }).click();
    await page.locator("#pico-run-status.success").waitFor();
    await page.getByRole("checkbox", { name: /Temperature reading/ }).uncheck();
    await page.getByRole("checkbox", { name: /PWM fan control/ }).check();
    await page.locator("#pico-use-saved").uncheck();
    await page.locator("#pico-ssid").fill("test-network");
    await page.locator("#pico-password").fill("private-fixture");
    page.once("dialog", (dialog) => {
      void dialog.accept();
    });
    await page.locator("#pico-flash").click();
    await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
    assert.deepEqual(selected, ["health", "wifi", "fan", "ota"]);
    events = [
      {
        type: "check",
        check: {
          feature: "health",
          status: "passed",
          message: "Persisted",
          evidence: { deviceId: "pico-fan", bootId: "a".repeat(16), reports: 3 },
        },
      },
      {
        type: "check",
        check: {
          feature: "wifi",
          status: "passed",
          message: "Connected",
          evidence: { transport: catalog.defaultWifiTransport, ip: "192.0.2.1" },
        },
      },
      {
        type: "check",
        check: {
          feature: "fan",
          status: "passed",
          message: "PWM acknowledged",
          evidence: {
            deviceId: "pico-fan",
            bootId: "a".repeat(16),
            gpio: 15,
            frequencyHz: 25000,
            percentCurrent: 50,
            appliedRevision: 3,
          },
        },
      },
      { type: "result", status: "passed", message: "Fan image verified" },
    ];
    finish();
    await page.locator("#pico-run-status.success").waitFor();
    assert.match((await page.locator("#pico-checks").textContent()) ?? "", /GP15 · 25000 Hz · 50% PWM · revision 3/);
    await page.screenshot({ path: "/tmp/jomaa-fan-mobile.png", fullPage: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: "/tmp/jomaa-fan-desktop.png", fullPage: false });
    await page.locator("#pico-close").click();
    installed.features = ["wifi", "temperature"];
    await page.getByRole("button", { name: /Jerry USB Pico/ }).click();
    await page.getByRole("checkbox", { name: /Use saved Wi-Fi settings/ }).waitFor();
    assert.equal(await page.getByRole("checkbox", { name: /^Wi-Fi|Over-the-air/ }).count(), 0);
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
    await page.screenshot({ path: "/tmp/jomaa-pico-saved-wifi-desktop.png", fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: "/tmp/jomaa-pico-saved-wifi-mobile.png", fullPage: false });
    page.once("dialog", (dialog) => {
      void dialog.accept();
    });
    await page.locator("#pico-flash").click();
    await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
    assert.deepEqual(selected, ["health", "wifi", "temperature", "ota"]);
    assert.deepEqual(selectedWifi, { ssid: "test-network", password: null, transport: catalog.defaultWifiTransport });
    events = [{ type: "result", status: "failed", message: "Fixture stopped" }];
    finish();
    await page.locator("#pico-run-status.pico-error").waitFor();
    assert.equal(await versionRows.count(), 3);
    assert.ok(
      await versionRows
        .first()
        .getByRole("cell", { name: /Wi-Fi, Temperature reading/ })
        .isVisible(),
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
    await page.getByRole("button", { name: /Jerry USB Pico/ }).waitFor();
    assert.equal(await page.getByRole("tab", { name: "Imaging" }).getAttribute("aria-selected"), "true");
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
