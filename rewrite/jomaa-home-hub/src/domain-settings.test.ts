import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { domain, landingPage, parseDomain } from "./domain-settings.js";
import { isObject, parseJson } from "./json.js";

test("every domain setting is documented and invalid values are rejected before startup", () => {
  const doc = readFileSync(new URL("../config/domain.md", import.meta.url), "utf8");
  const raw = readFileSync(new URL("../config/domain.json", import.meta.url), "utf8");
  const value = parseJson(raw);
  assert.ok(isObject(value));
  for (const [name, section] of Object.entries(value)) {
    assert.ok(doc.includes("`" + name + "`"), name);
    if (isObject(section))
      for (const key of Object.keys(section)) {
        assert.ok(doc.includes("`" + name + "." + key + "`"), name + "." + key);
        assert.throws(() => parseDomain(JSON.stringify({ ...value, [name]: { ...section, [key]: null } })));
      }
  }
  assert.throws(() => parseDomain(JSON.stringify({ ...value, sqliteBusyMs: 0 })));
  assert.equal(domain.layout.script.length > 0, true);
});

test("the public app route lands on Home and direct hub requests land on Devices", () => {
  assert.equal(landingPage("JOMAA.org:443"), "/home");
  assert.equal(landingPage("hub.jomaa.org"), "/manage");
  assert.equal(landingPage(undefined), "/manage");
});
