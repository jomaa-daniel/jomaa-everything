// Run with node storage-parity.mjs <first-built-hub> <second-built-hub>.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

assert.equal(process.argv.length, 4, "Supply two built jomaa-home-hub directories");
const roots = process.argv.slice(2).map((dir) => realpathSync(dir));
const builds = roots.map((root) => realpathSync(join(root, "dist")));
assert.notEqual(builds[0], builds[1], "The builds must come from separate directories");
process.env.PYTHONDONTWRITEBYTECODE = "1";

async function hub(root) {
  const load = (path) => import(pathToFileURL(join(root, "dist", path)));
  return {
    layout: join(root, "config.example.json"),
    loadConfig: (await load("config.js")).loadConfig,
    assignMatterGroup: (await load("group-assignment.js")).assignMatterGroup,
    Accounts: (await load("accounts.js")).Accounts,
    AccountError: (await load("accounts.js")).AccountError,
    catalog: (await load("nodes.js")).catalog,
    Clicks: (await load("clicks.js")).Clicks,
    Organization: (await load("organization.js")).Organization,
    DeviceIdentity: (await load("layout/identity.js")).DeviceIdentity,
    MatterInventory: (await load("matter/inventory.js")).MatterInventory,
    HealthStore: (await load("health/store.js")).HealthStore,
    HealthError: (await load("health/store.js")).HealthError,
    wiringCatalog: (await load("pico-wiring.js")).wiringCatalog,
    ownerPasswordTag: (await load("api.js")).ownerPasswordTag,
    fanReport: (await load("testing.js")).fanReport,
  };
}

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), "hub-parity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function using(Store, path, run) {
  const store = new Store(path);
  try {
    return await run(store);
  } finally {
    store.close();
    assert.equal(statSync(path).mode & 0o777, 0o600);
  }
}

async function accounts(t, first, second) {
  const file = join(directory(t), "accounts.sqlite");
  const password = randomUUID();
  const ownerPassword = randomUUID();
  const { session, owner, account, share } = await using(first.Accounts, file, async (db) => {
    const share = db.shareBoard(first.catalog.defaultNode, null, "second");
    db.openInvite(share.token);
    const account = await db.join(share.token, "reader", password);
    const session = db.createSession(account.username);
    const owner = db.createOwnerSession(first.ownerPasswordTag(ownerPassword));
    return { session, owner, account, share };
  });
  await using(second.Accounts, file, async (db) => {
    assert.deepEqual(await db.verify(account.username, password), account);
    assert.deepEqual(db.session(session), account);
    assert.equal(db.isOwnerSession(owner, second.ownerPasswordTag(ownerPassword)), true);
    assert.equal(db.board(share.id, account.username), "second");
    assert.equal(db.inviteActivity(db.boards(account.username)[0].inviteId).total, 1);
    assert.throws(() => db.checkInvite(share.token), second.AccountError);
    db.revokeBoard(share.id);
    db.setGrants(account.username, []);
    db.endSession(owner);
  });
  await using(first.Accounts, file, (db) => {
    assert.deepEqual(db.session(session), { ...account, grants: [] });
    assert.equal(db.isOwnerSession(owner, first.ownerPasswordTag(ownerPassword)), false);
    assert.throws(() => db.board(share.id, account.username), first.AccountError);
  });
}

async function device(t, first, second) {
  const file = join(directory(t), "health.sqlite");
  const id = "pico-test";
  const { bootId, installId } = first.fanReport;
  const ping = {
    bootId,
    sequence: 0,
    firmware: "jomaa-pico-health/1.1.1",
    uptimeSeconds: 1,
    freeHeapBytes: 100000,
    status: "healthy",
  };
  const catalog = first.wiringCatalog();
  const report = {
    features: catalog.features.map((feature) => feature.id),
    installId,
    uniqueId: "0123456789abcdef",
    transport: catalog.defaultWifiTransport,
    appliedRevision: 0,
    wiring: catalog.defaults,
    celsius: null,
    sensorError: null,
  };
  const capture = { bootId, sequence: 0, bus: 0, startUs: 0, endUs: 1000000, data: "00".repeat(1000), dropped: 0 };
  const { queued, token, log, command } = await using(first.HealthStore, file, (db) => {
    const { token } = db.enroll({ id, name: "Office Pico" });
    db.record(id, ping);
    db.i2c.record(id, capture);
    db.fan.record(id, first.fanReport);
    const command = db.fan.write(id, { percentSetting: 50 });
    db.configurations.report(id, report);
    const queued = db.configurations.write(id, {
      ...report.wiring,
      sensor: { ...report.wiring.sensor, enabled: true, sda: 8, scl: 9 },
      fan: { enabled: true, pwm: 22, tach: 14 },
      encoder: { enabled: true, clk: 18, dt: 19, sw: 26, target: "strip" },
      strip: { enabled: true, data: 20, pixels: 37, color: "#d72946" },
      button: { gpio: 21, target: "strip" },
    });
    return { queued, token, log: db.logs(id), command };
  });
  const replacement = await using(second.HealthStore, file, (db) => {
    db.authenticate(id, token);
    assert.equal(db.record(id, ping).duplicate, true);
    assert.deepEqual(db.logs(id), log);
    assert.equal(db.i2c.logs(id).logs[0].data, capture.data);
    const pending = db.fan.get(id);
    assert.equal(pending.percentSetting, command.percentSetting);
    assert.equal(pending.revision, command.revision);
    assert.equal(pending.pending, true);
    db.fan.record(id, {
      ...first.fanReport,
      sequence: first.fanReport.sequence + 1,
      appliedRevision: command.revision,
      percentCurrent: command.percentSetting,
    });
    assert.deepEqual(db.configurations.get(id), queued);
    assert.equal(queued.appliedRevision, 0);
    assert.equal(queued.revision, 1);
    db.configurations.report(id, { ...report, wiring: queued.wiring, appliedRevision: queued.revision });
    return db.rotate(id).token;
  });
  await using(first.HealthStore, file, (db) => {
    assert.throws(() => db.authenticate(id, token), first.HealthError);
    db.authenticate(id, replacement);
    assert.equal(db.fan.get(id).appliedRevision, command.revision);
    const applied = db.configurations.get(id);
    assert.equal(applied.appliedRevision, queued.revision);
    assert.deepEqual(applied.reportedWiring, queued.wiring);
  });
}

async function inventory(t, first, second) {
  const dir = directory(t);
  const file = join(dir, "config.json");
  copyFileSync(first.layout, file);
  const original = first.loadConfig(file);
  const light = original.devices.find((item) => item.nodeId !== undefined);
  assert.ok(light, "The sample layout needs a Matter endpoint");
  const room = original.rooms.find((item) => item.members.includes(light.id));
  assert.ok(room, "The sample layout needs a room containing that endpoint");
  const node = { nodeId: light.nodeId, lightEndpoints: [light.endpoint], label: light.name };
  const moved = await first.assignMatterGroup(file, node, null);
  assert.deepEqual(second.loadConfig(file), moved);
  assert.ok(!moved.rooms.find((item) => item.id === room.id).members.includes(light.id));
  const snapshot = readFileSync(file);
  await assert.rejects(second.assignMatterGroup(file, node, "missing"), /group does not exist/);
  assert.deepEqual(readFileSync(file), snapshot);
  await second.assignMatterGroup(file, node, room.id);
  assert.deepEqual(first.loadConfig(file), original);

  const devices = join(dir, "inventory.sqlite");
  const observation = await using(first.MatterInventory, devices, (db) => {
    db.rename(node.nodeId, light.name);
    db.seen(node.nodeId, 0);
    return db.get(node.nodeId);
  });
  await using(second.MatterInventory, devices, (db) => assert.deepEqual(db.get(node.nodeId), observation));

  const organization = join(dir, "organization.sqlite");
  const type = await using(first.Organization, organization, (db) => {
    const type = db.createType("Light strips");
    db.assign(first.DeviceIdentity.matter(3), type.id);
    db.assignGroups(first.DeviceIdentity.reporter("pico"), [room.id]);
    return type;
  });
  await using(second.Organization, organization, (db) => {
    assert.deepEqual({ ...db.assignedType(second.DeviceIdentity.matter(3)) }, type);
    assert.deepEqual(db.groups(second.DeviceIdentity.reporter("pico")), [room.id]);
    db.deleteType(type.id);
  });
  await using(first.Organization, organization, (db) =>
    assert.equal(db.assignedType(first.DeviceIdentity.matter(3)), null),
  );
  const clicks = join(dir, "clicks.sqlite");
  await using(first.Clicks, clicks, (db) => db.record("/lights"));
  await using(second.Clicks, clicks, (db) => db.record("/lights"));
  await using(first.Clicks, clicks, (db) => assert.equal(db.counts().get("/lights"), 2));
}

const [a, b] = await Promise.all(roots.map(hub));
for (const [label, first, second] of [
  ["A → B → A", a, b],
  ["B → A → B", b, a],
]) {
  test(label + " preserves accounts, grants, invitations, board ownership and session revocation", (t) =>
    accounts(t, first, second),
  );
  test(label + " preserves health logs, captures, pending fan and wiring commands and token rotation", (t) =>
    device(t, first, second),
  );
  test(label + " preserves layout, Matter inventory, category assignments and click counts", (t) =>
    inventory(t, first, second),
  );
}
