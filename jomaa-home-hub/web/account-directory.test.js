import assert from "node:assert/strict";
import test from "node:test";
import { AccountDirectory } from "./ui/accounts/directory.js";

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
