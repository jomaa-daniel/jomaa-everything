import assert from "node:assert/strict";
import test from "node:test";
import { AccountDirectory } from "./ui/accounts/directory.js";
import { AccountsController } from "./ui/accounts/controller.js";
import { OwnerSession } from "./ui/accounts/session.js";
import { RequestScope } from "./request-scope.js";

const snapshot = {
  accounts: [],
  invites: [],
  scopes: [{ id: "lights", name: "Lights" }],
  nodes: [{ id: "home", scopes: ["lights"] }],
  routing: { lights: "account" },
};
test("unknown routing cannot offer extra grant choices", () => {
  assert.throws(() => new AccountDirectory({ ...snapshot, routing: { lights: "unsupported" } }), /routing/i);
  assert.equal(new AccountDirectory(snapshot).options[0].single, true);
});
test("only a recognized invitation state controls edits, even after the details refresh", () => {
  const invite = { id: "entry", status: "pending", account: null };
  const entry = new AccountDirectory({ ...snapshot, invites: [invite] }).entries[0];
  assert.equal(entry.canChangeInvitation, true);
  assert.throws(() => entry.applyDetails({ invite: { ...invite, status: "toString" } }), /invitation/i);
  assert.equal(entry.invite, invite);
  entry.applyDetails({ invite: { ...invite, status: "revoked" } });
  assert.equal(entry.canChangeInvitation, false);
});

test("details for a different invitation never redirect a pending edit", () => {
  const invite = { id: "entry", status: "pending", account: null };
  const entry = new AccountDirectory({ ...snapshot, invites: [invite] }).entries[0];
  assert.throws(() => entry.applyDetails({ invite: { ...invite, id: "different" } }), /invitation/i);
  assert.equal(entry.invite.id, invite.id);
});

test("details cannot replace an invitation's account with a reused name", () => {
  const account = { username: "reader", createdAt: 12 };
  const invite = { id: "link", status: "used", account };
  const entry = new AccountDirectory({ ...snapshot, accounts: [account], invites: [invite] }).entries[0];
  const replacement = { ...account, createdAt: 34 };
  assert.throws(() => entry.applyDetails({ invite, account: replacement }), /account/i);
  assert.equal(entry.account, account);
  assert.throws(
    () => entry.applyDetails({ invite: { ...invite, account: replacement }, account: replacement }),
    /account/i,
  );
  assert.equal(entry.invite, invite);
  assert.throws(() => entry.updateAccount(replacement), /account/i);
  assert.equal(entry.account, account);
  entry.applyDetails({ invite, account: null });
  assert.equal(entry.status, "Account deleted");
});

test("detached account and invitation rows cannot delete or revoke replacements", async (t) => {
  globalThis.location = { hash: "" };
  t.after(() => delete globalThis.location);
  const account = { username: "reader", createdAt: 12 };
  const invite = { id: "entry", createdAt: 1, status: "pending", account: null };
  let data = { ...snapshot, accounts: [account], invites: [invite] };
  let rows;
  const writes = [];
  const session = new OwnerSession(
    {
      session: async () => ({ owner: true }),
      request: async (path, { method }) => {
        if (method) writes.push(path);
        return data;
      },
    },
    new RequestScope(),
    { signedOut() {}, loading() {}, ready() {}, error: assert.fail },
  );
  const controller = new AccountsController(session, {
    clear() {},
    rows: (entries) => (rows = entries),
    select() {},
    saved() {},
  });
  await session.open(controller);
  const previous = rows;
  data = { ...data, accounts: [{ ...account, createdAt: 34 }], invites: [{ ...invite, status: "revoked" }] };
  await controller.load();
  await controller.remove(previous.find((entry) => entry.account));
  await controller.revoke(previous.find((entry) => entry.invite));
  await controller.revoke(rows.find((entry) => entry.invite));
  assert.deepEqual(writes, []);
  await controller.remove(rows.find((entry) => entry.account));
  assert.deepEqual(writes, ["/api/accounts/reader"]);
});
