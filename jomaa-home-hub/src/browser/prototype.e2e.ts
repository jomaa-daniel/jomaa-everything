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
    await capture("prototype-board");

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
    await pad("L7").click();
    assert.match(await part(/MCP9808/).innerText(), /L7/);
    assert.equal(await pad("L7").getAttribute("data-terminal"), "3V3");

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
    await page.getByRole("button", { name: /Bottom 4 · Fan 1 PWM/ }).click();
    await fanPwm.click();
    assert.equal(await wires("pwm").count(), 5);

    await part(/MCP9808/).click();
    await page.getByRole("button", { name: "Move off board", exact: true }).click();
    assert.equal(await page.locator("#prototype-pads [data-external]").count(), 8);
    assert.equal(await wires("sda").count(), 1);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Wire lengths", exact: true }).click();
    const csv = await download;
    assert.equal(csv.suggestedFilename(), "prototype-wire-lengths.csv");
    const contents = await readFile(await csv.path(), "utf8");
    assert.match(contents, /"Shared PWM","N19","Bottom 12 · Fan 3 PWM","9.0","20"/);
    assert.match(contents, /"4-pin fan 1 · 4 PWM · Off board","","","Measure installed off-board lead"/);
    await capture("prototype-board-external");

    await page.reload();
    await editor.waitFor();
    await fanPwm.waitFor();
    await part(/MCP9808/).click();
    await page.getByRole("button", { name: "Place on board", exact: true }).click();
    await pad("L5").click();
    assert.equal(await pad("L5").getAttribute("data-terminal"), "3V3");
    assert.equal(await page.locator("#prototype-pads [data-external]").count(), 4);
    assert.ok(site.network.requests.every(({ method, url }) => method === "GET" || url.pathname === "/api/clicks"));
  } finally {
    await site.close();
  }
});
