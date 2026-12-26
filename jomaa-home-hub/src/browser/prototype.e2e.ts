import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { MockBrowser } from "./mock-browser.js";
import { configurationMock } from "./pico-configuration-mock.js";

test("prototype board edits solder pads and moves parts without a hardware connection", async () => {
  const site = await MockBrowser.open({
    modules: [configurationMock()],
    path: "/debug",
    viewport: { width: 1440, height: 1000 },
  });
  const { page } = site;
  const editor = page.getByRole("region", { name: "Prototype board editor" });
  const pad = (coordinate: string) => page.locator(`#prototype-pads [data-x][data-coordinate="${coordinate}"]`);
  const wires = (signal: string) => page.locator(`#prototype-traces path[data-signal="${signal}"]`);
  const part = (name: RegExp) => page.locator("#prototype-parts").getByRole("button", { name });
  const screenshots = process.env["PICO_SCREENSHOT_DIR"];
  const wireEditor = page.getByRole("form", { name: "Edit jumper" });
  async function capture(name: string) {
    if (!screenshots) return;
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({ path: `${screenshots}/${name}.png`, fullPage: true });
  }

  try {
    await page.getByRole("link", { name: "Prototype board", exact: true }).click();
    await editor.waitFor();
    assert.equal(await page.locator("#prototype-pads [data-edge]").count(), 24);
    assert.equal(await page.locator("#prototype-pads [data-x]").count(), 280);
    assert.match(await page.locator("#prototype-dimensions").innerText(), /14 × 20 through-holes/);
    assert.equal(await wires("pwm").count(), 4);
    for (const tach of ["tach1", "tach2", "tach3"]) assert.equal(await wires(tach).count(), 2);
    assert.equal(await pad("N8").getAttribute("data-terminal"), "VDD");
    assert.equal(await pad("N6").getAttribute("data-terminal"), "SCL");
    assert.equal(await pad("N5").getAttribute("data-terminal"), "SDA");
    assert.equal(await pad("N1").getAttribute("data-terminal"), "A2");
    const libraryButtons = await page.locator("#prototype-library button").all();
    const icons = await Promise.all(libraryButtons.map((button) => button.locator("svg").boundingBox()));
    const firstIcon = icons[0];
    assert.ok(firstIcon);
    assert.ok(icons.every((icon) => icon?.x === firstIcon.x && icon.width === firstIcon.width));
    await capture("prototype-board");

    await page.getByRole("button", { name: "Edit jumper N19 → Bottom 12", exact: true }).click();
    await wireEditor.getByLabel("Label").fill("Fan 3 PWM");
    await wireEditor.getByLabel("Color").fill("#44aa88");
    assert.equal(await wireEditor.getByLabel("Voltage (V)").isVisible(), false);
    await wireEditor.getByRole("button", { name: "Save wire", exact: true }).click();
    assert.equal(await wires("pwm").filter({ visible: true }).count(), 4);
    assert.ok((await wires("pwm").last().getAttribute("style"))?.includes("#44aa88"));
    await page.locator("#prototype-signal").click();
    await page.getByRole("button", { name: "3V3", exact: true }).click();
    await page.getByRole("button", { name: "Edit jumper 3V3 → VDD", exact: true }).click();
    await wireEditor.getByLabel("Label").fill("VDD");
    await wireEditor.getByLabel("Voltage (V)").fill("3.3");
    await capture("prototype-board-wire-editor");
    await wireEditor.getByRole("button", { name: "Save wire", exact: true }).click();
    await page.reload();
    await editor.waitFor();
    assert.match(await page.getByRole("button", { name: "Edit jumper N19 → Bottom 12" }).innerText(), /Fan 3 PWM/);
    const propertiesDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Wire lengths", exact: true }).click();
    const propertiesCsv = await readFile(await (await propertiesDownload).path(), "utf8");
    assert.match(propertiesCsv, /"Fan 3 PWM","#44aa88",""/);
    assert.match(propertiesCsv, /"VDD","#fdcf88","3.3"/);

    await pad("A1").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    assert.equal(await wires("pwm").count(), 5);
    await page.reload();
    await editor.waitFor();
    assert.equal(await wires("pwm").count(), 5);

    await pad("A1").click();
    await page.locator("#prototype-pads [data-edge='bottom'][data-coordinate='B3']").click();
    assert.match(await page.locator("#prototype-status").innerText(), /Different signals share a solder pad/);
    assert.equal(await wires("pwm").count(), 5);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await part(/MCP9808/).click();
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await pad("J2").click();
    assert.match(await part(/MCP9808/).innerText(), /J2/);
    assert.equal(await pad("N9").getAttribute("data-terminal"), "VDD");

    await page.locator("#prototype-signal").click();
    await capture("prototype-board-jumpers");
    await page.getByRole("button", { name: "Tach 2", exact: true }).click();
    await page.getByRole("checkbox", { name: "Show selected signal only" }).check();
    assert.equal(await page.locator("#prototype-traces path").count(), 2);
    assert.equal(await wires("tach2").count(), 2);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
    await capture("prototype-board-mobile");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("checkbox", { name: "Show selected signal only" }).uncheck();
    const branch = pad("N19");
    await branch.dragTo(pad("M19"));
    assert.equal(await wires("pwm").count(), 6);
    assert.equal(await page.locator("#prototype-signal").innerText(), "Jumper type · Shared PWM");

    const reset = page.getByRole("button", { name: "Reset layout", exact: true });
    page.once("dialog", (dialog) => dialog.dismiss());
    await reset.click();
    assert.equal(await wires("pwm").count(), 6);
    page.once("dialog", (dialog) => dialog.accept());
    await reset.click();
    const allPads = page.getByRole("group", { name: "Solder pads" }).getByRole("button");
    async function assertEmptyBoard() {
      assert.equal(await allPads.count(), 304);
      assert.equal(await page.locator("#prototype-parts button").count(), 0);
      assert.equal(await page.locator("#prototype-traces path").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Top 1", exact: true }).count(), 1);
    }
    await assertEmptyBoard();
    await capture("prototype-board-cleared");
    await page.reload();
    await editor.waitFor();
    await assertEmptyBoard();

    const addParts = page.getByRole("group", { name: "Add parts" });
    await addParts.getByRole("button", { name: "Raspberry Pi Pico", exact: true }).click();
    assert.equal(await page.locator("#prototype-parts button").count(), 1);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Load starter layout", exact: true }).click();
    assert.equal(await page.locator("#prototype-parts button").count(), 6);
    assert.equal(await wires("pwm").count(), 4);
    assert.match(await page.locator("#prototype-dimensions").innerText(), /40 × 60 mm/);
    await addParts.getByRole("button", { name: /4-pin fan/ }).click();
    const fanPwm = page.getByRole("button", { name: "4-pin fan 1 · 4 PWM · Off board", exact: true });
    await fanPwm.waitFor();
    assert.equal(await page.locator("#prototype-pads [data-x]").count(), 280);
    assert.equal(await page.locator("#prototype-pads [data-external]").count(), 4);
    await addParts.getByRole("button", { name: "USB-C PD · Off board", exact: true }).click();
    assert.equal(await page.locator('.prototype-part[data-type="pd"][data-external]').count(), 1);
    assert.equal(await page.locator("#prototype-pads [data-external]").count(), 4);
    await page.getByRole("button", { name: /Bottom 4 · Fan 1 PWM/ }).click();
    await fanPwm.click();
    assert.equal(await wires("pwm").count(), 5);

    await page.setViewportSize({ width: 1440, height: 1500 });
    const sensorHandle = page.locator("#prototype-handles [data-move-part='sensor']");
    const installed = await sensorHandle.boundingBox();
    assert.ok(installed);
    assert.ok((await pad("K3").getAttribute("data-under-part")) !== null);
    const offBoard = page.locator("#prototype-off-board");
    await offBoard.scrollIntoViewIfNeeded();
    const grab = await pad("K3").boundingBox();
    const destination = await offBoard.boundingBox();
    const sensor = page.locator('#prototype-graphics [data-move-part="sensor"]');
    const stationary = await sensor.boundingBox();
    assert.ok(grab && destination && stationary);
    const from = { x: grab.x + grab.width / 2, y: grab.y + grab.height / 2 };
    const to = { x: destination.x + destination.width / 2, y: destination.y + destination.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    const preview = page.locator(".prototype-drag-image .prototype-part");
    const moving = await preview.boundingBox();
    assert.ok(moving);
    assert.equal(await preview.getAttribute("data-type"), "sensor");
    assert.ok(Math.abs(moving.x - stationary.x - (to.x - from.x)) < 2);
    assert.ok(Math.abs(moving.y - stationary.y - (to.y - from.y)) < 2);
    assert.equal(await pad("N8").getAttribute("data-terminal"), "VDD");
    await capture("prototype-board-dragging");
    await page.mouse.up();
    await preview.waitFor({ state: "hidden" });
    assert.equal(await page.locator("#prototype-pads [data-external]").count(), 12);
    assert.equal(await wires("sda").count(), 1);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Wire lengths", exact: true }).click();
    const csv = await download;
    assert.equal(csv.suggestedFilename(), "prototype-wire-lengths.csv");
    const contents = await readFile(await csv.path(), "utf8");
    assert.match(contents, /"Shared PWM","N19","Bottom 12 · Fan 3 PWM","9.0","20"/);
    assert.match(contents, /"4-pin fan 1 · 4 PWM · Off board","","","Measure installed off-board lead"/);
    await capture("prototype-board-external");

    const external = await page.locator('#prototype-graphics [data-move-part="sensor"]').boundingBox();
    assert.ok(external);
    await page.mouse.move(external.x + external.width / 2, external.y + external.height / 2);
    await page.mouse.down();
    await page.mouse.move(installed.x + installed.width / 2, installed.y + installed.height / 2, { steps: 6 });
    await page.mouse.up();
    assert.equal(await pad("N8").getAttribute("data-terminal"), "VDD");
    assert.equal(await page.locator("#prototype-pads [data-external]").count(), 4);

    await pad("K3").dragTo(pad("K4"));
    assert.equal(await pad("N9").getAttribute("data-terminal"), "VDD");
    assert.equal(await wires("sda").count(), 1);
    await pad("K4").dragTo(pad("K3"));
    assert.equal(await pad("N8").getAttribute("data-terminal"), "VDD");

    await page.reload();
    await editor.waitFor();
    await fanPwm.waitFor();
    await part(/MCP9808/).click();
    await page.getByRole("button", { name: "Move off board", exact: true }).click();
    await page.getByRole("button", { name: "Place on board", exact: true }).click();
    await pad("J1").click();
    assert.equal(await pad("N8").getAttribute("data-terminal"), "VDD");
    assert.equal(await page.locator("#prototype-pads [data-external]").count(), 4);
    assert.ok(site.network.requests.every(({ method, url }) => method === "GET" || url.pathname === "/api/clicks"));
  } finally {
    await site.close();
  }
});
