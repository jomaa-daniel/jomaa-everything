import { test } from "node:test";
import assert from "node:assert/strict";
import { Organization } from "../organization.js";
import { LayoutChanges } from "./changes.js";
import { Hub } from "../hub.js";
import { silentLog } from "../log.js";
import { parseCli } from "../cli.js";
import { startMatter } from "../startup/matter.js";
import { Rejection } from "../rejection.js";
import { serve } from "../testing.js";
import { updateLayout } from "../http/layout.js";
import { TypeEdit } from "./protocol.js";
import { writeJSON } from "../http/message.js";

test("the layout owner refuses expired commands and recovers after a writer fails", async (t) => {
  const options = parseCli(["--no-matter"]);
  assert.ok(options);
  const radio = await startMatter(options, silentLog);
  const org = new Organization(":memory:");
  t.after(async () => {
    org.close();
    await radio.stop();
  });
  const service = new LayoutChanges(new Hub(), radio, null, org, options.config, silentLog);
  const denied = new Rejection(403, "Access changed");
  const expired = service.createType(() => {
    throw denied;
  }, "stale");
  const create = service.createType(() => {}, "Kitchen");
  await assert.rejects(expired, (err) => err === denied);
  await create;
  const duplicate = service.createType(() => {}, "Kitchen");
  const valid = service.createType(() => {}, "Workshop");
  await assert.rejects(duplicate, { status: 400 });
  await valid;
  assert.deepEqual(
    org.types().map((item) => item.name),
    ["Kitchen", "Workshop"],
  );
});

test("unexpected layout failures retain the public recovery response without exposing internals", async (t) => {
  const options = parseCli(["--no-matter"]);
  assert.ok(options);
  const radio = await startMatter(options, silentLog);
  t.after(() => radio.stop());
  const org = new Organization(":memory:");
  const service = new LayoutChanges(new Hub(), radio, null, org, options.config, silentLog);
  org.close();
  const errors: string[] = [];
  const origin = await serve((req, res) => {
    void updateLayout(req, service, {
      error(message) {
        errors.push(message);
      },
    }).then(
      (result) => {
        writeJSON(res, 200, result);
      },
      (failure: unknown) => {
        if (failure instanceof Rejection) writeJSON(res, failure.status, failure.response());
        else res.destroy();
      },
    );
  });
  const response = await fetch(origin, {
    method: "POST",
    body: JSON.stringify({ action: TypeEdit.Create, name: "Shelf" }),
  });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Management update failed. Refresh and try again." });
  assert.deepEqual(errors, ["management update failed"]);
});

test("malformed requests validate the account-independent fields in wire order", async (t) => {
  const options = parseCli(["--no-matter"]);
  assert.ok(options);
  const radio = await startMatter(options, silentLog);
  t.after(() => radio.stop());
  const service = new LayoutChanges(new Hub(), radio, null, null, null, silentLog);
  const endpoint = await serve((req, res) => {
    void updateLayout(req, service, silentLog).then(
      () => {
        res.writeHead(200).end();
      },
      (error: unknown) => {
        res.writeHead(400).end(error instanceof Error ? error.message : "");
      },
    );
  });
  const reject = async (input: object) =>
    (await fetch(endpoint, { method: "POST", body: JSON.stringify(input) })).text();
  assert.match(await reject({ action: "device.assign", groupIds: "not a list" }), /missing field "key"/);
  assert.match(await reject({ action: "group.delete", id: 3, name: false }), /id must be a string/);
});
