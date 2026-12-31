import assert from "node:assert/strict";
import test from "node:test";
import { Accounts } from "../accounts.js";
import { LoginLimiter } from "../limiter.js";
import { settings } from "../settings.js";

test("owner sessions share one limit across password changes without evicting members", async (t) => {
  const accounts = new Accounts(":memory:");
  t.after(() => {
    accounts.close();
  });
  accounts.now = () => 1000;
  const member = await accounts.join(accounts.createInvite().token, "member", "a long enough password");
  const session = accounts.createSession(member.username);
  const first = accounts.createOwnerSession("earlier");
  const recent = Array.from({ length: settings.accounts.sessionsPerAccount }, () =>
    accounts.createOwnerSession("current"),
  );
  assert.equal(accounts.isOwnerSession(first, "earlier"), false);
  assert.ok(recent.every((token) => accounts.isOwnerSession(token, "current")));
  assert.deepEqual(accounts.session(session), member);
});

test("late sign-in completion cannot erase failures from a new login window", () => {
  const limiter = new LoginLimiter();
  let time = 0;
  limiter.now = () => time;
  const first = limiter.begin("browser");
  assert.ok(first.ok);
  time += limiter.windowMs;
  for (let i = 0; i < limiter.perClient; i++) limiter.fail("browser");
  first.finish(true);
  assert.equal(limiter.allow("browser").ok, false);
});
