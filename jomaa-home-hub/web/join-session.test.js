import assert from "node:assert/strict";
import test from "node:test";
import { Accounts } from "../dist/accounts.js";
import { RequestScope } from "./request-scope.js";
import { JoinSession } from "./ui/accounts/join-session.js";

test("a restored signup form cannot claim or clear a later invitation in the same tab", async (t) => {
  const accounts = new Accounts(":memory:");
  const first = accounts.createInvite(),
    second = accounts.createInvite();
  const storage = new Map();
  globalThis.sessionStorage = {
    setItem: (key, value) => storage.set(key, value),
    getItem: (key) => storage.get(key) ?? null,
    removeItem: (key) => storage.delete(key),
  };
  globalThis.location = new URL("https://example.test/join");
  globalThis.history = {
    replaceState: () => {
      location.hash = "";
    },
  };
  t.after(() => {
    accounts.close();
    delete globalThis.location;
    delete globalThis.history;
    delete globalThis.sessionStorage;
  });
  const client = {
    async post(path, { token }) {
      assert.equal(path, "/api/invites/check", "a stale form must never post a claim");
      return accounts.openInvite(token);
    },
  };
  function open(token) {
    location.hash = token;
    return new JoinSession(client, new RequestScope());
  }
  const original = open(first.token);
  assert.equal((await original.check()).id, first.invite.id);
  original.close();
  const newer = open(second.token);
  assert.equal((await newer.check()).id, second.invite.id);
  assert.equal(await original.claim("visitor", "unused"), null);
  assert.equal(await original.check(), null);
  const reloaded = new JoinSession(client, new RequestScope());
  assert.equal((await reloaded.check()).id, second.invite.id);
});
