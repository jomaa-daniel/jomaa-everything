import assert from "node:assert/strict";
import { test } from "node:test";
import { MockBrowser } from "./mock-browser.js";

const password = "fixture password";
const createdAt = 1_704_067_200_000;
const expiresAt = 1_735_689_600_000;

test("Accounts copies a new link, refreshes and closes its details, revokes it, and signs out", async (t) => {
  const invite = {
    id: "link-one",
    status: "pending",
    account: null,
    grants: [],
    createdAt,
    expiresAt,
    revokedAt: null as number | null,
  };
  let accountLoads = 0;
  let created = false;
  let signedIn = true;
  const browser = await MockBrowser.open({
    path: "/accounts",
    modules: [
      {
        name: "Accounts",
        routes: [
          {
            path: "/api/session",
            respond: () =>
              signedIn
                ? { json: { owner: true, scopes: ["accounts"] } }
                : { status: 401, json: { error: "Signed out" } },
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
            path: "/api/accounts",
            respond: () => {
              accountLoads++;
              return {
                json: {
                  accounts: [],
                  invites: created ? [invite] : [],
                  scopes: [],
                  nodes: [],
                  routing: {},
                },
              };
            },
          },
          {
            method: "POST",
            path: "/api/invites",
            respond: ({ body }) => {
              assert.deepEqual(body, { grants: [] });
              created = true;
              return { json: { invite, token: "fixture-token" } };
            },
          },
          {
            method: "GET",
            path: "/api/invites/link-one",
            respond: () => ({
              json: {
                invite,
                account: null,
                activity: { lastAccessAt: createdAt, total: 3, chartDays: 7, days: [{ date: "2024-01-01", count: 3 }] },
              },
            }),
          },
          {
            method: "DELETE",
            path: "/api/invites/link-one",
            respond: () => {
              invite.status = "revoked";
              invite.revokedAt = createdAt;
              return { json: {} };
            },
          },
        ],
      },
    ],
  });
  t.after(() => browser.close());
  const { page, origin } = browser;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.getByText("No links or accounts yet.").waitFor();
  await page.getByRole("button", { name: "Create link" }).click();
  await page.getByRole("button", { name: "Copy link" }).click();
  await page.getByText("Link copied.").waitFor();
  assert.equal(await page.evaluate<string>("navigator.clipboard.readText()"), origin + "/join#fixture-token");
  await page.getByRole("button", { name: "Close details" }).click();
  assert.ok(await page.locator("#details").isHidden());
  await page.getByRole("button", { name: "Inspect link link-one" }).click();
  await page.getByRole("heading", { name: "Link details" }).waitFor();
  const dailyCounts = page.getByText("View daily counts", { exact: true });
  const dailyRow = page.getByRole("row", { name: "2024-01-01 3", exact: true });
  assert.ok(await dailyRow.isHidden());
  await dailyCounts.click();
  await dailyRow.waitFor();
  await dailyCounts.click();
  assert.ok(await dailyRow.isHidden());
  const beforeRefresh = accountLoads;
  const refreshResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/accounts");
  await page.getByRole("button", { name: "Refresh" }).click();
  await refreshResponse;
  assert.equal(accountLoads, beforeRefresh + 1);
  await page.getByRole("button", { name: "Revoke link link-one" }).click();
  await page.getByText("Invite revoked.").waitFor();
  await page.locator("#entries").getByText("Revoked", { exact: true }).waitFor();
  assert.ok(await page.getByRole("button", { name: "Save expiration" }).isDisabled());
  assert.ok(await page.locator("#new-link").isHidden());
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  assert.ok(await page.locator("#content").isHidden());
});

test("Join validates a confirmation and keeps its destination retryable", async (t) => {
  let checks = 0;
  let submitted: unknown;
  let signIns = 0;
  const browser = await MockBrowser.open({
    path: "/join#fixture-invite",
    modules: [
      {
        name: "Join",
        routes: [
          { path: "/api/host", respond: () => ({ status: 403, json: { error: "Owner only" } }) },
          {
            method: "POST",
            path: "/api/invites/check",
            respond: ({ body }) => {
              checks++;
              if (typeof body !== "object" || body === null || !("token" in body) || body.token !== "fixture-invite")
                return { status: 404, json: { error: "Invite not found" } };
              return { json: { passwordLength: { min: 8, max: 50 } } };
            },
          },
          {
            method: "POST",
            path: "/api/join",
            respond: ({ body }) => {
              submitted = body;
              return { json: { account: { username: "guest.one" }, destinations: [{ name: "Home", href: "/home" }] } };
            },
          },
          {
            method: "POST",
            path: "/api/login",
            respond: ({ body }) => {
              assert.deepEqual(body, { username: "guest.one", password });
              return ++signIns === 1 ? { status: 503, json: { error: "Temporarily offline" } } : { json: {} };
            },
          },
        ],
      },
    ],
  });
  t.after(() => browser.close());
  const { page } = browser;
  const form = page.locator("#join-form");
  await form.waitFor();
  assert.equal(new URL(page.url()).hash, "");
  await page.reload();
  await form.waitFor();
  assert.equal(checks, 2);
  await page.getByLabel("Username").fill("GUEST.ONE");
  assert.equal(await page.getByLabel("Username").inputValue(), "guest.one");
  await page.getByLabel(/^Password /).fill(password);
  const confirm = page.getByLabel("Confirm password");
  await confirm.fill("does not match");
  await page.getByRole("button", { name: "Create account" }).click();
  assert.equal(
    await confirm.evaluate((field: { validationMessage: string }) => field.validationMessage),
    "Passwords don't match.",
  );
  assert.equal(submitted, undefined);
  await confirm.fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  const signIn = page.getByRole("button", { name: "Sign in to Home" });
  await signIn.waitFor();
  assert.deepEqual(submitted, { token: "fixture-invite", username: "guest.one", password });
  assert.equal(await page.locator("#password").inputValue(), "");
  assert.equal(await confirm.inputValue(), "");
  await signIn.click();
  await page.getByText("Temporarily offline").waitFor();
  assert.ok(await signIn.isEnabled());
  await signIn.click();
  await page.waitForURL("**/home");
  await page.goto(new URL("/join#expired", page.url()).href);
  await page.getByText(/This invite link is invalid/).waitFor();
  assert.ok(await form.isHidden());
});

test("Secrets keeps edits local across dialog cancellation, hide, undo and discard", async (t) => {
  let reveals = 0;
  let saves = 0;
  const file = "app/.env";
  const browser = await MockBrowser.open({
    path: "/secrets",
    modules: [
      {
        name: "Secrets",
        routes: [
          {
            method: "GET",
            path: "/api/secrets",
            respond: () => ({
              json: {
                files: [{ file, exists: true, keys: [{ key: "EXAMPLE", hasValue: true, masked: "••••" }] }],
                redeploy: { available: true, pollSeconds: 1 },
              },
            }),
          },
          {
            method: "POST",
            path: "/api/secrets/reveal",
            respond: ({ body }) => {
              reveals++;
              assert.deepEqual(body, { file, key: "EXAMPLE", password });
              return { json: { value: "fixture value" } };
            },
          },
          {
            method: "PUT",
            path: "/api/secrets",
            respond: ({ body }) => {
              saves++;
              assert.deepEqual(body, { file, changes: [{ key: "EXAMPLE", value: "new fixture value" }], password });
              return { json: {} };
            },
          },
        ],
      },
    ],
  });
  t.after(() => browser.close());
  const { page } = browser;
  const modal = page.locator("#confirm");
  const reveal = page.getByRole("button", { name: "Reveal EXAMPLE in app/.env" });
  await reveal.click();
  await modal.getByRole("button", { name: "Cancel" }).click();
  assert.ok(await modal.isHidden());
  assert.equal(reveals, 0);
  await reveal.click();
  await modal.getByLabel("Hub password").fill(password);
  await modal.getByRole("button", { name: "Continue" }).click();
  await page.getByText("fixture value", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Hide EXAMPLE in app/.env" }).click();
  assert.ok(await page.getByText("fixture value", { exact: true }).isHidden());
  assert.equal(reveals, 1);

  const edit = page.getByRole("button", { name: "Edit EXAMPLE in app/.env" });
  const input = page.getByLabel("New value for EXAMPLE in app/.env");
  const save = page.getByRole("button", { name: "Save changes to app/.env" });
  await edit.click();
  await input.fill("discard this");
  await page.getByRole("button", { name: "Cancel editing EXAMPLE" }).click();
  assert.ok(await save.isDisabled());
  await edit.click();
  await input.fill("discard this too");
  await input.press("Escape");
  assert.ok(await save.isDisabled());
  await page.getByRole("button", { name: "Delete EXAMPLE from app/.env" }).click();
  await page.getByRole("button", { name: "Undo the change to EXAMPLE in app/.env" }).click();
  assert.ok(await save.isDisabled());

  await page.getByLabel("New key for app/.env", { exact: true }).fill("EXAMPLE");
  await page.getByRole("button", { name: "Add a key to app/.env" }).click();
  await page.getByText("EXAMPLE is already in app/.env; use Edit.").waitFor();
  await page.getByLabel("New key for app/.env", { exact: true }).fill("ADDED");
  await page.getByRole("button", { name: "Add a key to app/.env" }).click();
  await page.getByRole("button", { name: "Discard changes to app/.env" }).click();
  assert.ok(await page.getByText("ADDED", { exact: true }).isHidden());

  await edit.click();
  await input.fill("new fixture value");
  await input.press("Enter");
  await save.click();
  await modal.getByRole("button", { name: "Cancel" }).click();
  assert.equal(saves, 0);
  assert.ok(await save.isEnabled());
  await save.click();
  await modal.getByLabel("Hub password").fill(password);
  await modal.getByRole("button", { name: "Continue" }).click();
  await page.getByText("Saved app/.env. Redeploy to apply the changes.").waitFor();
  assert.equal(saves, 1);
  await page.getByRole("button", { name: "Redeploy now" }).click();
  await modal.getByRole("button", { name: "Cancel" }).click();
  assert.ok(await page.getByRole("button", { name: "Redeploy now" }).isEnabled());
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  assert.ok(await page.locator("#content").isHidden());
});

test("Accounts waits for confirmation before deleting an account", async (t) => {
  const member = { username: "guest.one", createdAt, grants: [] };
  let deletions = 0;
  const browser = await MockBrowser.open({
    path: "/accounts#account=guest.one",
    modules: [
      {
        name: "Standalone account",
        routes: [
          {
            path: "/api/accounts",
            respond: () => ({
              json: {
                accounts: deletions ? [] : [member],
                invites: [],
                scopes: [],
                nodes: [],
                routing: {},
              },
            }),
          },
          {
            method: "DELETE",
            path: "/api/accounts/guest.one",
            respond: () => {
              deletions++;
              return { json: {} };
            },
          },
        ],
      },
    ],
  });
  t.after(() => browser.close());
  const { page } = browser;
  await page.getByRole("heading", { name: "Account details" }).waitFor();
  const remove = page.getByRole("button", { name: "Delete account guest.one" });
  const rejected = page.waitForEvent("dialog");
  const removing = remove.click();
  const confirmation = await rejected;
  assert.match(confirmation.message(), /Delete guest\.one/);
  await confirmation.dismiss();
  await removing;
  assert.ok(await remove.isVisible());
  assert.equal(deletions, 0);

  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await remove.click();
  await page.getByText("No links or accounts yet.").waitFor();
  assert.equal(deletions, 1);
  assert.ok(await page.locator("#details").isHidden());
  assert.equal(new URL(page.url()).hash, "");
});
