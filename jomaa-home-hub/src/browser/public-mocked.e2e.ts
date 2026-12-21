import assert from "node:assert/strict";
import { test } from "node:test";
import { isFocused } from "./dom.js";
import { MockBrowser } from "./mock-browser.js";

test("Home menu toggles and Escape returns focus, and each page link navigates locally", async (t) => {
  const links = [
    { label: "Lights", path: "/lights", title: "Device Panel" },
    { label: "Devices", path: "/manage", title: "Devices" },
    { label: "Cameras", path: "/cameras", title: "Cameras" },
    { label: "Accounts", path: "/accounts", title: "Accounts" },
    { label: "Secrets", path: "/secrets", title: "Secrets" },
  ];
  const browser = await MockBrowser.open({
    path: "/home",
    viewport: { width: 390, height: 844 },
    modules: [
      {
        name: "Signed-out home",
        routes: [
          { path: "/api/session", respond: () => ({ status: 401, json: { error: "Signed out" } }) },
          { path: "/api/targets", respond: () => ({ status: 401, json: { error: "Signed out" } }) },
          { path: "/api/host", respond: () => ({ status: 403, json: { error: "Owner only" } }) },
        ],
      },
    ],
  });
  t.after(() => browser.close());
  const { page, origin } = browser;
  const menu = page.getByRole("button", { name: "Menu" });
  const hubNav = page.getByRole("navigation", { name: "Hub pages" });
  await menu.click();
  assert.equal(await menu.getAttribute("aria-expanded"), "true");
  await menu.click();
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
  await menu.click();
  await hubNav.getByRole("link", { name: "Devices" }).focus();
  await page.keyboard.press("Escape");
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
  assert.equal(await menu.evaluate(isFocused), true);

  const homeNav = page.getByRole("navigation", { name: "Home pages" });
  for (const link of links) {
    await homeNav.getByRole("link", { name: link.label, exact: true }).click();
    await page.waitForURL(origin + link.path);
    assert.ok((await page.title()).includes(link.title));
    if (link.path !== "/lights") {
      await page.locator("header").getByRole("link", { name: "Jomaa Home", exact: true }).click();
      await page.waitForURL(origin + "/home");
    } else await page.goBack();
  }
  assert.ok(await page.getByRole("heading", { name: "Server", exact: true }).isHidden());
});

test("Home shows host information supplied by its owner-only mock module", async (t) => {
  const browser = await MockBrowser.open({
    path: "/home",
    modules: [
      {
        name: "Host",
        routes: [
          {
            path: "/api/host",
            respond: () => ({
              json: {
                hostname: "fixture-home",
                addresses: [
                  { interface: "Ethernet", address: "192.0.2.11" },
                  { interface: "Tunnel", address: "198.51.100.8" },
                ],
              },
            }),
          },
        ],
      },
    ],
  });
  t.after(() => browser.close());
  const { page } = browser;
  await page.getByRole("heading", { name: "Server", exact: true }).waitFor();
  assert.equal(await page.locator("#host-name").textContent(), "fixture-home");
  assert.deepEqual(await page.locator("#host-addresses li").allTextContents(), [
    "192.0.2.11 Ethernet",
    "198.51.100.8 Tunnel",
  ]);
});
