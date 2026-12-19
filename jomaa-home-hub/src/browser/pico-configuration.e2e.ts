import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { configurationMock } from "./pico-configuration-mock.js";
import { MockBrowser } from "./mock-browser.js";

test("Full imaging page assigns pins, prevents conflicts and applies Wi-Fi and USB configurations", async () => {
  const browser = await chromium.launch({
    channel: process.env["PICO_TEST_BROWSER_CHANNEL"] ?? "chrome",
    headless: true,
  });
  const site = await MockBrowser.open({
    browser,
    modules: [configurationMock()],
    path: "/manage/imaging",
    viewport: { width: 1440, height: 1000 },
  });
  const { page } = site;
  page.setDefaultTimeout(8000);
  try {
    await page.getByRole("button", { name: /Office Pico/ }).click();
    await page.locator("#temperature-reading", { hasText: "23.25" }).waitFor();
    assert.equal(await page.locator(".pin-bank button").count(), 40);
    assert.ok(await page.getByRole("button", { name: "Pin 1, GP0, RADIO", exact: true }).isDisabled());
    await page.locator("#sensor-bus").selectOption("1");
    assert.equal(await page.locator("#sensor-sda").inputValue(), "2");
    await page.getByRole("button", { name: "Pin 14, GP10", exact: true }).click();
    assert.equal(await page.locator("#sensor-sda").inputValue(), "10");
    await page.locator("#signal").selectOption("scl");
    await page.getByRole("button", { name: "Pin 15, GP11", exact: true }).click();
    assert.equal(await page.locator("#sensor-scl").inputValue(), "11");
    await page.locator("#fan-pwm").selectOption("10");
    assert.ok(await page.locator("#save").isDisabled());
    assert.match((await page.locator("#wiring-error").textContent()) ?? "", /separate GPIO/);
    await page.locator("#fan-pwm").selectOption("22");
    await page.getByRole("button", { name: "Apply wiring", exact: true }).click();
    await page.locator("#apply-status", { hasText: "Revision 1 applied" }).waitFor();
    assert.equal(await page.locator("#sensor-sda").inputValue(), "10");
    const screenshotDirectory = process.env["PICO_SCREENSHOT_DIR"];
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/desktop.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
    if (screenshotDirectory) await page.screenshot({ path: `${screenshotDirectory}/mobile.png`, fullPage: true });
    await page.getByRole("button", { name: /Pico awaiting firmware/ }).click();
    await page.locator("#selection-status", { hasText: "Install the current imaging firmware" }).waitFor();
    assert.ok(await page.locator("#save").isDisabled());
    await page.getByRole("button", { name: /^USB Pico/ }).click();
    await page.getByLabel("Use saved Wi-Fi settings").waitFor();
    assert.ok(await page.getByLabel("Use saved Wi-Fi settings").isChecked());
    assert.equal(await page.locator("#radio").inputValue(), "native");
    await page.locator("#fan-pwm").selectOption("22");
    page.once("dialog", (dialog) => {
      assert.match(dialog.message(), /erases every file/);
      void dialog.accept();
    });
    await page.getByRole("button", { name: "Flash configuration" }).click();
    await page.locator("#apply-status", { hasText: "Image verified" }).waitFor();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.locator("#login-section").waitFor();
    assert.ok(await page.locator("#workspace").isHidden());
  } finally {
    await site.close();
    await browser.close();
  }
});
