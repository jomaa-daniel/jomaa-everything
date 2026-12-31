import assert from "node:assert/strict";
import { test } from "node:test";
import { MockBrowser } from "./mock-browser.js";
import { mockCameras, mockLights } from "./media-mocked.js";

test("Lights routes home and room selection, power, sliders and each color control through its mock gateway", async (t) => {
  const commands: { id: string; body: unknown }[] = [];
  const browser = await MockBrowser.open({
    path: "/lights",
    modules: [mockLights({ twoHomes: true, command: (id, body) => commands.push({ id, body }) })],
  });
  t.after(() => browser.close());
  const { page } = browser;
  page.setDefaultTimeout(5000);
  const view = page.locator("#target-title");
  await view.filter({ hasText: "Lounge" }).waitFor();
  const home = page.getByRole("combobox", { name: "Home" });
  await home.selectOption("workshop");
  await view.filter({ hasText: "Workshop lounge" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("node"), "workshop");
  await page.getByRole("button", { name: "Office", exact: true }).click();
  await view.filter({ hasText: "Office" }).waitFor();
  await page.locator("#device-dots .dot.on").waitFor();
  assert.equal(await page.getByRole("button", { name: "Office", exact: true }).getAttribute("aria-current"), "true");
  const send = async (action: () => Promise<void>, body: unknown) => {
    const [response] = await Promise.all([
      page.waitForResponse((value) => value.url().includes("/api/targets/desk/command")),
      action(),
    ]);
    assert.ok(response.ok());
    await page.locator("#power-toggle:not(.busy)").waitFor();
    assert.deepEqual(commands.at(-1), { id: "desk", body });
  };

  await page.locator("#status-toggle").click();
  assert.equal(await page.locator("#status-toggle").getAttribute("aria-expanded"), "true");
  await page.locator("#status-toggle").click();
  assert.equal(await page.locator("#status-toggle").getAttribute("aria-expanded"), "false");
  await send(() => page.locator("#power-toggle").click(), { on: false });
  assert.equal(await page.locator("#power-toggle").getAttribute("aria-checked"), "false");
  await send(() => page.getByRole("slider", { name: "Brightness", exact: true }).press("End"), {
    on: true,
    brightness: 100,
  });
  assert.equal(await page.locator("#brightness-value").textContent(), "100%");
  await send(() => page.getByRole("slider", { name: "Color temperature, warm to cool" }).press("Home"), {
    on: true,
    colorTemperaturePct: 0,
  });
  for (const [name, color] of [
    ["Red", "#ff0000"],
    ["Orange", "#ff8000"],
    ["Green", "#34c759"],
    ["Pink", "#ff2d92"],
  ] as const) {
    const swatch = page.getByRole("button", { name, exact: true });
    await send(() => swatch.click(), { on: true, color });
    assert.equal(await swatch.getAttribute("aria-pressed"), "true");
  }

  const dialog = page.getByRole("dialog", { name: "Custom color" });
  await page.getByRole("button", { name: "Edit custom color 1" }).click();
  await dialog.waitFor();
  const beforeCancel = commands.length;
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.ok(await dialog.isHidden());
  assert.equal(commands.length, beforeCancel);
  for (const [slot, color] of [
    [1, "#ff0000"],
    [2, "#ff8000"],
  ] as const) {
    await page.getByRole("button", { name: `Edit custom color ${slot}` }).click();
    await send(() => dialog.getByRole("button", { name: color, exact: true }).click(), { on: true, color });
    assert.ok(await dialog.isHidden());
  }

  await page.reload();
  await view.filter({ hasText: "Workshop lounge" }).waitFor();
  await page.getByRole("button", { name: "Office", exact: true }).click();
  await page.locator("#device-dots .dot.on").waitFor();
  await page.locator("#power-toggle:not(.busy)").waitFor();
  for (const [slot, color] of [
    [1, "#ff0000"],
    [2, "#ff8000"],
  ] as const) {
    await send(() => page.getByRole("button", { name: `Custom color ${slot}`, exact: true }).click(), {
      on: true,
      color,
    });
  }
  await page.setViewportSize({ width: 320, height: 640 });
  const custom = page.getByRole("button", { name: "Custom color 1", exact: true });
  await send(() => custom.click(), { on: true, color: "#ff0000" });
  assert.equal(await custom.getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "Edit custom color 1" }).click();
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("Lights recovers from a failed inventory and signs in through the supplied mock", async (t) => {
  let attempt = 0;
  let signedIn = false;
  let credentials: unknown;
  const gateway = mockLights();
  const inventory = gateway.routes.find(({ path }) => path === "/api/targets");
  assert.ok(inventory);
  const browser = await MockBrowser.open({
    path: "/lights",
    modules: [
      gateway,
      {
        name: "Lights restart",
        routes: [
          {
            path: "/api/targets",
            respond: (request) => {
              if (++attempt === 1) return { status: 503, json: { error: "Maintenance window" } };
              if (!signedIn) return { status: 401, json: { error: "Sign in" } };
              return inventory.respond(request);
            },
          },
          {
            method: "POST",
            path: "/api/login",
            respond: ({ body }) => {
              credentials = body;
              signedIn = true;
              return { json: {} };
            },
          },
        ],
      },
    ],
  });
  t.after(() => browser.close());
  const { page } = browser;
  await page.locator("#login-message", { hasText: "Maintenance window" }).waitFor();
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("button", { name: "Try again" }).waitFor({ state: "hidden" });
  await page.locator("#username").fill("guest");
  await page.locator("#password").fill("fixture password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.locator("#device-dots .dot.on").waitFor();
  assert.deepEqual(credentials, { username: "guest", password: "fixture password" });
  assert.equal(await page.locator("#password").inputValue(), "");
});

test("Cameras can refresh, page history, inspect snapshots, select cameras and sign out through mocks", async (t) => {
  let inventories = 0;
  let signedIn = true;
  let credentials: unknown;
  const browser = await MockBrowser.open({
    path: "/cameras",
    viewport: { width: 390, height: 844 },
    modules: [
      mockCameras({ refreshed: () => inventories++ }),
      {
        name: "Camera session",
        routes: [
          {
            path: "/api/secrets",
            respond: () => ({ json: { files: [], redeploy: { available: false } } }),
          },
          {
            path: "/api/session",
            respond: () =>
              signedIn
                ? { json: { owner: true, scopes: ["cameras"] } }
                : { status: 401, json: { error: "Sign in to view cameras." } },
          },
          {
            method: "POST",
            path: "/api/logout",
            respond: () => {
              signedIn = false;
              return { json: {} };
            },
          },
          {
            method: "POST",
            path: "/api/login",
            respond: ({ body }) => {
              credentials = body;
              signedIn = true;
              return { json: {} };
            },
          },
        ],
      },
    ],
  });
  t.after(() => browser.close());
  const { page } = browser;
  page.setDefaultTimeout(5000);
  await page.getByRole("button", { name: "Play 8s Dog recording" }).waitFor();
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  assert.equal(new URL(page.url()).hash, "#history-section");
  await page.getByRole("link", { name: "Live feeds", exact: true }).click();
  assert.equal(new URL(page.url()).hash, "#live-section");
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Snapshot" }).click();
  const snapshot = await popup;
  await snapshot.waitForURL("**/api/cameras/entry/snapshot.svg");
  await snapshot.locator("svg").waitFor();
  await snapshot.close();
  await page.getByRole("button", { name: "Older activity" }).click();
  await page.getByRole("heading", { name: "Past motion", exact: true }).waitFor();
  await page.getByRole("combobox", { name: "Show" }).selectOption("object");
  await page.getByText("No matching activity in this page.").waitFor();
  await page.getByRole("button", { name: "Back to latest" }).click();
  await page.getByRole("button", { name: "Play 8s Dog recording" }).click();
  await page
    .locator("#history-player")
    .getByRole("heading", { name: /^Dog ·/ })
    .waitFor();
  await page.getByRole("button", { name: "Close playback" }).click();
  assert.ok(await page.locator("#history-player").isHidden());
  await page.getByRole("combobox", { name: "Camera" }).selectOption("garden");
  await page.getByText("Connect this camera to see motion and recordings.").waitFor();
  assert.ok(await page.getByRole("button", { name: "Reconnect Garden" }).isDisabled());
  await page.getByRole("combobox", { name: "Camera" }).selectOption("entry");
  await page.getByRole("button", { name: "Play 8s Dog recording" }).waitFor();
  await page.locator(".recording-range summary").click();
  await page.getByLabel("Start time").fill("2099-01-01T00:00:00");
  await page.getByRole("button", { name: "View recording" }).click();
  await page.getByText("Choose a recording time in the past.").waitFor();
  await page.getByLabel("Start time").fill("2024-01-01T00:00:00");
  await page.getByLabel("Clip length (seconds)").fill("10");
  await page.getByRole("button", { name: "View recording" }).click();
  await page.getByRole("heading", { name: /^Recording ·/ }).waitFor();
  await page.getByRole("button", { name: "Close playback" }).click();
  const inventoryResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/cameras");
  await page.getByRole("button", { name: "Refresh" }).click();
  await inventoryResponse;
  assert.equal(inventories, 2);

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  assert.ok(await page.locator("#content").isHidden());
  await page.locator("#username").fill("viewer");
  await page.locator("#password").fill("fixture password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Play 8s Dog recording" }).waitFor();
  assert.deepEqual(credentials, { username: "viewer", password: "fixture password" });
  await page.getByRole("link", { name: "Open Secrets" }).click();
  await page.waitForURL("**/secrets");
  await page.getByRole("heading", { name: "Secrets", exact: true }).waitFor();
});
