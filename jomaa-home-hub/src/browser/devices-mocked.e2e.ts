import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { createDeviceMocks, reporterName } from "./device-mock-modules.js";
import { MockBrowser, type MockModule } from "./mock-browser.js";
import { createPicoUsbMock, usbTarget } from "./pico-mock-module.js";

const office = { id: "office", name: "Office" };

async function open(t: TestContext, modules: readonly MockModule[], path = "/manage") {
  const browser = await MockBrowser.open({
    modules: [createPicoUsbMock({ attached: false }).module, ...modules],
    path,
  });
  t.after(() => browser.close());
  const page = browser.page;
  await page.locator("#assignment-rows tr").first().waitFor();
  return page;
}

function confirm(page: Page, answer: "accept" | "dismiss", message: RegExp) {
  return new Promise<void>((resolve, reject) => {
    page.once("dialog", (dialog) => {
      dialog[answer]()
        .then(() => {
          assert.match(dialog.message(), message);
          resolve();
        })
        .catch(reject);
    });
  });
}

test("the empty-group shortcut opens the group form, and group actions persist only after confirmation", async (t) => {
  const fixtures = createDeviceMocks();
  const page = await open(t, fixtures.modules);
  await page
    .locator("#assignment-rows tr", { hasText: reporterName })
    .getByText("Health reporter", { exact: true })
    .last()
    .click();
  await page.locator("#selected-name", { hasText: reporterName }).waitFor();
  await page.getByRole("button", { name: "+ Create a group", exact: true }).click();
  assert.equal(await page.locator("#groups-tab").getAttribute("aria-selected"), "true");
  await page.locator("#group-name:focus").waitFor();
  await page.locator("#group-name").fill("Workshop");
  await page.getByRole("button", { name: "+ Add group", exact: true }).click();
  await page.getByRole("button", { name: "Rename group Workshop", exact: true }).click();
  await page.getByRole("textbox", { name: "Rename group Workshop", exact: true }).fill("Discarded draft");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Rename group Workshop", exact: true }).click();
  const groupName = page.getByRole("textbox", { name: "Rename group Workshop", exact: true });
  assert.equal(await groupName.inputValue(), "Workshop");
  await groupName.fill("Workbench");
  await page.getByRole("button", { name: "Save group Workshop", exact: true }).click();
  const deleteGroup = page.getByRole("button", { name: "Delete group Workbench", exact: true });
  await Promise.all([confirm(page, "dismiss", /removed from Lights/), deleteGroup.click()]);
  assert.ok(await deleteGroup.isVisible());
  assert.equal(fixtures.actions.length, 2);
  await Promise.all([confirm(page, "accept", /removed from Lights/), deleteGroup.click()]);
  await page.locator("#groups-empty").waitFor();
  assert.deepEqual(fixtures.actions, [
    { action: "group.create", name: "Workshop" },
    { action: "group.rename", id: "workshop", name: "Workbench" },
    { action: "group.delete", id: "workshop" },
  ]);
});

test("type Save and Cancel controls keep or discard the current category draft", async (t) => {
  const fixtures = createDeviceMocks();
  const page = await open(t, fixtures.modules);
  await page.locator("#types-tab").click();
  await page.locator("#type-name").fill("Fixture category");
  await page.getByRole("button", { name: "+ Add type", exact: true }).click();
  const rename = page.getByRole("button", { name: "Rename type Fixture category", exact: true });
  const draft = page.getByRole("textbox", { name: "Rename type Fixture category", exact: true });
  await rename.click();
  await draft.fill("Discarded category");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await rename.click();
  assert.equal(await draft.inputValue(), "Fixture category");
  await draft.fill("Renamed category");
  await page.getByRole("button", { name: "Save type Fixture category", exact: true }).click();
  const deleteType = page.getByRole("button", { name: "Delete type Renamed category", exact: true });
  await Promise.all([confirm(page, "accept", /lose this type assignment/), deleteType.click()]);
  await page.locator("#types-empty").waitFor();
  assert.deepEqual(fixtures.actions, [
    { action: "type.create", name: "Fixture category" },
    { action: "type.rename", id: "fixture-category", name: "Renamed category" },
    { action: "type.delete", id: "fixture-category" },
  ]);
});

test("Matter scan can fail, rescan, return from the pairing form, and register a discovered device", async (t) => {
  let allowRegistration!: () => void;
  const registration = new Promise<void>((resolve) => {
    allowRegistration = resolve;
  });
  t.after(() => {
    allowRegistration();
  });
  const fixtures = createDeviceMocks({ beforeRegister: () => registration });
  let scans = 0;
  const discovery: MockModule = {
    name: "Matter discovery fixtures",
    routes: [
      {
        path: "/api/matter/discover",
        method: "GET",
        respond: () => {
          if (++scans === 1) return { status: 503, json: { error: "Discovery fixture is unavailable" } };
          return {
            json: {
              devices: [
                {
                  deviceName: "Fixture ready",
                  instanceName: "fixture-dimmer-1",
                  addresses: ["192.0.2.7"],
                  commissioningMode: 1,
                },
                {
                  deviceName: "Fixture disabled",
                  instanceName: "fixture-dimmer-2",
                  addresses: ["192.0.2.8"],
                  commissioningMode: 0,
                },
              ],
            },
          };
        },
      },
    ],
  };
  const page = await open(t, [...fixtures.modules, discovery]);
  const row = (name: string) => page.locator("#scan-results li", { hasText: name });
  const pair = row("Fixture ready").getByRole("button", { name: "Pair and register", exact: true });
  await page.getByRole("button", { name: "Add device", exact: true }).click();
  await page.locator("#scan-error", { hasText: "Discovery fixture is unavailable" }).waitFor();
  await page.getByRole("button", { name: "Scan again", exact: true }).click();
  await row("Fixture ready").waitFor();
  assert.ok(await row("Fixture disabled").getByRole("button", { name: "Pair and register" }).isDisabled());
  await pair.click();
  await page.locator("#matter-code").fill("discarded-fixture-code");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await pair.click();
  assert.equal(await page.locator("#matter-code").inputValue(), "");
  await page.locator("#matter-code").fill("invalid-fixture-code");
  await page.locator("#matter-register").click();
  await page.locator("#matter-pair-error", { hasText: "Fixture code rejected" }).waitFor();
  await page.locator("#matter-code").fill("fixture-pairing-code");
  await page.locator("#matter-register").click();
  await page.locator("#matter-pair-progress", { hasText: "Pairing and registering" }).waitFor();
  assert.ok(await page.locator("#matter-register").isDisabled());
  assert.ok(await page.locator("#back-to-discovery").isDisabled());
  assert.ok(await page.locator("#matter-code").isDisabled());
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#matter-pair-dialog").isVisible());
  allowRegistration();
  await page.locator("#notice", { hasText: "Matter device registered." }).waitFor();
  await page.locator("#selected-name", { hasText: "Reading lamp" }).waitFor();
  assert.ok(await page.locator("#matter-pair-dialog").isHidden());
  assert.ok(scans >= 3);
  assert.deepEqual(fixtures.actions, [
    { code: "invalid-fixture-code", instanceName: "fixture-dimmer-1" },
    { code: "fixture-pairing-code", instanceName: "fixture-dimmer-1" },
  ]);
});

test("the health-only Matter editor saves and clears its group through the Matter module", async (t) => {
  const fixtures = createDeviceMocks({ groups: [office] });
  const healthOnly: MockModule = {
    name: "device-only session",
    routes: [
      {
        path: "/api/session",
        method: "GET",
        respond: () => ({ json: { owner: false, scopes: ["devices"] } }),
      },
    ],
  };
  const page = await open(t, [...fixtures.modules, healthOnly]);
  assert.ok(await page.locator("#groups-tab").isHidden());
  await page.getByRole("button", { name: "Edit Desk dimmer", exact: true }).click();
  await page.locator("#matter-group").selectOption(office.id);
  await page.locator("#save-matter-group").click();
  await page.locator("#notice", { hasText: "Matter device group saved." }).waitFor();
  const groupCell = page
    .locator("#assignment-rows tr", { hasText: "Desk dimmer" })
    .getByRole("cell", { name: "Office", exact: true });
  await groupCell.waitFor();
  await page.locator("#matter-group").selectOption("");
  await page.locator("#save-matter-group").click();
  await groupCell.waitFor({ state: "hidden" });
  assert.deepEqual(fixtures.actions, [{ groupId: "office" }, { groupId: null }]);
});

test("discovery can close or open enrollment, which can cancel or issue a mock credential", async (t) => {
  const fixtures = createDeviceMocks();
  const emptyDiscovery: MockModule = {
    name: "no local Matter advertisements",
    routes: [{ path: "/api/matter/discover", method: "GET", respond: () => ({ json: { devices: [] } }) }],
  };
  const page = await open(t, [...fixtures.modules, emptyDiscovery]);
  const add = page.getByRole("button", { name: "Add device", exact: true });
  const manualEnroll = page.getByRole("button", { name: "Create device credential", exact: true });
  await add.click();
  await page.locator("#close-discover").click();
  assert.ok(await page.locator("#discover-dialog").isHidden());
  await add.click();
  await manualEnroll.click();
  await page.locator("#cancel-enroll").click();
  assert.ok(await page.locator("#enroll-dialog").isHidden());
  assert.equal(fixtures.actions.length, 0);
  await add.click();
  await manualEnroll.click();
  await page.locator("#enroll-name").fill("Basement reporter");
  await page.locator("#enroll-id").fill("basement-fixture");
  await page.locator("#enroll-interval").fill("90");
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/devices/enroll*", async (route) => {
    await waiting;
    await route.fallback();
  });
  const create = page.getByRole("button", { name: "Create credential", exact: true });
  try {
    await create.click();
    assert.ok(await create.isDisabled());
    for (const field of ["enroll-name", "enroll-id", "enroll-interval", "cancel-enroll"])
      assert.ok(await page.locator("#" + field).isDisabled());
    await page.keyboard.press("Escape");
    assert.ok(await page.locator("#enroll-dialog").isVisible());
    await page.evaluate('document.getElementById("enroll-form").requestSubmit()');
  } finally {
    release();
  }
  await page.locator("#credential-dialog").waitFor();
  assert.equal(await page.locator("#credential-value").inputValue(), "fixture-issued-credential");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download credential", exact: true }).click(),
  ]);
  assert.equal(download.suggestedFilename(), "basement-fixture-credential.json");
  await page.locator("#close-credential").click();
  await page.locator("#selected-name", { hasText: "Basement reporter" }).waitFor();
  await page.waitForFunction(
    (element) => (element as unknown as { value: string }).value === "",
    await page.locator("#credential-value").elementHandle(),
  );
  assert.deepEqual(fixtures.actions, [{ id: "basement-fixture", name: "Basement reporter", intervalSeconds: 90 }]);
  await page.locator("#device-settings > summary").click();
  await Promise.all([confirm(page, "dismiss", /Replace this credential/), page.locator("#rotate").click()]);
  await Promise.all([confirm(page, "dismiss", /Revoke this device/), page.locator("#revoke").click()]);
  assert.ok(await page.locator("#credential-dialog").isHidden());
  assert.ok(await page.locator("#revoke").isEnabled());
});

test("loading older I²C captures pauses the live stream and exposes compressed fixture data", async (t) => {
  const fixtures = createDeviceMocks();
  const page = await open(t, fixtures.modules);
  await page.getByRole("button", { name: `Edit ${reporterName}`, exact: true }).click();
  await page.locator("#i2c-section > summary").click();
  await page.locator("#i2c-live code", { hasText: "D0 01" }).waitFor();
  await page.getByRole("button", { name: "Load older captures", exact: true }).click();
  const resume = page.getByRole("button", { name: "Resume", exact: true });
  await resume.waitFor();
  await page.locator("#i2c-live code", { hasText: "00 00" }).waitFor();
  await page.getByText("Stored data", { exact: true }).click();
  await page.getByText("zero:2", { exact: true }).waitFor();
  assert.ok(await page.locator("#i2c-more").isHidden());
  await resume.click();
  await page.getByRole("button", { name: "Pause", exact: true }).waitFor();
  await page.getByRole("button", { name: "Load older captures", exact: true }).waitFor();
  assert.equal(await page.getByText("zero:2", { exact: true }).count(), 0);
});

test("changing homes reloads Devices and routes inventory to the selected installation", async (t) => {
  const fixtures = createDeviceMocks();
  const routed: string[] = [];
  const homes: MockModule = {
    name: "multiple fixture homes",
    routes: [
      {
        path: "/api/nodes",
        method: "GET",
        respond: () => ({
          json: {
            owner: true,
            nodes: [
              { id: "first-fixture", name: "Fixture Home", scopes: ["manage", "devices"] },
              { id: "second-fixture", name: "Fixture Workshop", scopes: ["manage", "devices"] },
            ],
            routing: {},
          },
        }),
      },
      {
        path: "/api/manage",
        method: "GET",
        respond: ({ url }) => {
          routed.push(url.searchParams.get("node") ?? "");
          return { json: { devices: [], groups: [], types: [] } };
        },
      },
      {
        path: "/api/host",
        method: "GET",
        respond: () => ({ json: { hostname: "fixture-home", addresses: [] } }),
      },
    ],
  };
  const page = await open(t, [...fixtures.modules, homes]);
  const home = page.getByRole("combobox", { name: "Home", exact: true });
  await home.selectOption("second-fixture");
  await page.waitForURL((url) => url.searchParams.get("node") === "second-fixture");
  await page.locator("#assignment-rows tr").first().waitFor();
  assert.equal(await home.inputValue(), "second-fixture");
  assert.deepEqual(routed, ["first-fixture", "second-fixture"]);
  await page.getByRole("link", { name: /Jomaa Home/ }).click();
  await page.waitForURL((url) => url.pathname === "/home");
  await page.locator("#host-name", { hasText: "fixture-home" }).waitFor();
});

test("USB refresh discovers newly attached boards, and explicit Wi-Fi choices reach the imaging module", async (t) => {
  const fixtures = createDeviceMocks();
  const usb = createPicoUsbMock({ attached: false });
  const page = await open(t, [...fixtures.modules, usb.module]);
  await page.getByRole("tab", { name: "Imaging", exact: true }).click();
  await page.locator("#pico-inventory-status", { hasText: "No USB Picos" }).waitFor();
  usb.connect();
  await page.getByRole("button", { name: "Refresh USB", exact: true }).click();
  await page.getByRole("button", { name: /USB Pico without mount access/ }).click();
  await page.locator("#pico-panel-status", { hasText: "cannot access the USB volume" }).waitFor();
  assert.ok(await page.locator("#pico-form").isHidden());
  await page.getByRole("button", { name: "Close imaging panel", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(usbTarget.name) }).click();
  await page.getByRole("checkbox", { name: /Use saved Wi-Fi settings/ }).uncheck();
  await page.getByLabel("Radio", { exact: true }).selectOption({ label: "Native Pico W" });
  await page.getByLabel("Network name", { exact: true }).fill("Fixture network");
  await page.getByLabel("Network password", { exact: true }).fill("fixture-password");
  const flash = page.getByRole("button", { name: "Flash image", exact: true });
  await Promise.all([confirm(page, "dismiss", /erases every file/), flash.click()]);
  assert.equal(usb.flashes.length, 0);
  await Promise.all([confirm(page, "accept", /erases every file/), flash.click()]);
  await page.locator("#pico-run-status", { hasText: "Imaging in progress" }).waitFor();
  assert.deepEqual(usb.flashes, [
    {
      features: ["wifi", "health"],
      wifi: { ssid: "Fixture network", password: "fixture-password", transport: "native" },
    },
  ]);
  usb.complete();
  await page.getByText("The Pico started with all selected software", { exact: false }).waitFor();
  assert.ok(await page.getByRole("cell", { name: "Installed", exact: true }).isVisible());
  await page.getByRole("tab", { name: /^Devices/ }).click();
  assert.ok(await page.locator("#devices-panel").isVisible());
  assert.ok(await page.locator("#imaging-panel").isHidden());
});
