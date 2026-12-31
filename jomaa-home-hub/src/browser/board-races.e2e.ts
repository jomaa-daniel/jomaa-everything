import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Accounts } from "../accounts.js";
import { catalog } from "../nodes.js";
import { Fields } from "../json.js";
import { configurationMock } from "./pico-configuration-mock.js";
import { MockBrowser, type MockRoute } from "./mock-browser.js";

function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

async function debug(t: TestContext, routes: MockRoute[], release: () => void) {
  const site = await MockBrowser.open({
    path: "/debug",
    modules: [configurationMock(), { name: "Delayed board responses", routes }],
  });
  t.after(async () => {
    release();
    await site.close();
  });
  site.page.setDefaultTimeout(5000);
  await site.page.locator('[data-target="0123456789abcdef"]').click();
  return site.page;
}

for (const deleteFirst of [true, false])
  test("board revocation survives a list arriving " + (deleteFirst ? "after" : "before") + " deletion", async (t) => {
    const accounts = new Accounts(":memory:");
    t.after(() => {
      accounts.close();
    });
    const share = () => accounts.shareBoard(catalog.defaultNode, null, "drawing");
    const first = share();
    const reading = gate(),
      deleting = gate(),
      release = gate();
    const path = "/api/pico-boards";
    const page = await debug(
      t,
      [
        { path: "/api/accounts", method: "GET", respond: () => ({ json: { accounts: accounts.accounts() } }) },
        {
          path,
          method: "GET",
          async respond() {
            const boards = accounts.boards(null);
            if (boards.length === 2) {
              reading.open();
              await (deleteFirst ? release : deleting).wait;
            }
            return { json: { boards } };
          },
        },
        { path, method: "POST", respond: () => ({ json: share() }) },
        {
          path: path + "/" + first.id,
          method: "DELETE",
          async respond() {
            deleting.open();
            if (!deleteFirst) await release.wait;
            accounts.revokeBoard(first.id);
            return { json: { ok: true } };
          },
        },
      ],
      release.open,
    );
    await page.locator("#share-board").click();
    const revoke = page.locator("#board-access button");
    await revoke.waitFor();
    await page.locator("#create-board-link").click();
    await reading.wait;
    page.once("dialog", (dialog) => void dialog.accept());
    await revoke.click();
    const removed = page.locator("#share-status", { hasText: "Sharing revoked." });
    const refreshed = page.locator("#create-board-link:enabled");
    await (deleteFirst ? removed : refreshed).waitFor();
    release.open();
    await (deleteFirst ? refreshed : removed).waitFor();
    assert.equal(await revoke.count(), 1);
    assert.equal(accounts.boards(null).length, 1);
  });

test("only a denial for the current Pico wiring revision ends capture", async (t) => {
  const inventory = configurationMock().routes.find((r) => r.path === "/api/devices/picos");
  assert.ok(inventory);
  const release = gate();
  let changed = false,
    denyCurrent = false;
  const page = await debug(
    t,
    [
      {
        ...inventory,
        async respond(request) {
          const result = await inventory.respond(request);
          if (changed) {
            const [office] = new Fields(result.json, "catalog").list("devices");
            const configuration = new Fields(office, "office").value("configuration");
            assert.ok(configuration && typeof configuration === "object");
            Object.assign(configuration, { revision: 1, appliedRevision: 1, celsius: 25.75 });
          }
          return result;
        },
      },
      {
        path: "/api/devices/office-pico/debug",
        method: "POST",
        async respond() {
          if (changed && !denyCurrent) return { status: 409, json: { error: "Current revision" } };
          changed = true;
          await release.wait;
          return { status: 403, json: { error: "Access denied" } };
        },
      },
    ],
    release.open,
  );
  await page.locator("#debug-toggle").click();
  await page.locator("#temperature-reading", { hasText: "25.75" }).waitFor();
  release.open();
  await page.locator("#debug-state", { hasText: "Current revision" }).waitFor();
  assert.equal(await page.locator("#debug-toggle").getAttribute("aria-pressed"), "true");
  denyCurrent = true;
  await page.locator("#login-section").waitFor();
});
