import assert from "node:assert/strict";
import { test } from "node:test";
import { openFixture, usbTarget, wifiId } from "./pico-backend-fixture.js";

test("Browser saves USB wiring through the real backend and preserves installed features and files", async (t) => {
  const fixture = await openFixture(t, { width: 1440, height: 1000 }, true);
  const { page, usb, origin } = fixture;
  await page.getByLabel("Pico", { exact: true }).selectOption(`usb:${usbTarget.id}`);
  await page.locator("#sensor-fields").waitFor();
  assert.ok(await page.locator("#fan-fields").isHidden());
  assert.match((await page.locator("#fan-status").textContent()) ?? "", /Not imaged/);
  const originalFiles = usb.files.savedFiles();
  const originalFeatures = usb.files.image.features;
  await page.locator("#sensor-sda").selectOption("8");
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
    assert.ok(await page.locator("#pico-select").isDisabled());
    const concurrent = await page.request.put(origin + `/api/picos/${usbTarget.id}/configuration`, {
      data: usb.files.connections.wiring,
    });
    assert.equal(concurrent.status(), 409);
    assert.equal(usb.configureCalls, 1);
  } finally {
    held.release();
  }
  assert.equal((await savedResponse).status(), 200);
  await page.locator("#apply-status", { hasText: "Connections saved on the Pico" }).waitFor();
  assert.equal(usb.files.connections.wiring.sensor.sda, 8);
  assert.equal(usb.moduleRestarts, 1);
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
  await page.goto("about:blank");
  fixture.restartBackend();
  await page.goto(origin + "/manage/imaging");
  await page.getByLabel("Pico", { exact: true }).selectOption(`usb:${usbTarget.id}`);
  await page.locator("#sensor-fields").waitFor();
  assert.equal(await page.locator("#sensor-sda").inputValue(), "8");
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
  await page.getByLabel("Pico", { exact: true }).selectOption(`wifi:${wifiId}`);
  await page.locator("#sensor-fields").waitFor();
  assert.match((await page.locator("#fan-status").textContent()) ?? "", /Not configured/);
  await page.locator("#sensor-sda").selectOption("8");
  await page.getByLabel("Use PWM connection").check();
  await page.locator("#fan-pwm").selectOption("22");
  await page.getByRole("button", { name: "Save connections", exact: true }).click();
  await page.locator("#sensor-queued", { hasText: "Queued revision 1" }).waitFor();
  const queued = fixture.store().configurations.get(wifiId);
  assert.ok(queued);
  assert.equal(queued.revision, 1);
  assert.equal(queued.appliedRevision, 0);
  assert.equal(queued.wiring.sensor.sda, 8);
  assert.equal(queued.reportedWiring.sensor.sda, 4);
  assert.equal(queued.wiring.fan.pwm, 22);
  assert.equal(queued.reportedWiring.fan.enabled, false);
  assert.equal(wifi.files.connections.wiring.sensor.sda, 4);
  const command = await wifi.report();
  assert.deepEqual(command, { revision: 1, wiring: queued.wiring });
  await wifi.report(command.revision);
  assert.equal(fixture.store().configurations.get(wifiId)?.appliedRevision, 0);
  assert.match((await page.locator("#apply-status").textContent()) ?? "", /queued/);
  wifi.apply(command);
  await wifi.report();
  await page.locator("#apply-status", { hasText: "Revision 1 applied" }).waitFor();
  assert.equal(fixture.store().configurations.get(wifiId)?.appliedRevision, 1);
  assert.match((await page.locator("#sensor-status").textContent()) ?? "", /GP8/);
  assert.match((await page.locator("#fan-status").textContent()) ?? "", /PWM GP22/);
  assert.equal(wifi.moduleRestarts, 1);
  await page.goto("about:blank");
  fixture.restartBackend();
  const persisted = fixture.store().configurations.get(wifiId);
  assert.ok(persisted);
  assert.equal(persisted.revision, 1);
  assert.equal(persisted.appliedRevision, 1);
  assert.deepEqual(persisted.wiring, command.wiring);
  await page.goto(origin + "/manage/imaging");
  await page.getByLabel("Pico", { exact: true }).selectOption(`wifi:${wifiId}`);
  await page.locator("#sensor-fields").waitFor();
  assert.equal(await page.locator("#sensor-sda").inputValue(), "8");
  assert.equal(await page.locator("#fan-pwm").inputValue(), "22");
  wifi.removeFanImage();
  await wifi.report();
  await page.locator("#fan-not-imaged").waitFor();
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
