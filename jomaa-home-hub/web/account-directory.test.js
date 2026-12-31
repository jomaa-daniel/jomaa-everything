import { createJsonClient, HttpError } from "./json-client.js";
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

import { SecretController } from "./ui/secrets/controller.js";

test("saving a file acknowledges only the edits sent to the server", async () => {
  const write = Promise.withResolvers();
  const pending = Promise.withResolvers();
  let current;
  const session = new OwnerSession(
    {
      session: async () => ({ owner: true }),
      request: async (_, { body }) => {
        if (!body)
          return {
            files: [{ file: "app/.env", exists: true, keys: [{ key: "NAME" }] }],
            redeploy: { available: false },
          };
        pending.resolve(body.changes);
        return write.promise;
      },
    },
    new RequestScope(),
    { signedOut() {}, loading() {}, ready() {}, error: assert.fail },
  );
  const page = new SecretController(session, {
    display(files) {
      current = [...files][0];
    },
    confirm: async () => "test",
    saved() {},
    clear() {},
  });
  await session.open(page);
  current.keep("NAME", "first");
  current.add("SECOND", "saved");
  const saving = page.save(current);
  assert.deepEqual(await pending.promise, [
    { key: "NAME", value: "first" },
    { key: "SECOND", value: "saved" },
  ]);
  current.keep("NAME", "later");
  current.add("THIRD", "new");
  write.resolve();
  await saving;
  assert.deepEqual(current.changes, [
    { key: "NAME", value: "later" },
    { key: "THIRD", value: "new" },
  ]);
  session.close();
});

test("each grant must refer to an offered home and respect that scope's routing", () => {
  const directory = new AccountDirectory({
    ...snapshot,
    nodes: [...snapshot.nodes, { id: "remote", scopes: ["lights"] }],
  });
  const [{ scope, homes }] = directory.options;
  const selected = { scope, home: homes[0] };
  assert.deepEqual(directory.grantsFor([selected]), [{ node: "home", scopes: ["lights"] }]);
  assert.throws(() => directory.grantsFor([selected, { scope, home: homes[1] }]), /grant/i);
  assert.throws(() => directory.grantsFor([{ scope, home: { ...homes[0] } }]), /grant/i);
  assert.throws(() => directory.grantsFor([{ scope: { ...scope }, home: homes[0] }]), /grant/i);
});

test("a stale account write refreshes the account without applying the change to its replacement", async (t) => {
  globalThis.location = { hash: "#account=reader" };
  t.after(() => delete globalThis.location);
  let createdAt = 12;
  const writes = [],
    failures = [];
  const client = createJsonClient({
    fetch: async (path, { method, headers, body }) => {
      if (path === "/api/session") return Response.json({ owner: true });
      if (path === "/api/accounts")
        return Response.json({ ...snapshot, accounts: [{ username: "reader", createdAt, grants: [] }] });
      writes.push({ path, method, tag: headers?.["If-Match"], type: headers?.["Content-Type"], body });
      createdAt++;
      return Response.json({ error: "Account changed" }, { status: 412 });
    },
  });
  const session = new OwnerSession(client, new RequestScope(), {
    signedOut() {},
    loading() {},
    ready() {},
    error: assert.fail,
  });
  const page = new AccountsController(session, {
    clear() {},
    rows() {},
    select() {},
    details() {},
    detailError() {},
    failed: (message) => failures.push(message),
    saved: assert.fail,
  });
  await session.open(page);
  const original = page.current;
  await page.updateAccount(original, []);
  assert.equal(page.current.account.createdAt, 13);
  await page.remove(original);
  await page.remove(page.current);
  assert.equal(page.current.account.createdAt, 14);
  assert.deepEqual(failures, ["Account changed", "Account changed"]);
  assert.deepEqual(writes, [
    {
      path: "/api/accounts/reader/grants",
      method: "PUT",
      tag: '"12"',
      type: "application/json",
      body: '{"grants":[]}',
    },
    { path: "/api/accounts/reader", method: "DELETE", tag: '"13"', type: undefined, body: undefined },
  ]);
  session.close();
});

test("deployment polling retries a restart and temporary failure but stops on a permanent refusal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const status of [403, 409, 502]) {
    let polls = 0,
      running;
    const messages = [];
    const session = new OwnerSession(
      {
        session: async () => ({ owner: true }),
        request: async (path, { method }) => {
          if (path === "/api/secrets") return { files: [], redeploy: { available: true, pollSeconds: 1 } };
          if (method === "POST")
            return { id: 42, attempt: 2, url: "https://example.org/runs/42", status: "queued", conclusion: null };
          assert.equal(path, "/api/secrets/redeploy/42");
          polls++;
          if (polls === 1) throw new TypeError("Connection refused");
          if (polls === 2) throw new HttpError(503, "Temporary");
          throw new HttpError(status, "No workflow access", status === 502 ? false : undefined);
        },
      },
      new RequestScope(),
      { signedOut() {}, loading() {}, ready() {}, error: assert.fail },
    );
    const page = new SecretController(session, {
      display(_files, _config, active) {
        running = active;
      },
      confirm: async () => "test",
      starting() {},
      started() {},
      progress: (message) => messages.push(message),
      clear() {},
      completed: assert.fail,
      message: assert.fail,
    });
    t.after(() => session.close());
    await session.open(page);
    await page.deploy();
    assert.equal(running, true);
    assert.match(messages.at(-1), /hub to come back/);
    t.mock.timers.tick(1000);
    await Promise.resolve();
    assert.equal(polls, 2);
    assert.equal(running, true);
    t.mock.timers.tick(1000);
    await Promise.resolve();
    assert.equal(running, false);
    assert.equal(messages.at(-1), "No workflow access");
    t.mock.timers.tick(1000);
    assert.equal(polls, 3);
    session.close();
  }
});
