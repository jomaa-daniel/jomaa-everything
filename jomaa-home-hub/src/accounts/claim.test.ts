import assert from "node:assert/strict";
import test from "node:test";
import { Accounts } from "../accounts.js";
import { catalog } from "../nodes.js";

test("two overlapping claims transfer the board and grants to exactly one account", async (t) => {
  const accounts = new Accounts(":memory:");
  t.after(() => {
    accounts.close();
  });
  const share = accounts.shareBoard(catalog.defaultNode, null, "shared drawing");
  const token = share.token;
  assert.ok(token);
  const names = ["first", "second"];
  const attempts = await Promise.allSettled(names.map((name) => accounts.join(token, name, "a long enough password")));
  const winners = attempts.filter((r) => r.status === "fulfilled");
  assert.equal(winners.length, 1);
  const [winner] = winners;
  assert.ok(winner);
  assert.deepEqual(accounts.accounts(), [winner.value]);
  assert.equal(accounts.board(share.id, winner.value.username), "shared drawing");
  assert.deepEqual(winner.value.grants, [{ node: catalog.defaultNode, scopes: ["pico"] }]);
  for (const name of names) if (name !== winner.value.username) assert.equal(accounts.boards(name).length, 0);
});

test("a rejected grant insert rolls back both the invitation and its scopes", (t) => {
  const accounts = new Accounts(":memory:");
  t.after(() => {
    accounts.close();
  });
  const grant = { node: catalog.defaultNode, scopes: ["lights" as const] };
  assert.throws(() => accounts.createInvite([grant, grant]));
  assert.deepEqual(accounts.invites(), []);
});
