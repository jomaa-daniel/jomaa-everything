import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { parseCli } from "../cli.js";
import { silentLog } from "../log.js";
import { Lifetime } from "../startup/lifetime.js";
import { startMatter } from "../startup/matter.js";
import { MockBrowser } from "./mock-browser.js";
import { configurationMock } from "./pico-configuration-mock.js";

// An ordinary test run reopens the current build. A comparison run loads the other build from its own directory.
const current = new URL("../", import.meta.url);
const baseline = process.env["JOMAA_COMPARISON_HUB"];
const first = baseline ? pathToFileURL(join(baseline, "dist") + "/") : current;
async function build(root: URL) {
  const load = (file: string) => import(new URL(file, root).href);
  const { Api } = (await load("api.js")) as typeof import("../api.js");
  const { Hub } = (await load("hub.js")) as typeof import("../hub.js");
  const { Accounts } = (await load("accounts.js")) as typeof import("../accounts.js");
  const { Clicks } = (await load("clicks.js")) as typeof import("../clicks.js");
  const { serveWeb } = (await load("web.js")) as typeof import("../web.js");
  return { Api, Hub, Accounts, Clicks, serveWeb };
}
const [a, b] = await Promise.all([build(first), build(current)]);
if (baseline) {
  assert.notEqual(a.Api, b.Api);
  assert.notEqual(a.serveWeb, b.serveWeb);
}

test("an owner keeps access across a hub switch and logout still applies after switching back", async () => {
  const life = new Lifetime();
  try {
    const dir = mkdtempSync(join(tmpdir(), "hub-switch-"));
    life.defer(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const password = randomUUID();
    const options = parseCli(["--no-matter"]);
    assert.ok(options);
    const matter = await startMatter(options, silentLog);
    life.defer(() => matter.stop());
    let stores = new Lifetime();
    life.defer(() => stores.stop());
    const open = async (version: typeof a) => {
      await stores.stop();
      stores = new Lifetime();
      const accounts = stores.own(new version.Accounts(join(dir, "accounts.sqlite")));
      const clicks = stores.own(new version.Clicks(join(dir, "clicks.sqlite")));
      return new version.Api(new version.Hub(), matter, password, accounts, clicks, silentLog, {
        health: null,
        organization: null,
        secrets: null,
        picos: null,
        layoutPath: null,
      });
    };
    let active = await open(a);
    const server = createServer((req, res) => {
      active.handle(req, res);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    life.defer(async () => {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    life.defer(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin + "/accounts");
    await page.locator("#password").fill(password);
    await page.locator("#login-form button").click();
    await page.locator("#entries-empty").waitFor();
    await page.locator("#create").click();
    const row = page.locator("#entries tr");
    await row.waitFor();
    const invite = await row.getAttribute("data-invite-id");
    assert.ok(invite);
    const signedIn = await context.storageState();
    await page.goto("about:blank");
    active = await open(b);
    await page.goto(origin + "/accounts");
    await row.waitFor();
    assert.equal(await row.getAttribute("data-invite-id"), invite);
    const signedOut = page.waitForResponse(origin + "/api/logout");
    await page.locator("#logout").click();
    assert.ok((await signedOut).ok());
    await page.locator("#login-section").waitFor();
    await context.close();
    active = await open(a);
    const stale = await browser.newContext({ storageState: signedIn });
    assert.equal((await stale.request.get(origin + "/api/session")).status(), 401);
    assert.equal((await stale.request.get(origin + "/api/invites")).status(), 401);
    assert.deepEqual(errors, []);
  } finally {
    await life.stop();
  }
});

test("an offline Pico draft survives a UI switch in both directions without writing to the device", async (t) => {
  let assets = a;
  const site = await MockBrowser.open({
    path: "/debug",
    modules: [configurationMock({ officeOnline: () => false, officeUsb: () => false })],
    serveWeb: (req, res) => assets.serveWeb(req, res),
  });
  t.after(() => site.close());
  const { page } = site;
  await page.locator('[data-target="0123456789abcdef"]').click();
  await page.locator("#selection-status", { hasText: "Disconnected" }).waitFor();
  await page.locator("#add-fan").click();
  const wire = async (pin: number) => {
    await page.locator('[data-signal="pwm"]').click();
    await page.locator(`[data-gpio="${pin}"]`).click();
    await page.locator(`[data-gpio="${pin}"][data-wire="pwm"]`).waitFor();
    await page.locator("#selection-status", { hasText: "Draft saved in this browser" }).waitFor();
  };
  await wire(22);
  assets = b;
  await page.reload();
  await page.locator('[data-gpio="22"][data-wire="pwm"]').waitFor();
  await page.locator('[data-gpio="22"]').click();
  await page.locator('[data-gpio="22"][data-wire=""]').waitFor();
  await wire(21);
  assets = a;
  await page.reload();
  await page.locator('[data-gpio="21"][data-wire="pwm"]').waitFor();
  assert.ok(await page.locator("#save").isDisabled());
  assert.equal(site.network.requests.filter((r) => r.method === "PUT").length, 0);
});
